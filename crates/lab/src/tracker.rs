//! Read a deliberately small subset of OSP's XML. Treat class names as data.
//! No object deserialization, resource resolution, markup rendering or Java runtime.
use crate::{Document, Error, Result};
use roxmltree::{Node, ParsingOptions};
use std::{fs::File, io::Read, path::Path};
use tracker_engine::{
    Calibration, Clip, Experiment, Mark, Media, Point, Session, Timestamp, Track,
};

mod archive;

const MAX_XML: u64 = 16 * 1024 * 1024;
const MAX_FRAMES: usize = 500_000;
const PANEL: &str = "org.opensourcephysics.cabrillo.tracker.TrackerPanel";
const MASS: &str = "org.opensourcephysics.cabrillo.tracker.PointMass";
const COORDS: &str = "org.opensourcephysics.media.core.ImageCoordSystem";
type Element<'a> = Node<'a, 'a>;
struct Imported {
    experiment: Experiment,
    video: Option<String>,
}

pub(crate) fn extension(path: &Path, ext: &str) -> bool {
    path.extension()
        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
}

pub(crate) fn open(path: &Path) -> Result<Document> {
    if extension(path, "trz") {
        return archive::open(path);
    }
    let mut file = File::open(path)?;
    if !file.metadata()?.is_file() || file.metadata()?.len() > MAX_XML {
        return Err(Error::Invalid("choose a .trk file up to 16 MiB"));
    }
    let mut data = String::new();
    (&mut file).take(MAX_XML + 1).read_to_string(&mut data)?;
    // Never follow paths from standalone XML, even if the referenced file exists.
    imported(parse(&data)?.experiment)
}

impl Document {
    /// Measurements-only import for a browser. Never follow paths or extract a movie.
    pub fn tracker_data(bytes: &[u8], zipped: bool) -> Result<Self> {
        if bytes.len() as u64 > MAX_XML {
            return Err(Error::Invalid("choose a Tracker project up to 16 MiB"));
        }
        let data = if zipped {
            archive::read_tab(std::io::Cursor::new(bytes))?.1
        } else {
            parse(
                std::str::from_utf8(bytes)
                    .map_err(|_| Error::Invalid("expected UTF-8 Tracker XML"))?,
            )?
        };
        imported(data.experiment)
    }
}

fn imported(experiment: Experiment) -> Result<Document> {
    let mut session = Session::load(experiment)?;
    session.mark_unsaved();
    Ok(Document::from_session(session))
}

#[cfg(target_os = "macos")]
pub(crate) use archive::extract_video;

fn prop<'a>(node: Element<'a>, name: &str) -> Result<Option<Element<'a>>> {
    let mut fields = node
        .children()
        .filter(|n| n.has_tag_name("property") && n.attribute("name") == Some(name));
    let result = fields.next();
    if fields.next().is_some() {
        return Err(Error::Tracker(format!("duplicate property {name}")));
    }
    Ok(result)
}
fn required<'a>(node: Element<'a>, name: &str) -> Result<Element<'a>> {
    prop(node, name)?.ok_or_else(|| Error::Tracker(format!("missing property {name}")))
}
fn object(n: Element<'_>) -> Result<Element<'_>> {
    let mut children = n.children().filter(Node::is_element);
    let Some(obj) = children.next().filter(|n| n.has_tag_name("object")) else {
        return Err(Error::Invalid("expected a Tracker object"));
    };
    if children.next().is_some() {
        return Err(Error::Invalid("ambiguous Tracker object"));
    }
    Ok(obj)
}
fn text<'a>(n: Element<'a>) -> Result<&'a str> {
    if n.children().any(|c| c.is_element()) {
        return Err(Error::Invalid("expected a scalar Tracker value"));
    }
    n.text()
        .map(str::trim)
        .ok_or(Error::Invalid("empty Tracker value"))
}
fn number<T: std::str::FromStr>(n: Element<'_>, name: &str) -> Result<T> {
    text(required(n, name)?)?
        .parse()
        .map_err(|_| Error::Tracker(format!("invalid {name}")))
}
fn dimensions(root: Element<'_>, name: &str) -> Result<u32> {
    let v: f64 = number(root, name)?;
    if v.fract() != 0. || !(1.0..=16384.).contains(&v) {
        return Err(Error::Invalid("invalid Tracker image size"));
    }
    Ok(v as u32)
}

fn calibrated(root: Element<'_>, meters: f64) -> Result<Calibration> {
    let coords = object(required(root, "coords")?)?;
    if coords.attribute("class") != Some(COORDS) {
        return Err(Error::Invalid(
            "Tracker import requires fixed image coordinates",
        ));
    }
    for field in ["fixedorigin", "fixedangle", "fixedscale"] {
        if text(required(coords, field)?)? != "true" {
            return Err(Error::Invalid(
                "moving Tracker axes or scale are unsupported",
            ));
        }
    }
    let frames = required(coords, "framedata")?;
    if frames.children().filter(Node::is_element).count() != 1 {
        return Err(Error::Invalid("expected one fixed calibration"));
    }
    let frame = object(required(frames, "[0]")?)?;
    let x: f64 = number(frame, "xscale")?;
    let y: f64 = number(frame, "yscale")?;
    if x != y {
        return Err(Error::Invalid("different x and y scales are unsupported"));
    }
    Ok(Calibration {
        origin_px: Point {
            x: number(frame, "xorigin")?,
            y: number(frame, "yorigin")?,
        },
        angle_rad: number::<f64>(frame, "angle")?.to_radians(),
        pixels_per_meter: x / meters,
        view: None,
    })
}

fn tracks(root: Element<'_>, kg: f64) -> Result<Vec<Track>> {
    let mut tracks = Vec::new();
    for item in required(root, "tracks")?
        .children()
        .filter(Node::is_element)
    {
        let current = object(item)?;
        match current.attribute("class") {
            Some(MASS) => {}
            Some(
                "org.opensourcephysics.cabrillo.tracker.CoordAxes"
                | "org.opensourcephysics.cabrillo.tracker.TapeMeasure"
                | "org.opensourcephysics.cabrillo.tracker.Protractor"
                | "org.opensourcephysics.cabrillo.tracker.Calibration"
                | "org.opensourcephysics.cabrillo.tracker.OffsetOrigin",
            ) => continue,
            other => {
                return Err(Error::Tracker(format!(
                    "unsupported track type {}",
                    other
                        .unwrap_or("unknown")
                        .chars()
                        .take(100)
                        .collect::<String>()
                )));
            }
        }
        let mut marks = Vec::new();
        for field in required(current, "framedata")?
            .children()
            .filter(Node::is_element)
        {
            let frame = field
                .attribute("name")
                .and_then(|s| s.strip_prefix('['))
                .and_then(|s| s.strip_suffix(']'))
                .and_then(|s| s.parse().ok())
                .ok_or(Error::Invalid(
                    "expected source frame numbers in Tracker data",
                ))?;
            let data = object(field)?;
            if data.attribute("class")
                != Some("org.opensourcephysics.cabrillo.tracker.PointMass$FrameData")
            {
                return Err(Error::Invalid("expected point mass frame data"));
            }
            marks.push(Mark {
                frame,
                pixel: Point {
                    x: number(data, "x")?,
                    y: number(data, "y")?,
                },
            });
        }
        tracks.push(Track {
            id: tracks.len() as u32 + 1,
            name: text(required(current, "name")?)?.to_owned(),
            mass_kg: Some(number::<f64>(current, "mass")? * kg),
            marks,
            automatic: Default::default(),
        });
    }
    if tracks.is_empty() {
        return Err(Error::Invalid("no point masses in this Tracker project"));
    }
    Ok(tracks)
}

fn parse(xml: &str) -> Result<Imported> {
    if xml.len() as u64 > MAX_XML {
        return Err(Error::Invalid("Tracker XML exceeds 16 MiB"));
    }
    let tree = roxmltree::Document::parse_with_options(
        xml,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 400_000,
            ..Default::default()
        },
    )
    .map_err(|e| Error::Tracker(e.to_string()))?;
    let root = tree.root_element();
    if !root.has_tag_name("object") || root.attribute("class") != Some(PANEL) {
        return Err(Error::Invalid("expected a TrackerPanel project"));
    }
    let meters = match prop(root, "length_unit")?.map(text).transpose()? {
        None | Some("m") => 1.,
        Some("cm") => 0.01,
        Some("mm") => 0.001,
        Some("km") => 1000.,
        _ => return Err(Error::Invalid("unsupported Tracker length unit")),
    };
    let kg = match prop(root, "mass_unit")?.map(text).transpose()? {
        None | Some("kg") => 1.,
        Some("g") => 0.001,
        _ => return Err(Error::Invalid("unsupported Tracker mass unit")),
    };
    let clip = object(required(root, "videoclip")?)?;
    let ctrl = object(required(root, "clipcontrol")?)?;
    let count: usize = number(clip, "video_framecount")?;
    let start: usize = number(clip, "startframe")?;
    let stride: usize = number(clip, "stepsize")?;
    let steps: usize = number(clip, "stepcount")?;
    let end = steps
        .checked_sub(1)
        .and_then(|n| n.checked_mul(stride))
        .and_then(|delta| start.checked_add(delta))
        .ok_or(tracker_engine::Error::Clip)?;
    if count > MAX_FRAMES || end >= count || stride == 0 {
        return Err(Error::Invalid(
            "invalid Tracker clip or more than 500000 source frames",
        ));
    }
    let dt_ms: f64 = number(ctrl, "delta_t")?;
    if !dt_ms.is_finite() || dt_ms <= 0. {
        return Err(Error::Invalid(
            "expected a positive frame duration in milliseconds",
        ));
    }
    let video = prop(clip, "video")?.map(object).transpose()?;
    if let Some(v) = video
        && prop(v, "filters")?.is_some()
    {
        return Err(Error::Invalid("Tracker video filters are unsupported"));
    }
    let video = video
        .map(|v| prop(v, "path"))
        .transpose()?
        .flatten()
        .map(text)
        .transpose()?
        .map(str::to_owned);
    let settings = Clip {
        start,
        end,
        stride,
        t0_s: number::<f64>(clip, "starttime")? / 1000.,
        capture_fps: Some(1000. / dt_ms),
    };
    // Tracker stores delta_t per source frame in milliseconds. Preserve that
    // physical rate independently of the movie's playback timestamps.
    let media = Media {
        width: dimensions(root, "width")?,
        height: dimensions(root, "height")?,
        timestamps: (0..count)
            .map(|i| Timestamp {
                ticks: (i as f64 * dt_ms * 1e6).round() as i64,
                scale: 1_000_000_000,
            })
            .collect(),
    };
    Ok(Imported {
        video,
        experiment: Experiment {
            camera_motion: None,
            media,
            clip: settings,
            calibration: Some(calibrated(root, meters)?),
            ruler: None,
            view_guides: None,
            tracks: tracks(root, kg)?,
        },
    })
}
