//! JSON bridge from the browser dev server to `tracker-simulation` (development only).
//!
//! Protocol: the host writes the command name and JSON arguments into memory
//! obtained from `bridge_alloc`, calls `bridge_call`, then reads the UTF-8
//! response from `bridge_result_ptr` / `bridge_result_len`. A return value of 0
//! means the response is JSON; 1 means it is an error string using the same
//! codes as the Tauri `sim_*` commands.

use serde::Deserialize;
use std::cell::RefCell;
use tracker_simulation::{
    ElectricFieldGridSpec, SimulationConfig, catalog, evaluate_electric_field_grid,
    result_to_csv, run_simulation, validate_expression,
};

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from a single `bridge_alloc` call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bridge_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn bridge_result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunArgs {
    config: SimulationConfig,
}

#[derive(Deserialize)]
struct GridArgs {
    spec: ElectricFieldGridSpec,
}

#[derive(Deserialize)]
struct ExprArgs {
    expression: String,
    #[serde(default)]
    parameters: Vec<String>,
}

fn dispatch(command: &str, args: &str) -> Result<String, String> {
    let json = |e: serde_json::Error| format!("invalid_config: {e}");
    match command {
        "sim_catalog" => serde_json::to_string(&catalog()).map_err(json),
        "sim_validate_expression" => {
            let a: ExprArgs = serde_json::from_str(args).map_err(json)?;
            serde_json::to_string(&validate_expression(&a.expression, &a.parameters)).map_err(json)
        }
        "sim_run" => {
            let a: RunArgs = serde_json::from_str(args).map_err(json)?;
            let result = run_simulation(&a.config).map_err(|e| e.to_string())?;
            serde_json::to_string(&result).map_err(json)
        }
        "sim_csv" => {
            let a: RunArgs = serde_json::from_str(args).map_err(json)?;
            let result = run_simulation(&a.config).map_err(|e| e.to_string())?;
            serde_json::to_string(&result_to_csv(&result)).map_err(json)
        }
        "sim_field_grid" => {
            let a: GridArgs = serde_json::from_str(args).map_err(json)?;
            let grid = evaluate_electric_field_grid(&a.spec, &|| false).map_err(|e| e.to_string())?;
            serde_json::to_string(&grid).map_err(json)
        }
        other => Err(format!("unsupported_in_preview: {other}")),
    }
}

/// # Safety
/// Both buffers must be valid UTF-8 written into memory from `bridge_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bridge_call(
    cmd_ptr: *const u8,
    cmd_len: usize,
    args_ptr: *const u8,
    args_len: usize,
) -> u32 {
    let command = unsafe { std::slice::from_raw_parts(cmd_ptr, cmd_len) };
    let args = unsafe { std::slice::from_raw_parts(args_ptr, args_len) };
    let outcome = match (std::str::from_utf8(command), std::str::from_utf8(args)) {
        (Ok(c), Ok(a)) => dispatch(c, a),
        _ => Err("invalid_config: arguments are not UTF-8".into()),
    };
    let (code, bytes) = match outcome {
        Ok(s) => (0, s.into_bytes()),
        Err(e) => (1, e.into_bytes()),
    };
    RESULT.with(|r| *r.borrow_mut() = bytes);
    code
}
