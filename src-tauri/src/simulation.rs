//! Additive Tauri commands (`sim_*`) for the physics simulation engine.
//! Keeps simulation state, background execution, cancellation, and file I/O
//! cleanly isolated from experimental video decoding and project documents.

use crate::{Result, message, worker::Host};
use rfd::AsyncFileDialog;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU32, AtomicU64, Ordering},
};
use tauri::State;
use tracker_lab::atomic_write;
use tracker_simulation::{
    ComparisonOptions, DerivationHints, DerivedInitialConditions, ElectricFieldGridResult,
    ElectricFieldGridSpec, ExperimentComparison, ExpressionValidation, ModelType, SimCatalog,
    SimulationConfig, SimulationResult, catalog, compare_experiment, comparison_to_csv,
    derive_initial_conditions, evaluate_electric_field_grid, result_to_csv,
    run_simulation_cancellable, validate_expression,
};

const MAX_SIM_CONFIG_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Default)]
struct ChannelState {
    latest_id: AtomicU32,
    cancel_epoch: AtomicU64,
}

#[derive(Default)]
pub struct SimHost {
    channels: Mutex<HashMap<String, Arc<ChannelState>>>,
}

impl SimHost {
    fn channel(&self, name: &str) -> Result<Arc<ChannelState>> {
        let mut map = self.channels.lock().map_err(message)?;
        Ok(map
            .entry(name.to_owned())
            .or_insert_with(|| Arc::new(ChannelState::default()))
            .clone())
    }

    fn begin(&self, channel: &str, request_id: u32) -> Result<(Arc<ChannelState>, u64)> {
        if request_id == 0 {
            return Err("invalid_config: requestId must be a positive integer".into());
        }
        let state = self.channel(channel)?;
        if state.latest_id.fetch_max(request_id, Ordering::AcqRel) >= request_id {
            return Err("superseded".into());
        }
        let epoch = state.cancel_epoch.load(Ordering::Acquire);
        Ok((state, epoch))
    }

    fn cancel(&self, channel: Option<&str>) -> Result<bool> {
        let map = self.channels.lock().map_err(message)?;
        match channel {
            Some(name) => {
                if let Some(st) = map.get(name) {
                    st.cancel_epoch.fetch_add(1, Ordering::AcqRel);
                    Ok(true)
                } else {
                    Ok(false)
                }
            }
            None => {
                let any = !map.is_empty();
                for st in map.values() {
                    st.cancel_epoch.fetch_add(1, Ordering::AcqRel);
                }
                Ok(any)
            }
        }
    }
}

fn read_config(path: &Path) -> Result<SimulationConfig> {
    if !path.is_file() {
        return Err("choose a regular simulation JSON file".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(message)?
        .take(MAX_SIM_CONFIG_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(message)?;
    if bytes.len() as u64 > MAX_SIM_CONFIG_BYTES {
        return Err("simulation configuration exceeds 16 MiB".into());
    }
    serde_json::from_slice(&bytes).map_err(message)
}

fn guard_sim_output(path: &Path, ext: &str, project_path: Option<&Path>) -> Result<()> {
    let valid = |p: &Path| p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext));
    if !valid(path) {
        return Err(format!("choose a .{ext} destination"));
    }
    if path.exists() {
        let target = std::fs::canonicalize(path).map_err(message)?;
        if !valid(&target) || project_path.is_some_and(|p| p == target.as_path()) {
            return Err("cannot overwrite an experiment or source file".into());
        }
        // Video projects and model files both use JSON. A standalone model
        // save has no active session and must protect even closed projects.
        if ext == "json" && read_config(&target).is_err() {
            return Err("This file is not a simulation model. Choose a different filename.".into());
        }
    }
    Ok(())
}

fn sanitize_filename(raw: Option<String>, default_base: &str, ext: &str) -> String {
    let base = raw
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| Path::new(s).file_name())
        .and_then(|s| s.to_str())
        .filter(|s| !s.contains(['/', '\\', '\0']))
        .unwrap_or(default_base);
    if base.to_ascii_lowercase().ends_with(ext) {
        base.to_owned()
    } else {
        format!("{base}{ext}")
    }
}

#[tauri::command]
pub fn sim_catalog() -> SimCatalog {
    catalog()
}

#[tauri::command]
pub fn sim_validate_expression(
    expression: String,
    parameters: Option<Vec<String>>,
) -> ExpressionValidation {
    let params = parameters.unwrap_or_default();
    validate_expression(&expression, &params)
}

#[tauri::command]
pub async fn sim_run(
    sim_host: State<'_, SimHost>,
    request_id: u32,
    channel: Option<String>,
    config: SimulationConfig,
) -> Result<SimulationResult> {
    let ch = channel.unwrap_or_else(|| "run".into());
    let (state, epoch) = sim_host.begin(&ch, request_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let is_cancelled = || {
            state.latest_id.load(Ordering::Acquire) != request_id
                || state.cancel_epoch.load(Ordering::Acquire) != epoch
        };
        run_simulation_cancellable(&config, &is_cancelled).map_err(message)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
pub fn sim_cancel(sim_host: State<'_, SimHost>, channel: Option<String>) -> Result<bool> {
    sim_host.cancel(channel.as_deref())
}

#[tauri::command]
pub async fn sim_field_grid(
    sim_host: State<'_, SimHost>,
    request_id: u32,
    channel: Option<String>,
    spec: ElectricFieldGridSpec,
) -> Result<ElectricFieldGridResult> {
    let ch = channel.unwrap_or_else(|| "field".into());
    let (state, epoch) = sim_host.begin(&ch, request_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let is_cancelled = || {
            state.latest_id.load(Ordering::Acquire) != request_id
                || state.cancel_epoch.load(Ordering::Acquire) != epoch
        };
        evaluate_electric_field_grid(&spec, &is_cancelled).map_err(message)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sim_derive_initial_conditions(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    tracks: Vec<u32>,
    first: usize,
    last: usize,
    model_type: ModelType,
    hints: Option<DerivationHints>,
) -> Result<DerivedInitialConditions> {
    host.get(session)?
        .call(Some(revision), move |w| {
            derive_initial_conditions(
                &w.doc.session,
                &tracks,
                first,
                last,
                model_type,
                hints.as_ref(),
            )
            .map_err(message)
        })
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sim_compare_experiment(
    host: State<'_, Host>,
    sim_host: State<'_, SimHost>,
    request_id: u32,
    channel: Option<String>,
    session: u32,
    revision: u64,
    tracks: Vec<u32>,
    first: usize,
    last: usize,
    config: SimulationConfig,
    options: Option<ComparisonOptions>,
) -> Result<ExperimentComparison> {
    let ch = channel.unwrap_or_else(|| format!("compare:{session}"));
    let (state, epoch) = sim_host.begin(&ch, request_id)?;

    // Briefly read immutable experimental series + calibration without blocking video decoding
    let (mechanics, calibration, media_size) = host
        .get(session)?
        .call(Some(revision), move |w| {
            let mechanics = w.doc.session.mechanics(&tracks).map_err(message)?;
            let exp = w.doc.session.experiment();
            Ok((
                mechanics,
                exp.calibration,
                Some((exp.media.width, exp.media.height)),
            ))
        })
        .await?;

    tauri::async_runtime::spawn_blocking(move || {
        let is_cancelled = || {
            state.latest_id.load(Ordering::Acquire) != request_id
                || state.cancel_epoch.load(Ordering::Acquire) != epoch
        };
        compare_experiment(
            &mechanics,
            calibration,
            media_size,
            first,
            last,
            &config,
            options.as_ref(),
            &is_cancelled,
        )
        .map_err(message)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
pub async fn sim_csv(
    sim_host: State<'_, SimHost>,
    request_id: Option<u32>,
    config: SimulationConfig,
) -> Result<String> {
    if let Some(req_id) = request_id {
        let (state, epoch) = sim_host.begin("csv", req_id)?;
        tauri::async_runtime::spawn_blocking(move || {
            let is_cancelled = || {
                state.latest_id.load(Ordering::Acquire) != req_id
                    || state.cancel_epoch.load(Ordering::Acquire) != epoch
            };
            let res = run_simulation_cancellable(&config, &is_cancelled).map_err(message)?;
            Ok(result_to_csv(&res))
        })
        .await
        .map_err(message)?
    } else {
        tauri::async_runtime::spawn_blocking(move || {
            let res = run_simulation_cancellable(&config, &|| false).map_err(message)?;
            Ok(result_to_csv(&res))
        })
        .await
        .map_err(message)?
    }
}

#[tauri::command]
pub async fn sim_export_csv(
    config: SimulationConfig,
    suggested_name: Option<String>,
) -> Result<bool> {
    let csv = tauri::async_runtime::spawn_blocking(move || {
        let res = run_simulation_cancellable(&config, &|| false).map_err(message)?;
        Ok::<String, String>(result_to_csv(&res))
    })
    .await
    .map_err(message)??;

    let name = sanitize_filename(suggested_name, "Simulation", ".csv");
    let Some(file) = AsyncFileDialog::new()
        .add_filter("CSV", &["csv"])
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        guard_sim_output(&path, "csv", None)?;
        atomic_write(&path, csv.as_bytes(), true).map_err(message)?;
        Ok(true)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sim_export_comparison_csv(
    host: State<'_, Host>,
    session: u32,
    revision: u64,
    tracks: Vec<u32>,
    first: usize,
    last: usize,
    config: SimulationConfig,
    options: Option<ComparisonOptions>,
    suggested_name: Option<String>,
) -> Result<bool> {
    let handle = host.get(session)?;
    let (mechanics, calibration, media_size, project_path) = handle
        .call(Some(revision), move |w| {
            let mechanics = w.doc.session.mechanics(&tracks).map_err(message)?;
            let exp = w.doc.session.experiment();
            Ok((
                mechanics,
                exp.calibration,
                Some((exp.media.width, exp.media.height)),
                w.doc.path().map(Path::to_path_buf),
            ))
        })
        .await?;

    let csv = tauri::async_runtime::spawn_blocking(move || {
        let comp = compare_experiment(
            &mechanics,
            calibration,
            media_size,
            first,
            last,
            &config,
            options.as_ref(),
            &|| false,
        )
        .map_err(message)?;
        Ok::<String, String>(comparison_to_csv(&comp))
    })
    .await
    .map_err(message)??;

    let name = sanitize_filename(suggested_name, "Simulation Comparison", ".csv");
    let Some(file) = AsyncFileDialog::new()
        .add_filter("CSV", &["csv"])
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    // Verify revision has not gone stale while dialog was open
    handle.call(Some(revision), |_| Ok(())).await?;
    tauri::async_runtime::spawn_blocking(move || {
        guard_sim_output(&path, "csv", project_path.as_deref())?;
        atomic_write(&path, csv.as_bytes(), true).map_err(message)?;
        Ok(true)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
pub async fn sim_save_config(
    config: SimulationConfig,
    suggested_name: Option<String>,
) -> Result<bool> {
    let bytes = serde_json::to_vec_pretty(&config).map_err(message)?;
    if bytes.len() as u64 > MAX_SIM_CONFIG_BYTES {
        return Err("simulation configuration exceeds 16 MiB".into());
    }
    let name = sanitize_filename(suggested_name, "Model.sim", ".json");
    let Some(file) = AsyncFileDialog::new()
        .add_filter("Simulation Model", &["json"])
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = file.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        guard_sim_output(&path, "json", None)?;
        atomic_write(&path, &bytes, true).map_err(message)?;
        Ok(true)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
pub async fn sim_load_config() -> Result<Option<SimulationConfig>> {
    let Some(file) = AsyncFileDialog::new()
        .add_filter("Simulation Model", &["json"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || read_config(&path).map(Some))
        .await
        .map_err(message)?
}

#[cfg(test)]
mod tests {
    use crate::install;
    #[test]
    fn model_save_protects_experiments_and_allows_model_roundtrip() {
        use super::{guard_sim_output, read_config};
        let dir = tempfile::tempdir().unwrap();
        let lab = dir.path().join("project.json");
        std::fs::write(&lab, br#"{"version":2,"experiment":{}}"#).unwrap();
        assert!(guard_sim_output(&lab, "json", None).is_err());
        assert!(guard_sim_output(&lab, "csv", None).is_err());
        assert!(guard_sim_output(&dir.path().join("movie.mov"), "csv", None).is_err());
        let path = dir.path().join("model.sim.json");
        let config = &tracker_simulation::catalog().presets[0].config;
        guard_sim_output(&path, "json", None).unwrap();
        tracker_lab::atomic_write(&path, &serde_json::to_vec_pretty(config).unwrap(), false)
            .unwrap();
        guard_sim_output(&path, "json", None).unwrap();
        assert_eq!(&read_config(&path).unwrap(), config);
    }
    #[test]
    #[ignore = "set TRACKER_TEST_PROJECT to a saved laboratory project"]
    fn mac_simulation_project() {
        use tracker_simulation::{
            ComparisonOptions, ModelType, compare_experiment, derive_initial_conditions,
        };
        let path = std::env::var_os("TRACKER_TEST_PROJECT").unwrap();
        let doc = tracker_lab::Document::open(std::path::Path::new(&path)).unwrap();
        let exp = doc.session.experiment();
        for track in &exp.tracks {
            let tracks = [track.id];
            let ic = derive_initial_conditions(
                &doc.session,
                &tracks,
                exp.clip.start,
                exp.clip.end,
                ModelType::ConstantAcceleration,
                None,
            );
            if exp.calibration.is_none() {
                assert!(ic.is_err());
                println!("Track {} correctly blocked without calibration", track.id);
                continue;
            }
            let ic = ic.unwrap();
            let mechanics = doc.session.mechanics(&tracks).unwrap();
            let result = compare_experiment(
                &mechanics,
                exp.calibration,
                Some((exp.media.width, exp.media.height)),
                exp.clip.start,
                exp.clip.end,
                &ic.config,
                Some(&ComparisonOptions {
                    dense_sample_count: Some(400),
                    ..Default::default()
                }),
                &|| false,
            )
            .unwrap();
            assert_eq!(result.samples.len(), mechanics.samples.len());
            assert_eq!(result.dense_overlay_pixels.as_ref().unwrap().len(), 400);
            assert!(result.stats.position_2d.unwrap().rms.is_finite());
            for (row, sim) in result
                .samples
                .iter()
                .zip(&result.simulation.bodies[0].samples)
            {
                assert_eq!(row.t_s, doc.session.time_at(row.frame).unwrap());
                assert_eq!(sim.t_s, row.t_s);
            }
            println!(
                "Track {} checked {} frame times, last {:.5} s",
                track.id,
                result.samples.len(),
                result.samples.last().unwrap().t_s
            );
        }
    }
    use serde_json::{Value, json};
    use tauri::{
        WebviewWindow, WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
        test::{MockRuntime, mock_builder, mock_context, noop_assets},
        webview::InvokeRequest,
    };

    fn invoke(
        window: &WebviewWindow<MockRuntime>,
        cmd: &str,
        body: Value,
    ) -> std::result::Result<InvokeResponseBody, Value> {
        tauri::test::get_ipc_response(
            window,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
    }

    #[test]
    fn simulation_ipc_router_and_experiment_integration() {
        let app = install(mock_builder())
            .build(mock_context(noop_assets()))
            .unwrap();
        let win = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let call = |name, args| {
            invoke(&win, name, args)
                .unwrap()
                .deserialize::<Value>()
                .unwrap()
        };

        // 1. Catalog & expression validation
        let cat = call("sim_catalog", json!({}));
        assert_eq!(cat["models"].as_array().unwrap().len(), 18);
        assert!(cat["presets"].as_array().unwrap().len() >= 8);

        let expr_ok = call(
            "sim_validate_expression",
            json!({"expression": "-k*x - b*vx", "parameters": ["k", "b"]}),
        );
        assert_eq!(expr_ok["valid"], true);
        let expr_bad = call(
            "sim_validate_expression",
            json!({"expression": "eval(1+1)"}),
        );
        assert_eq!(expr_bad["valid"], false);

        // 2. Standalone sim_run + superseded request check + sim_csv
        let preset_cfg = cat["presets"][0]["config"].clone();
        let res = call(
            "sim_run",
            json!({"requestId": 2, "channel": "test", "config": preset_cfg}),
        );
        assert_eq!(res["diagnostics"]["stable"], true);
        let stale = invoke(
            &win,
            "sim_run",
            json!({"requestId": 1, "channel": "test", "config": preset_cfg}),
        );
        assert_eq!(stale.err().unwrap(), "superseded");

        let csv = call("sim_csv", json!({"config": preset_cfg}));
        assert!(csv.as_str().unwrap().starts_with("t_s,x_m,y_m"));

        // 3. Electric field grid
        let grid = call(
            "sim_field_grid",
            json!({
                "requestId": 1,
                "spec": {
                    "charges": [{"x_m": 0.0, "y_m": 0.0, "charge_c": 1e-6}],
                    "min_x_m": -1.0, "max_x_m": 1.0,
                    "min_y_m": -1.0, "max_y_m": 1.0,
                    "nx": 4, "ny": 4
                }
            }),
        );
        assert_eq!(grid["points"].as_array().unwrap().len(), 16);

        // 4. Open example experiment -> derive ICs -> compare -> verify stale_revision check
        let doc = call("lab_open", json!({"kind": "example"}));
        let session = doc["state"]["session"].as_u64().unwrap();
        let rev = doc["state"]["history"]["revision"].as_u64().unwrap();

        let derived = call(
            "sim_derive_initial_conditions",
            json!({
                "session": session,
                "revision": rev,
                "tracks": [1],
                "first": 2,
                "last": 12,
                "modelType": "constant_acceleration"
            }),
        );
        let comp = call(
            "sim_compare_experiment",
            json!({
                "requestId": 1,
                "session": session,
                "revision": rev,
                "tracks": [1],
                "first": 2,
                "last": 12,
                "config": derived["config"],
                "options": {"dense_sample_count": 50, "position_uncertainty_m": 0.005}
            }),
        );
        assert_eq!(comp["samples"].as_array().unwrap().len(), 11);
        assert_eq!(comp["dense_overlay_pixels"].as_array().unwrap().len(), 50);
        assert!(comp["stats"]["y"]["r_squared"].as_f64().unwrap() > 0.9995);

        // Stale revision fails cleanly
        let stale_rev = invoke(
            &win,
            "sim_compare_experiment",
            json!({
                "requestId": 2,
                "session": session,
                "revision": rev + 99,
                "tracks": [1],
                "first": 2,
                "last": 12,
                "config": derived["config"]
            }),
        );
        assert_eq!(stale_rev.err().unwrap(), "stale_revision");

        // Cancel returns boolean cleanly
        let cancelled = call("sim_cancel", json!({"channel": "test"}));
        assert_eq!(cancelled, true);

        call(
            "lab_close",
            json!({"session": session, "revision": rev, "discard": true}),
        );
    }
}
