use std::error::Error;
use std::fs;
use std::path::Path;
use tracker_engine::{Axis, Edit, Model};
use tracker_lab::Document;

#[cfg(target_os = "macos")]
mod mac;

const USAGE: &str = "Usage
  tracker-cli import INPUT.trk|INPUT.trz OUTPUT.json
  tracker-cli analyze PROJECT.json [ID,ID...]
  tracker-cli fit PROJECT.json REQUEST_JSON [ID,ID...]
  tracker-cli autofit PROJECT.json REQUEST_JSON [ID,ID...]
  tracker-cli measurements PROJECT.json OPTIONS_JSON [ID,ID...] [--csv]
  tracker-cli csv PROJECT.json [ID,ID...]
  tracker-cli edit PROJECT.json EDITS.json OUTPUT.json
  tracker-cli start VIDEO OUTPUT.json  (macOS)
  tracker-cli timing VIDEO           (macOS)
  tracker-cli stabilize PROJECT VIDEO OPTIONS_JSON OUTPUT.json (macOS)
  tracker-cli straighten PROJECT VIDEO GUIDES_JSON OUTPUT.json (macOS)
  tracker-cli track PROJECT.json VIDEO OPTIONS.json OUTPUT.json  (macOS, one object or an array)
  tracker-cli new VIDEO             (macOS)
  tracker-cli bench VIDEO [STRIDE [proxy|full]] (macOS)
  tracker-cli verify VIDEO...       (macOS)
  tracker-cli frame VIDEO INDEX     (macOS, writes packed BGRA to stdout)";

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let Some(command) = args.first().and_then(|s| s.to_str()) else {
        return Err(USAGE.into());
    };
    let path = || args.get(1).map(Path::new).ok_or(USAGE);
    match command {
        "--help" | "-h" => println!("{USAGE}"),
        "import" if args.len() == 3 => {
            Document::open(path()?)?.save_as(Path::new(&args[2]), false)?;
        }
        "edit" if args.len() == 4 => {
            let mut doc = Document::open(path()?)?;
            let edits: Vec<Edit> = serde_json::from_slice(&fs::read(&args[2])?)?;
            for edit in edits {
                doc.session.edit(edit)?;
            }
            doc.save_as(Path::new(&args[3]), false)?;
        }
        #[cfg(target_os = "macos")]
        "start" if args.len() == 3 => {
            Document::from_video(path()?)?.save_as(Path::new(&args[2]), false)?;
        }
        #[cfg(target_os = "macos")]
        "timing" if args.len() == 2 => {
            let doc = Document::from_video(path()?)?;
            let exp = doc.session.experiment();
            let timing = doc.iphone_timing();
            let pts = timing.map_or(&exp.media.timestamps, |t| &t.presentation);
            let end = exp.clip.end;
            let report = serde_json::json!({
                "basis": if timing.is_some() { "estimated_iphone_ramp" } else { "presentation" },
                "frames": pts.len(),
                "presentation_span_s": pts[end].elapsed(pts[0]),
                "measurement_span_s": doc.session.time_at(end)? - doc.session.time_at(0)?,
                "estimated_capture_fps": timing.map(|t| t.estimated_capture_fps),
                "first_slow": timing.map(|t| t.first_slow),
                "last_slow": timing.map(|t| t.last_slow)
            });
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        #[cfg(target_os = "macos")]
        "stabilize" if args.len() == 5 => {
            let options = serde_json::from_str(args[3].to_str().ok_or(USAGE)?)?;
            let mut doc = Document::open(path()?)?;
            doc.relink(Path::new(&args[2]))?;
            let steady = doc.stabilize(options, || false)?;
            let motion = doc.session.experiment().camera_motion.as_ref().unwrap();
            println!(
                "{}",
                serde_json::json!({
                    "reference":motion.reference, "frames":motion.poses.len(),
                    "registered":motion.poses.iter().flatten().count(),
                    "steady":steady
                })
            );
            doc.save_as(Path::new(&args[4]), false)?;
        }
        #[cfg(target_os = "macos")]
        "straighten" if args.len() == 5 => {
            #[derive(serde::Deserialize)]
            #[serde(default, deny_unknown_fields)]
            #[derive(Default)]
            struct Guides {
                edges: Vec<tracker_lab::EdgeLine>,
                lengths: Vec<tracker_engine::LengthGuide>,
            }
            let guides: Guides = serde_json::from_str(args[3].to_str().ok_or(USAGE)?)?;
            let mut doc = Document::open(path()?)?;
            doc.relink(Path::new(&args[2]))?;
            for line in guides.edges {
                doc.straighten(line)?;
            }
            for tracker_engine::LengthGuide { frame, a, b } in guides.lengths {
                doc.session.edit(Edit::AddLength { frame, a, b })?;
            }
            println!(
                "{}",
                serde_json::json!({
                    "calibration": doc.session.experiment().calibration,
                    "agreement": doc.session.view_report()
                })
            );
            doc.save_as(Path::new(&args[4]), false)?;
        }
        #[cfg(target_os = "macos")]
        "track" if args.len() == 5 => {
            #[derive(serde::Deserialize)]
            #[serde(untagged)]
            enum Request {
                One(tracker_lab::TrackingOptions),
                Batch(Vec<tracker_lab::TrackingOptions>),
            }
            let request = serde_json::from_slice(&fs::read(&args[3])?)?;
            let mut doc = Document::open(path()?)?;
            doc.relink(Path::new(&args[2]))?;
            let report = match request {
                Request::One(opt) => serde_json::to_string(&doc.track_forward(opt, || false)?)?,
                Request::Batch(options) => {
                    serde_json::to_string(&doc.track_many(&options, || false)?)?
                }
            };
            doc.save_as(Path::new(&args[4]), false)?;
            println!("{report}");
        }
        "csv" | "analyze" | "fit" | "autofit" | "measurements" => {
            let measurements = command == "measurements";
            let as_csv = measurements && args.last().is_some_and(|s| s == "--csv");
            let args = &args[..args.len() - usize::from(as_csv)];
            let id_index = if command == "fit" || command == "autofit" || measurements {
                3
            } else {
                2
            };
            if !(id_index..=id_index + 1).contains(&args.len()) {
                return Err(USAGE.into());
            }
            let doc = Document::open(path()?)?;
            let project = doc.session.experiment();
            let ids = match args.get(id_index) {
                Some(v) => v
                    .to_str()
                    .ok_or(USAGE)?
                    .split(',')
                    .map(str::parse::<u32>)
                    .collect::<Result<Vec<_>, _>>()?,
                None => vec![project.tracks[0].id],
            };
            if measurements {
                let options = serde_json::from_str(args[2].to_str().ok_or(USAGE)?)?;
                let result = doc.session.measurements(&ids, options)?;
                if as_csv {
                    print!("{}", result.csv());
                } else {
                    println!("{}", serde_json::to_string(&result)?);
                }
                return Ok(());
            }
            let series = doc.session.mechanics(&ids)?;
            if command == "autofit" {
                let request = serde_json::from_str(args[2].to_str().ok_or(USAGE)?)?;
                println!(
                    "{}",
                    serde_json::to_string_pretty(&series.auto_fit(request)?)?
                );
                return Ok(());
            }
            if command == "fit" {
                let request = serde_json::from_str(args[2].to_str().ok_or(USAGE)?)?;
                println!(
                    "{}",
                    serde_json::to_string_pretty(&series.curve_fit(request)?)?
                );
                return Ok(());
            }
            let result = series.motion();
            if command == "csv" {
                if args.len() == 2 {
                    print!("{}", result.csv());
                } else {
                    print!("{}", series.csv());
                }
            } else {
                let range = project.clip.start..=project.clip.end;
                let count = result
                    .samples
                    .iter()
                    .filter(|s| s.position_m.is_some())
                    .count();
                let x = (count >= 2)
                    .then(|| result.fit(Axis::X, Model::Linear, range.clone()))
                    .transpose()?;
                let y = (count >= 3)
                    .then(|| result.fit(Axis::Y, Model::Quadratic, range))
                    .transpose()?;
                let summary = serde_json::json!({
                    "x_fit":x, "y_fit":y, "samples":series.samples,
                    "tracks":ids,"total_mass_kg":series.total_mass_kg,
                    "fitted_ay_m_s2":y.map(|fit|2.*fit.c2_m_s2)
                });
                println!("{}", serde_json::to_string_pretty(&summary)?);
            }
        }
        #[cfg(target_os = "macos")]
        "new" if args.len() == 2 => mac::new_project(path()?)?,
        #[cfg(target_os = "macos")]
        "bench" if (2..=4).contains(&args.len()) => {
            let stride = args
                .get(2)
                .map(|v| v.to_str().ok_or(USAGE))
                .transpose()?
                .unwrap_or("1")
                .parse()?;
            let size = match args.get(3).map(|s| s.to_str()) {
                None => None,
                Some(Some("proxy")) => Some(tracker_lab::PreviewSize::Proxy),
                Some(Some("full")) => Some(tracker_lab::PreviewSize::Full),
                _ => return Err(USAGE.into()),
            };
            mac::bench(path()?, stride, size)?;
        }
        #[cfg(target_os = "macos")]
        "verify" if args.len() >= 2 => {
            for p in &args[1..] {
                mac::verify(Path::new(p))?;
            }
        }
        #[cfg(target_os = "macos")]
        "frame" if args.len() == 3 => mac::frame(path()?, args[2].to_str().ok_or(USAGE)?.parse()?)?,
        _ => return Err(USAGE.into()),
    }
    Ok(())
}
