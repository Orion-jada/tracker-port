#![cfg(target_os = "macos")]
//! Tauri host commands for the Mac application.
mod recovery;
mod simulation;
#[cfg(test)]
mod tests;
mod worker;
use rfd::AsyncFileDialog;
use serde::{Deserialize, Serialize};
use tauri::{State, ipc::Response};
use tracker_engine::{
    Axis, Calibration, Clip, CurveFit, CurveRequest, Edit, Fit, History, Interval,
    MeasurementOptions, Measurements, Mechanics, Media, Model, Track,
};
use tracker_lab::{Document, PreviewSize, Source};
use tracker_lab::{GraphImage, ImageFormat};
use worker::Host;

const TUTORIAL_VIDEO: &[u8] = include_bytes!("../../assets/ball-toss-tutorial.mp4");

type Result<T> = std::result::Result<T, String>;
fn message(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
struct Snapshot {
    recovery_error: Option<String>,
    session: u32,
    history: History,
    filename: Option<String>,
    source: Option<Source>,
    linked: bool,
    clip: Clip,
    calibration: Option<Calibration>,
    #[serde(skip_serializing_if = "Option::is_none")]
    camera_motion: Option<tracker_engine::CameraMotion>,
    ruler: Option<tracker_engine::Ruler>,
    tracks: Vec<Track>,
}

#[derive(Serialize)]
struct Opened {
    state: Snapshot,
    media: Media,
    #[serde(skip_serializing_if = "Option::is_none")]
    iphone_timing: Option<tracker_lab::IphoneTiming>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum OpenKind {
    Video,
    Project,
    Example,
    Tutorial,
}

fn video_dialog() -> AsyncFileDialog {
    AsyncFileDialog::new().add_filter("Video", &["mp4", "mov", "m4v"])
}

#[tauri::command]
async fn lab_open(host: State<'_, Host>, kind: OpenKind) -> Result<Option<Opened>> {
    let file = match kind {
        OpenKind::Example => {
            return host
                .start(|| {
                    Document::decode(include_bytes!("../../research/ball-toss-input.json"))
                        .map_err(message)
                })
                .await
                .map(Some);
        }
        OpenKind::Tutorial => {
            return host
                .start(|| {
                    Document::from_embedded_video(
                        "ball-toss-tutorial.mp4",
                        TUTORIAL_VIDEO,
                        Some("Orange Ball"),
                    )
                    .map_err(message)
                })
                .await
                .map(Some);
        }
        OpenKind::Video => video_dialog().pick_file().await,
        OpenKind::Project => {
            AsyncFileDialog::new()
                .add_filter("Experiment or Tracker project", &["json", "trk", "trz"])
                .pick_file()
                .await
        }
    };
    let Some(file) = file else { return Ok(None) };
    let path = file.path().to_owned();
    host.start(move || {
        if matches!(kind, OpenKind::Video) {
            return Document::from_video(&path).map_err(message);
        }
        Document::open(&path).map_err(message)
    })
    .await
    .map(Some)
}

#[tauri::command]
async fn lab_state(host: State<'_, Host>, session: u32) -> Result<Snapshot> {
    host.get(session)?.call(None, |w| Ok(w.snapshot())).await
}

#[tauri::command]
async fn lab_frame(
    host: State<'_, Host>,
    session: u32,
    request: u32,
    frame: usize,
    size: PreviewSize,
) -> Result<Response> {
    host.get(session)?
        .frame(request, frame, size)
        .await
        .map(Response::new)
}

#[tauri::command]
async fn lab_edit(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    edit: Edit,
    display: Option<u32>,
) -> Result<Snapshot> {
    host.get(session)?
        .call(Some(revision), move |w| {
            match &edit {
                Edit::Place { frame, .. } => w.confirm(display, Some(*frame))?,
                Edit::Calibrate { .. } => {
                    w.confirm(display, None)?;
                    if let Some(motion) = &w.doc.session.experiment().camera_motion {
                        w.confirm(display, Some(motion.reference)).map_err(|_| {
                            format!("Calibrate on camera reference frame {}", motion.reference)
                        })?;
                    }
                }
                _ => {}
            }
            w.doc.session.edit(edit).map_err(message)?;
            Ok(w.snapshot())
        })
        .await
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Query {
    Series,
    Measurements(MeasurementOptions),
    CurveFit(CurveRequest),
    Fit {
        axis: Axis,
        model: Model,
        first: usize,
        last: usize,
    },
    Interval {
        first: usize,
        last: usize,
    },
    Csv,
}
#[derive(Serialize)]
#[serde(untagged)]
enum Data {
    Series(Mechanics),
    Measurements(Measurements),
    CurveFit(CurveFit),
    Fit(Fit),
    Interval(Interval),
    Csv(String),
}

#[tauri::command]
async fn lab_query(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    tracks: Vec<u32>,
    query: Query,
) -> Result<Data> {
    host.get(session)?
        .call(Some(revision), move |w| {
            let series = || w.doc.session.mechanics(&tracks).map_err(message);
            Ok(match query {
                Query::Series => Data::Series(series()?),
                Query::Measurements(options) => Data::Measurements(
                    w.doc
                        .session
                        .measurements(&tracks, options)
                        .map_err(message)?,
                ),
                Query::CurveFit(request) => {
                    Data::CurveFit(series()?.curve_fit(request).map_err(message)?)
                }
                Query::Fit {
                    axis,
                    model,
                    first,
                    last,
                } => Data::Fit(
                    series()?
                        .motion()
                        .fit(axis, model, first..=last)
                        .map_err(message)?,
                ),
                Query::Interval { first, last } => {
                    Data::Interval(series()?.interval(first..=last).map_err(message)?)
                }
                Query::Csv => Data::Csv(series()?.csv()),
            })
        })
        .await
}

#[tauri::command]
async fn lab_save(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    save_as: bool,
) -> Result<Option<Snapshot>> {
    let handle = host.get(session)?;
    let needs_name = handle
        .call(Some(revision), |w| Ok(w.doc.path().is_none()))
        .await?;
    let path = if save_as || needs_name {
        let Some(file) = AsyncFileDialog::new()
            .add_filter("Experiment", &["json"])
            .set_file_name("Experiment.json")
            .save_file()
            .await
        else {
            return Ok(None);
        };
        Some(file.path().to_owned())
    } else {
        None
    };
    handle
        .call(Some(revision), move |w| {
            if let Some(path) = path {
                w.doc.save_as(&path, true)
            } else {
                w.doc.save()
            }
            .map_err(message)?;
            Ok(Some(w.snapshot()))
        })
        .await
}

#[tauri::command]
async fn lab_export(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    tracks: Vec<u32>,
    measurements: Option<MeasurementOptions>,
) -> Result<bool> {
    let handle = host.get(session)?;
    let Some(file) = AsyncFileDialog::new()
        .add_filter("CSV", &["csv"])
        .set_file_name(if measurements.is_some() {
            "Measurements with uncertainty.csv"
        } else {
            "Measurements.csv"
        })
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    handle
        .call(Some(revision), move |w| {
            match measurements {
                Some(options) => w.doc.export_measurements(&tracks, options, &path, true),
                None => w.doc.export_csv(&tracks, &path, true),
            }
            .map_err(message)?;
            Ok(true)
        })
        .await
}

#[tauri::command]
async fn lab_export_image(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    format: ImageFormat,
    suggested_name: String,
    bytes: Vec<u8>,
) -> Result<bool> {
    let handle = host.get(session)?;
    let image = handle
        .call(Some(revision), move |_| {
            GraphImage::new(format, bytes).map_err(message)
        })
        .await?;
    let Some(file) = AsyncFileDialog::new()
        .add_filter("Graph", &[format.extension()])
        .set_file_name(format.suggested_name(&suggested_name))
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    handle
        .call(Some(revision), move |w| {
            w.doc.export_image(&image, &path, true).map_err(message)?;
            Ok(true)
        })
        .await
}

#[tauri::command]
async fn lab_relink(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
) -> Result<Option<Snapshot>> {
    let handle = host.get(session)?;
    let Some(file) = AsyncFileDialog::new()
        .add_filter(
            "Video or original Tracker archive",
            &["mp4", "mov", "m4v", "trz"],
        )
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path().to_owned();
    handle
        .call(Some(revision), move |w| {
            w.doc.relink(&path).map_err(message)?;
            w.displayed = None;
            Ok(Some(w.snapshot()))
        })
        .await
}

#[tauri::command]
async fn lab_stabilize(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    display: u32,
    options: tracker_lab::CameraOptions,
) -> Result<Option<Snapshot>> {
    let handle = host.get(session)?;
    let latest = handle.latest.clone();
    handle
        .call(Some(revision), move |w| {
            w.confirm(Some(display), Some(options.reference))?;
            let applied = w
                .doc
                .stabilize(options, || {
                    latest.load(std::sync::atomic::Ordering::Acquire) != display
                })
                .map_err(message)?;
            Ok(applied.then(|| w.snapshot()))
        })
        .await
}

#[tauri::command]
async fn lab_track(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    display: u32,
    options: tracker_lab::TrackingOptions,
) -> Result<Tracked> {
    let mut batch = lab_track_many(host, session, revision, display, vec![options]).await?;
    Ok(Tracked {
        state: batch.state,
        run: batch.runs.remove(0).run,
    })
}

#[derive(Serialize)]
struct TrackedBatch {
    state: Snapshot,
    runs: Vec<tracker_lab::ObjectRun>,
}

#[tauri::command]
async fn lab_track_many(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    display: u32,
    options: Vec<tracker_lab::TrackingOptions>,
) -> Result<TrackedBatch> {
    let start = options.first().ok_or("select at least one track")?.start;
    let handle = host.get(session)?;
    let latest = handle.latest.clone();
    handle
        .call(Some(revision), move |w| {
            w.confirm(Some(display), Some(start))?;
            let runs = w
                .doc
                .track_many(&options, || {
                    latest.load(std::sync::atomic::Ordering::Acquire) != display
                })
                .map_err(message)?;
            Ok(TrackedBatch {
                state: w.snapshot(),
                runs,
            })
        })
        .await
}

#[derive(Serialize)]
struct Tracked {
    state: Snapshot,
    run: tracker_lab::Run,
}

#[tauri::command]
async fn lab_close(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    discard: bool,
) -> Result<()> {
    host.get(session)?
        .call(Some(revision), move |w| {
            if !discard && w.doc.session.history().dirty {
                return Err("unsaved_changes".into());
            }
            if let Some(c) = &mut w.checkpoint {
                c.clear()?;
            }
            w.closed = true;
            Ok(())
        })
        .await?;
    host.remove(session)
}

#[tauri::command]
async fn lab_recovery_list(host: State<'_, Host>) -> Result<Vec<recovery::Entry>> {
    let store = host.store()?;
    tauri::async_runtime::spawn_blocking(move || store.list())
        .await
        .map_err(message)?
}

#[tauri::command]
async fn lab_recover(host: State<'_, Host>, id: String) -> Result<Opened> {
    host.recover(id).await
}

#[tauri::command]
async fn lab_discard_recovery(host: State<'_, Host>, id: String) -> Result<()> {
    let store = host.store()?;
    tauri::async_runtime::spawn_blocking(move || store.discard(&id))
        .await
        .map_err(message)?
}

/// Register with the desktop builder before running the application's context.
pub fn install<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(not(test))]
    let builder = builder.setup(|app| {
        use tauri::Manager;
        let root = app.path().app_local_data_dir()?.join("Recovery");
        app.manage(Host::with_store(recovery::Store(root)));
        app.manage(simulation::SimHost::default());
        Ok(())
    });
    #[cfg(test)]
    let builder = builder
        .manage(Host::default())
        .manage(simulation::SimHost::default());
    register(builder)
}

/// Run integration checks without reading or writing the user's drafts.
#[doc(hidden)]
pub fn install_for_check<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
    recovery_dir: std::path::PathBuf,
) -> tauri::Builder<R> {
    register(
        builder
            .manage(Host::with_store(recovery::Store(recovery_dir)))
            .manage(simulation::SimHost::default()),
    )
}

fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        lab_open,
        lab_state,
        lab_frame,
        lab_edit,
        lab_query,
        lab_save,
        lab_export,
        lab_relink,
        lab_stabilize,
        lab_track,
        lab_track_many,
        lab_close,
        lab_export_image,
        lab_recovery_list,
        lab_recover,
        lab_discard_recovery,
        simulation::sim_catalog,
        simulation::sim_validate_expression,
        simulation::sim_run,
        simulation::sim_cancel,
        simulation::sim_field_grid,
        simulation::sim_derive_initial_conditions,
        simulation::sim_compare_experiment,
        simulation::sim_csv,
        simulation::sim_export_csv,
        simulation::sim_export_comparison_csv,
        simulation::sim_save_config,
        simulation::sim_load_config
    ])
}
