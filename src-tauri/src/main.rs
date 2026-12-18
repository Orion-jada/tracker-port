#[cfg(target_os = "macos")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(not(feature = "custom-protocol"))]
    {
        // Report missing development prerequisites before opening a window.
        let ui = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend");
        if !ui.join("package.json").is_file() {
            return Err("The Svelte frontend has not been added yet. Use tracker-cli for headless analysis.".into());
        }
        if std::net::TcpStream::connect("127.0.0.1:5173").is_err() {
            return Err("Start the project's Vite server at http://127.0.0.1:5173 first.".into());
        }
    }
    tracker_desktop::install(tauri::Builder::default()).run(tauri::generate_context!())?;
    Ok(())
}
#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("The AVFoundation desktop host currently runs on macOS.");
}
