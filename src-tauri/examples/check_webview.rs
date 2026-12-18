//! Opt-in smoke test of the embedded Svelte bundle and native IPC in a real
//! hidden WKWebView. Use isolated storage, bundled examples and no file pickers.
#[cfg(all(target_os = "macos", feature = "custom-protocol"))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::{thread, time::Duration};
    use tauri::{Manager, webview::PageLoadEvent};
    let mut context = tauri::generate_context!();
    let recovery = tempfile::tempdir()?;
    for window in &mut context.config_mut().app.windows {
        window.width = 1440.0;
        window.visible = false;
        window.focus = false;
        window.incognito = true;
    }
    const CHECK: &str = r##"
            (async () => {
                const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name,args);
                const {state} = await invoke("lab_open", {kind:"example"});
                const version = {session:state.session, revision:state.history.revision};
                const query = (value) => invoke("lab_query", {...version, tracks:[1], query:value});
                const f = await query({type:"curve_fit",target:"Vy",model:"Linear",first:2,last:12});
                const y = await query({type:"fit",axis:"Y",model:"Quadratic",first:2,last:12});
                if (f.count !== 9 || !(Math.abs(f.c1+10.27203917)<1e-6)
                    || y.count !== 11 || !(Math.abs(2*y.c2_m_s2+10.26901634)<1e-6)) {
                    throw Error("unexpected regression result");
                }
                await invoke("lab_close", {...version, discard:true});
                // WKWebView can finish navigation before the module mounts.
                for (let i = 0; i < 100 && !document.querySelector("#app > *"); ++i) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                if (!document.querySelector("#app > *") || window.__errors?.length) {
                    throw Error("Mount check: " + JSON.stringify([document.readyState, window.__errors]));
                }
                const waitFor = async (pred, label, ms = 8000) => {
                    const end = Date.now() + ms;
                    while (Date.now() < end) {
                        const v = pred();
                        if (v) return v;
                        await new Promise(resolve => setTimeout(resolve, 40));
                    }
                    const problem = document.querySelector(".status-chip.err, .toast.error, .compare .status-slot");
                    throw Error("Timed out waiting for " + label + " " + (problem?.innerText || JSON.stringify(window.__errors)));
                };
                const workspace = name => {
                    const tab = [...document.querySelectorAll(".workspaces button")].find(b => b.textContent.trim() === name);
                    if (!tab) throw Error("Missing workspace " + name);
                    tab.click();
                };
                workspace("Simulation");
                const catalog = await invoke("sim_catalog");
                const models = await waitFor(() => {
                    const buttons = [...document.querySelectorAll(".library .item")];
                    return buttons.length === catalog.models.length && buttons;
                }, "full model library");
                for (const button of models) {
                    const name = button.querySelector(".title").innerText;
                    button.click();
                    await waitFor(() => button.classList.contains("current") &&
                        document.querySelector(".transport .play:enabled"), name + " result");
                    const slider = document.querySelector('[aria-label="Simulation time"]');
                    const time = () => Number(slider.getAttribute("aria-valuenow"));
                    const before = time();
                    document.querySelector('.transport [aria-label="Step forward"]').click();
                    await waitFor(() => time() > before, name + " time step");
                    if (window.__errors.length) throw Error(name + " " + JSON.stringify(window.__errors));
                }
                workspace("Video");
                // Open the interactive Ball Toss Tutorial from the welcome screen
                const tutBtn = await waitFor(
                    () => [...document.querySelectorAll("button")].find(b => b.textContent?.includes("Ball Toss Tutorial")),
                    "Ball Toss Tutorial button"
                );
                tutBtn.click();
                await waitFor(() => document.querySelector(".guide-rail"), "TutorialGuide rail");
                const runChapterDemo = async (expectedTitle) => {
                    await waitFor(
                        () => document.querySelector(".chapter-title")?.textContent?.trim() === expectedTitle,
                        "chapter " + expectedTitle
                    );
                    const btn = await waitFor(() => document.querySelector(".demo-btn:enabled"), "demo button on " + expectedTitle);
                    btn.click();
                    // Allow Svelte to render the busy state before testing completion.
                    await new Promise(resolve => setTimeout(resolve, 30));
                    await waitFor(() => document.querySelector(".demo-btn:enabled"), "demo finish on " + expectedTitle, 10000);
                    const error = document.querySelector(".toast.error");
                    if (error) throw Error(expectedTitle + ": " + error.textContent);
                };
                const nextChapter = () => {
                    const btn = [...document.querySelectorAll(".rail-foot button")].find(b => b.textContent?.includes("Next"));
                    if (!btn) throw Error("Missing Next button");
                    btn.click();
                };
                // Walk all 14 chapters and execute real live demonstrations in WKWebView
                const chapters = [
                    "Meet the Lab & Playback",
                    "Trimming, Stride & Timing",
                    "Scale Calibration",
                    "Coordinate Axes & Rotation",
                    "Manual Marking, Loupe & Undo",
                    "Assisted Auto-Tracking",
                    "Stage Overlays, Vectors & Zoom",
                    "Interactive Graphs & Dual Plots",
                    "Curve Fitting & Residuals",
                    "Mass, Dynamics & Bounce Impulse",
                    "Multi-Object Compare & System (CM)",
                    "Harmonic Oscillation & Sinusoidal Fit",
                    "Polar Rotation & Data Table",
                    "Save, Export, Import & Recovery"
                ];
                for (let i = 0; i < chapters.length; i++) {
                    await runChapterDemo(chapters[i]);
                    if (chapters[i] === "Curve Fitting & Residuals") {
                        await waitFor(() => document.querySelector(".hero-num")?.textContent?.includes("9.81"), "quadratic fit -9.81");
                        workspace("Compare");
                        await waitFor(() => document.querySelector(".compare .stats tbody td.good"), "Ball Toss comparison");
                        const select = await waitFor(() => document.querySelector('.compare select[aria-label="Model"]'), "comparison models");
                        select.value = "coupled_springs";
                        select.dispatchEvent(new Event("change", { bubbles: true }));
                        await waitFor(() => document.querySelector('.compare option[value="mass_1"]') &&
                            document.querySelector(".compare .stats tbody td"), "two-body comparison");
                        workspace("Video");
                        await waitFor(() => document.querySelector(".guide-rail"), "restored tutorial");
                    }
                    if (chapters[i] === "Harmonic Oscillation & Sinusoidal Fit") {
                        await waitFor(() => document.querySelector(".hero-num")?.textContent?.includes("1.25"), "sinusoidal fit 1.25 Hz");
                    }
                    if (i < chapters.length - 1) nextChapter();
                }
                if (window.__errors?.length) {
                    throw Error("Runtime errors during tutorial: " + JSON.stringify(window.__errors));
                }
                window.__trackerTest = "ok";
            })().catch(error => {window.__trackerTest = "error: " + String(error)});
        "##;
    const REPORT: &str = r#"
    ;window.__errors = [];
    addEventListener('error', e=>window.__errors.push([e.message, e.filename, e.lineno, e.colno, e.target?.src, e.error?.stack]),true);
    addEventListener('unhandledrejection', e=>window.__errors.push(String(e.reason)));
    addEventListener('securitypolicyviolation',e=>window.__errors.push([e.violatedDirective,e.blockedURI]));
    "#;
    let builder = tauri::Builder::default()
        .append_invoke_initialization_script(REPORT)
        .on_page_load(|webview, event| {
            if event.event() != PageLoadEvent::Finished || webview.label() != "main" {
                return;
            }
            let webview = webview.clone();
            webview.eval(CHECK).expect("run smoke test");
            thread::spawn(move || {
                for _ in 0..1200 {
                    thread::sleep(Duration::from_millis(100));
                    let handle = webview.app_handle().clone();
                    let report = move |json: String| {
                        let Ok(value) = serde_json::from_str::<String>(&json) else {
                            return;
                        };
                        match value.as_str() {
                            "pending" => (),
                            "ok" => {
                                println!(
                                    "WKWebView stepped every simulation model, compared Ball Toss, verified fits through IPC and completed 14 tutorial chapters."
                                );
                                handle.exit(0);
                            }
                            _ => {
                                eprintln!("{value}");
                                handle.exit(1);
                            }
                        }
                    };
                    if webview
                        .eval_with_callback("window.__trackerTest || 'pending'", report)
                        .is_err()
                    {
                        return;
                    }
                }
            });
        });
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(120));
        eprintln!("Timed out waiting for WKWebView smoke test.");
        std::process::exit(1);
    });
    let code = tracker_desktop::install_for_check(builder, recovery.path().to_owned())
        .build(context)?
        .run_return(|_, _| {});
    recovery.close()?;
    if code == 0 {
        Ok(())
    } else {
        Err("WKWebView check failed".into())
    }
}

#[cfg(not(all(target_os = "macos", feature = "custom-protocol")))]
fn main() {
    eprintln!("Requires macOS and --features custom-protocol with a built frontend");
    std::process::exit(2);
}
