//! State lives in one dedicated worker. No paths from project files are opened.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::BTreeMap};
use tracker_engine::{Edit, MeasurementOptions, Media};
use tracker_lab::{
    CameraOptions, CameraScan, Document, Query, Source, TrackingOptions, TrackingPass,
};
use tracker_simulation::{
    ComparisonOptions, DerivationHints, ModelType, SimulationConfig, compare_experiment,
    comparison_to_csv, derive_initial_conditions,
};

enum Scan {
    Track(TrackingPass),
    Camera(CameraScan),
}
impl Scan {
    fn request(&self, session: &tracker_engine::Session, windowed: bool) -> Result<String, String> {
        if windowed
            && let Self::Track(pass) = self
            && let Some(windows) = pass.search_windows(session)
        {
            return encode(json!({"frame": pass.next_frame(), "windows": windows}));
        }
        encode(self.next())
    }

    fn next(&self) -> Option<usize> {
        match self {
            Self::Track(pass) => pass.next_frame(),
            Self::Camera(pass) => pass.next_frame(),
        }
    }
}

// The worker fills all requested upright pixels at their original offsets.
// Camera scans and seeds always receive the complete frame.
thread_local! { static BUFFER:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())}; }
#[unsafe(no_mangle)]
pub extern "C" fn bridge_buffer(len: usize) -> *mut u8 {
    if len == 0 || len > 4096 * 2160 * 4 {
        return std::ptr::null_mut();
    }
    BUFFER.with(|p| {
        let mut p = p.borrow_mut();
        p.resize(len, 0);
        p.as_mut_ptr()
    })
}

struct Lab {
    scan: Option<(u64, Scan)>,
    doc: Document,
    filename: Option<String>,
    linked: bool,
}

thread_local! {
    static LABS: RefCell<BTreeMap<u32,Lab>> = const { RefCell::new(BTreeMap::new()) };
    static HASH: RefCell<blake3::Hasher> = RefCell::new(blake3::Hasher::new());
}

// Only one file stream at a time in the worker. Bound scratch space even for large clips.
/// # Safety
/// The caller must pass a readable allocation from bridge_alloc for len bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bridge_hash_chunk(ptr: *const u8, len: usize) {
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
    HASH.with(|h| {
        h.borrow_mut().update(bytes);
    });
}

fn msg(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn encode(x: impl Serialize) -> Result<String, String> {
    serde_json::to_string(&x).map_err(msg)
}
fn decode<'a, T: Deserialize<'a>>(s: &'a str) -> Result<T, String> {
    serde_json::from_str(s).map_err(msg)
}

#[derive(Deserialize)]
struct Request {
    session: u32,
    revision: Option<u64>,
    #[serde(default)]
    tracks: Vec<u32>,
}

#[derive(Deserialize)]
struct Comparison {
    first: usize,
    last: usize,
    config: SimulationConfig,
    options: Option<ComparisonOptions>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Derive {
    first: usize,
    last: usize,
    model_type: ModelType,
    hints: Option<DerivationHints>,
}

#[derive(Deserialize)]
struct Movie {
    #[serde(default)]
    clock: Vec<f64>,
    #[serde(default)]
    tutorial: bool,
    media: Media,
    source: Source,
}

impl Lab {
    fn snapshot(&self, id: u32) -> Value {
        let e = self.doc.session.experiment();
        let mut value = json!({
            "session":id, "history":self.doc.session.history(), "filename":self.filename,
            "source":self.doc.source(), "linked":self.linked, "clip":e.clip,
            "calibration":e.calibration,"ruler":e.ruler, "tracks":e.tracks,
        });
        if let Some(motion) = &e.camera_motion {
            value["camera_motion"] = json!(motion);
        }
        if let Some(guides) = &e.view_guides {
            value["view_guides"] = json!(guides);
            value["view_report"] = json!(self.doc.session.view_report());
        }
        value
    }

    fn open(command: &str, args: &str) -> Result<Self, String> {
        let mut filename = None;
        let mut doc = match command {
            "open_video" => {
                let movie: Movie = decode(args)?;
                let mut doc =
                    Document::from_index(movie.media, movie.source, &movie.clock).map_err(msg)?;
                if movie.tutorial {
                    let mut e = doc.session.experiment().clone();
                    e.tracks[0].name = "Orange Ball".into();
                    doc.session = tracker_engine::Session::load(e).map_err(msg)?;
                }
                Ok(doc)
            }
            "open_tracker" => {
                #[derive(Deserialize)]
                struct Import {
                    name: String,
                    zipped: bool,
                }
                let file: Import = decode(args)?;
                filename = Some(file.name);
                BUFFER.with(|data| Document::tracker_data(&data.borrow(), file.zipped))
            }
            "open_example" => {
                Document::decode(include_bytes!("../../../research/ball-toss-input.json"))
            }
            _ => {
                #[derive(Deserialize)]
                struct File {
                    name: String,
                    text: String,
                }
                let file: File = decode(args)?;
                filename = Some(file.name);
                Document::decode(file.text.as_bytes())
            }
        }
        .map_err(msg)?;
        if command == "recover_project" {
            doc.session.mark_unsaved();
        }
        Ok(Self {
            doc,
            filename,
            scan: None,
            linked: command == "open_video",
        })
    }
}

pub(super) fn dispatch(command: &str, args: &str) -> Result<String, String> {
    match command {
        "hash_start" => {
            HASH.with(|h| {
                h.borrow_mut().reset();
            });
            return encode(());
        }
        "hash_end" => return HASH.with(|h| encode(h.borrow().finalize().to_hex().as_str())),
        _ => {}
    }
    let req: Request = decode(args)?;
    let id = req.session;
    LABS.with(|cell| {
        let mut labs = cell.borrow_mut();
        if matches!(
            command,
            "open_video" | "open_project" | "open_example" | "recover_project" | "open_tracker"
        ) {
            if labs.contains_key(&id) {
                return Err("duplicate_session".into());
            }
            let lab = Lab::open(command, args)?;
            let mut opened =
                json!({"state":lab.snapshot(id),"media":lab.doc.session.experiment().media});
            if let Some(t) = lab.doc.iphone_timing() {
                opened["iphone_timing"] = json!(t);
            }
            labs.insert(id, lab);
            return encode(opened);
        }
        let lab = labs.get_mut(&id).ok_or("session_closed")?;
        if command == "scan_abort" {
            lab.scan = None;
            return encode(());
        }
        let session = &lab.doc.session;
        let h = session.history();
        if command != "lab_state" && req.revision != Some(h.revision) {
            return Err("stale_revision".into());
        }
        match command {
            "scan_begin" => {
                if !lab.linked || lab.scan.is_some() {
                    return Err("A linked video and an idle tracker are required.".into());
                }
                #[derive(Deserialize)]
                struct Start {
                    options: Option<Vec<TrackingOptions>>,
                    camera: Option<CameraOptions>,
                    #[serde(default)]
                    windowed: bool,
                    frame: usize,
                }
                let start: Start = decode(args)?;
                let scan = BUFFER.with(|pixels| {
                    let image = pixels.borrow();
                    match (start.options, start.camera) {
                        (Some(opts), None)
                            if opts.first().is_some_and(|o| o.start == start.frame) =>
                        {
                            TrackingPass::new(session, &opts, &image)
                                .map(Scan::Track)
                                .map_err(msg)
                        }
                        (None, Some(opts)) if opts.reference == start.frame => {
                            CameraScan::new(&session.experiment().media, opts, &image)
                                .map(Scan::Camera)
                                .map_err(msg)
                        }
                        _ => Err("stale_frame".to_string()),
                    }
                })?;
                let next = scan.request(session, start.windowed)?;
                lab.scan = Some((h.revision, scan));
                Ok(next)
            }
            "scan_frame" => {
                #[derive(Deserialize)]
                struct Step {
                    frame: usize,
                    #[serde(default)]
                    windowed: bool,
                }
                let Step { frame, windowed } = decode::<Step>(args)?;
                let (rev, scan) = lab.scan.as_mut().ok_or("No active scan")?;
                if *rev != h.revision {
                    return Err("stale_revision".into());
                }
                BUFFER
                    .with(|pixels| {
                        let image = pixels.borrow();
                        match scan {
                            Scan::Track(pass) => pass.push(session, frame, &image),
                            Scan::Camera(pass) => {
                                pass.push(&session.experiment().media, frame, &image)
                            }
                        }
                    })
                    .map_err(msg)?;
                scan.request(session, windowed)
            }
            "scan_commit" => {
                let (rev, scan) = lab.scan.take().ok_or("No active scan")?;
                if rev != h.revision {
                    return Err("stale_revision".into());
                }
                match scan {
                    Scan::Track(pass) => {
                        let runs = pass.commit(&mut lab.doc.session).map_err(msg)?;
                        encode(json!({"state":lab.snapshot(id),"runs":runs}))
                    }
                    Scan::Camera(pass) => {
                        let (motion, steady) = pass.finish().map_err(msg)?;
                        lab.doc.session.set_camera_motion(motion).map_err(msg)?;
                        let mut state = lab.snapshot(id);
                        state["camera_steady"] = json!(steady);
                        encode(state)
                    }
                }
            }
            "lab_state" => encode(lab.snapshot(id)),
            "lab_query" => {
                #[derive(Deserialize)]
                struct Args {
                    query: Query,
                }
                encode(
                    decode::<Args>(args)?
                        .query
                        .run(session, &req.tracks)
                        .map_err(msg)?,
                )
            }
            "lab_export" => {
                #[derive(Deserialize)]
                struct Args {
                    measurements: Option<MeasurementOptions>,
                }
                match decode::<Args>(args)?.measurements {
                    Some(opts) => {
                        encode(session.measurements(&req.tracks, opts).map_err(msg)?.csv())
                    }
                    None => encode(session.mechanics(&req.tracks).map_err(msg)?.csv()),
                }
            }
            "lab_edit" => {
                #[derive(Deserialize)]
                struct Args {
                    edit: Edit,
                }
                let edit = decode::<Args>(args)?.edit;
                // The video adapter checks request, frame and decode identity before dispatch.
                if matches!(
                    edit,
                    Edit::Place { .. } | Edit::Calibrate { .. } | Edit::AddLength { .. }
                ) && !lab.linked
                {
                    return Err("Relink the original video first.".into());
                }
                lab.doc.session.edit(edit).map_err(msg)?;
                encode(lab.snapshot(id))
            }
            "lab_straighten" => {
                if !lab.linked {
                    return Err("Relink the original video first.".into());
                }
                #[derive(Deserialize)]
                struct Args {
                    line: tracker_lab::EdgeLine,
                }
                let line = decode::<Args>(args)?.line;
                BUFFER.with(|pixels| {
                    tracker_lab::straighten(&mut lab.doc.session, &pixels.borrow(), line)
                        .map_err(msg)
                })?;
                encode(lab.snapshot(id))
            }
            "lab_relink" => {
                let movie: Movie = decode(args)?;
                let expected = lab
                    .doc
                    .source()
                    .ok_or("No original movie fingerprint for this project.")?;
                if expected.bytes != movie.source.bytes || expected.blake3 != movie.source.blake3 {
                    return Err("Choose the original video for this experiment.".into());
                }
                lab.doc.check_index(&movie.media).map_err(msg)?;
                lab.linked = true;
                encode(lab.snapshot(id))
            }
            "project_json" => {
                encode(String::from_utf8(lab.doc.encode().map_err(msg)?).map_err(msg)?)
            }
            "project_saved" => {
                #[derive(Deserialize)]
                struct Args {
                    name: String,
                }
                lab.filename = Some(decode::<Args>(args)?.name);
                lab.doc.session.mark_saved();
                encode(lab.snapshot(id))
            }
            "lab_close" => {
                #[derive(Deserialize)]
                struct Args {
                    discard: bool,
                }
                if h.dirty && !decode::<Args>(args)?.discard {
                    return Err("unsaved_changes".into());
                }
                labs.remove(&id);
                encode(())
            }
            "sim_derive_initial_conditions" => {
                let a: Derive = decode(args)?;
                encode(
                    derive_initial_conditions(
                        session,
                        &req.tracks,
                        a.first,
                        a.last,
                        a.model_type,
                        a.hints.as_ref(),
                    )
                    .map_err(msg)?,
                )
            }
            "sim_compare_experiment" | "sim_export_comparison_csv" => {
                let a: Comparison = decode(args)?;
                let e = session.experiment();
                let series = session.mechanics(&req.tracks).map_err(msg)?;
                let result = compare_experiment(
                    &series,
                    e.calibration,
                    Some((e.media.width, e.media.height)),
                    a.first,
                    a.last,
                    &a.config,
                    a.options.as_ref(),
                    &|| false,
                )
                .map_err(msg)?;
                if command == "sim_export_comparison_csv" {
                    encode(comparison_to_csv(&result))
                } else {
                    encode(result)
                }
            }
            _ => Err(format!("Unsupported browser command: {command}")),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(command: &str, args: Value) -> Value {
        decode(&dispatch(command, &args.to_string()).unwrap()).unwrap()
    }

    #[test]
    fn example_queries_use_the_native_engine() {
        let mut args = json!({"session":1,"tracks":[1],"query":{"type":"curve_fit","target":"Vy","model":"Linear","first":2,"last":12}});
        let opened = run("open_example", args.clone());
        args["revision"] = opened["state"]["history"]["revision"].clone();
        let fit = run("lab_query", args.clone());
        assert_eq!(fit["count"], 9);
        args["query"] = json!({"type":"csv"});
        assert_eq!(run("lab_query", args.clone()), run("lab_export", args));
    }

    #[test]
    fn save_reload_and_relink_rejects_wrong_content_and_wrong_times() {
        let mut args = json!({"session":2,"media":{"width":24,"height":16,"timestamps":[
            {"ticks":0,"scale":30},{"ticks":1,"scale":30},{"ticks":4,"scale":30}]},
            "source":{"name":"clip.mp4","bytes":1,"blake3":"0".repeat(64)}});
        let opened = run("open_video", args.clone());
        assert_eq!(opened["state"]["linked"], true);
        args["revision"] = opened["state"]["history"]["revision"].clone();
        args["edit"] = json!({"type":"place","frame":1,"track":1,"pixel":{"x":12,"y":5}});
        let placed = run("lab_edit", args.clone());
        assert_eq!(
            dispatch("lab_edit", &args.to_string()).unwrap_err(),
            "stale_revision"
        );
        args["revision"] = placed["history"]["revision"].clone();
        assert_eq!(
            dispatch(
                "lab_close",
                &json!({"session":2,"revision":args["revision"],"discard":false}).to_string()
            )
            .unwrap_err(),
            "unsaved_changes"
        );
        let saved = run("project_json", args.clone());
        let doc = Document::decode(saved.as_str().unwrap().as_bytes()).unwrap();
        assert_eq!(doc.session.experiment().tracks[0].marks[0].frame, 1);
        let reopened = run(
            "open_project",
            json!({"session":3,"name":"test.json","text":saved}),
        );
        assert_eq!(reopened["state"]["linked"], false);
        args["session"] = json!(3);
        args["revision"] = reopened["state"]["history"]["revision"].clone();
        assert!(dispatch("lab_edit", &args.to_string()).is_err());
        let mut wrong = args.clone();
        wrong["source"]["blake3"] = json!("f".repeat(64));
        assert!(dispatch("lab_relink", &wrong.to_string()).is_err());
        wrong = args.clone();
        wrong["media"]["timestamps"][2]["ticks"] = json!(3);
        assert!(dispatch("lab_relink", &wrong.to_string()).is_err());
        assert_eq!(run("lab_relink", args.clone())["linked"], true);
        args["discard"] = json!(false);
        run("lab_close", args.clone());
        assert_eq!(
            dispatch("lab_state", &args.to_string()).unwrap_err(),
            "session_closed"
        );
    }
}
