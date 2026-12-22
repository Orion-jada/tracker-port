use super::*;
use serde_json::{Value, json};
use tauri::{
    Manager, WebviewWindow, WebviewWindowBuilder,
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
fn exercise_command_router() {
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
    let doc = call("lab_open", json!({"kind":"example"}));
    assert_eq!(doc["media"]["timestamps"].as_array().unwrap().len(), 13);
    let id = &doc["state"]["session"];
    let rev = doc["state"]["history"]["revision"].as_u64().unwrap();
    let fit = call(
        "lab_query",
        json!({"session":id,"revision":rev,"tracks":[1],
        "query":{"type":"fit","first":2,"last":12,"axis":"Y","model":"Quadratic"}}),
    );
    assert!((fit["c2_m_s2"].as_f64().unwrap() * 2. + 10.26901634).abs() < 1e-7);
    let velocity = call(
        "lab_query",
        json!({"session":id,"revision":rev,"tracks":[1],
        "query":{"type":"curve_fit","first":2,"last":12,"target":"Vy","model":"Linear"}}),
    );
    assert_eq!(velocity["count"], 9);
    assert_eq!(velocity["slope_unit"], "m/s²");
    assert!((velocity["c1"].as_f64().unwrap() + 10.27).abs() < 0.1);
    let estimate = call(
        "lab_query",
        json!({"session":id,"revision":rev,"tracks":[1],
               "query":{"type":"measurements","window":7,"position_sigma_px":1.0}}),
    );
    assert_eq!(estimate["length_unit"], "m");
    assert_eq!(estimate["tracks"][0]["samples"][7]["window_used"], 7);
    assert!(
        estimate["tracks"][0]["samples"][7]["acceleration_sigma"]["y"]
            .as_f64()
            .unwrap()
            > 0.
    );
    let automatic = call(
        "lab_query",
        json!({"session":id,"revision":rev,"tracks":[1],"query":{"type":"measurements"}}),
    );
    assert_eq!(automatic["options"]["window"], 11);
    assert!(
        invoke(
            &win,
            "lab_query",
            json!({"session":id,"revision":rev,"tracks":[1],
                 "query":{"type":"measurements","window":8}})
        )
        .is_err()
    );
    let image_args = json!({"session":id,"revision":rev,"format":"svg","suggestedName":"example.svg","bytes":[65]});
    let image_err = invoke(&win, "lab_export_image", image_args).err().unwrap();
    assert!(image_err.as_str().unwrap().contains("SVG graph"));
    let change = json!({"session":id,"revision":rev,"edit":{"type":"erase","track":1,"frame":5}});
    assert_eq!(
        call("lab_edit", change.clone())["history"]["can_undo"],
        true
    );
    assert_eq!(
        invoke(&win, "lab_edit", change).err().unwrap(),
        "stale_revision"
    );
    assert_eq!(
        call(
            "lab_edit",
            json!({"session":id,"revision":rev+1,"edit":{"type":"undo"}})
        )["history"]["can_redo"],
        true
    );
    let mut close = json!({"session":id,"revision":rev+2,"discard":false});
    assert_eq!(
        invoke(&win, "lab_close", close.clone()).err().unwrap(),
        "unsaved_changes"
    );
    close["discard"] = json!(true);
    call("lab_close", close);
    assert_eq!(
        invoke(&win, "lab_state", json!({"session":id}))
            .err()
            .unwrap(),
        "session_closed"
    );
}

#[test]
#[ignore = "requires a real Mac video decoder and TRACKER_TEST_VIDEO"]
fn mac_video_and_marking() {
    let path = std::path::PathBuf::from(std::env::var_os("TRACKER_TEST_VIDEO").unwrap());
    let dir = tempfile::tempdir().unwrap();
    let video = dir.path().join("test.mp4");
    std::fs::copy(&path, &video).unwrap();
    let input = video.clone();
    let app = install(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    let win = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let host = app.state::<Host>();
    let opened = tauri::async_runtime::block_on(
        host.start(move || Document::from_video(&input).map_err(message)),
    )
    .unwrap();
    let session = opened.state.session;
    let frame = |request, n, size: &str| {
        invoke(
            &win,
            "lab_frame",
            json!({"session":session,"request":request,"frame":n,"size":size}),
        )
    };
    let size = opened.media.width as usize * opened.media.height as usize;
    let full = frame(1, 3, "full").unwrap();
    let InvokeResponseBody::Raw(raw) = full else {
        panic!("expected binary image")
    };
    assert_eq!(raw.len(), 20 + size * 4);
    assert_eq!(raw[8..12], 3u32.to_le_bytes());
    let edit = |display, n| {
        invoke(
            &win,
            "lab_edit",
            json!({"session":session,"display":display,"revision":0,
        "edit":{"type":"place","frame":n,"track":1,"pixel":{"x":31.2,"y":42.3}}}),
        )
    };
    assert_eq!(edit(1, 4).err().unwrap(), "stale_frame");
    frame(2, 4, "proxy").unwrap();
    assert_eq!(edit(2, 4).err().unwrap(), "frame_pending");
    frame(3, 4, "full").unwrap();
    assert_eq!(frame(2, 2, "full").err().unwrap(), "superseded");
    assert_eq!(edit(1, 3).err().unwrap(), "stale_frame");
    edit(3, 4).unwrap();
    let dest = dir.path().join("saved.json");
    let copy = dest.clone();
    tauri::async_runtime::block_on(host.get(session).unwrap().call(Some(1), move |w| {
        w.doc.save_as(&copy, false).map_err(message)
    }))
    .unwrap();
    let mut reloaded = Document::open(&dest).unwrap();
    reloaded.link_sibling().unwrap();
    assert_eq!(
        reloaded.preview(3, PreviewSize::Full).unwrap().rgba,
        &raw[20..]
    );
    assert_eq!(reloaded.session.track(1).unwrap().marks[0].frame, 4);
    let mut bytes = std::fs::read(&video).unwrap();
    bytes[0] ^= 1;
    let wrong = dir.path().join("different.mp4");
    std::fs::write(&wrong, bytes).unwrap();
    assert!(reloaded.relink(&wrong).is_err());
    assert!(reloaded.linked());
    assert!(reloaded.save_as(&video, true).is_err());
}

#[test]
#[ignore = "requires the embedded BallToss.mp4 as TRACKER_TEST_TOSS"]
fn mac_toss() {
    use tracker_lab::{Stop, TrackingOptions};
    let path = std::path::PathBuf::from(std::env::var_os("TRACKER_TEST_TOSS").unwrap());
    let app = install(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    let win = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let host = app.state::<Host>();
    let reference =
        Document::decode(include_bytes!("../../research/ball-toss-input.json")).unwrap();
    let expected = reference.session.track(1).unwrap().marks.clone();
    let cal = reference.session.experiment().calibration.unwrap();
    let opened = tauri::async_runtime::block_on(
        host.start(move || Document::from_video(&path).map_err(message)),
    )
    .unwrap();
    let session = opened.state.session;
    invoke(
        &win,
        "lab_frame",
        json!({"session":session,"request":1,"frame":2,"size":"full"}),
    )
    .unwrap();
    let edit = |revision: u64, edit: Value| {
        invoke(
            &win,
            "lab_edit",
            json!({"session":session,"revision":revision,"edit":edit,"display":1}),
        )
        .unwrap()
        .deserialize::<Value>()
        .unwrap()
    };
    edit(
        0,
        json!({"type":"calibrate","a":{"x":0,"y":0},"b":{"x":cal.pixels_per_meter,"y":0},"length_m":1.0,
        "origin_px":cal.origin_px,"angle_rad":cal.angle_rad}),
    );
    edit(
        1,
        json!({"type":"place","track":1,"frame":2,"pixel":expected[0].pixel}),
    );
    let opt = TrackingOptions {
        track: 1,
        start: 2,
        end: 12,
        radius: 7,
        search: 68,
        minimum: 0.58,
        max_gap: 5,
    };
    let tracked = invoke(
        &win,
        "lab_track",
        json!({"session":session,"revision":2,"display":1,"options":opt}),
    )
    .unwrap()
    .deserialize::<Value>()
    .unwrap();
    assert_eq!(tracked["run"]["accepted"], 10);
    assert_eq!(tracked["run"]["stop"]["reason"], "complete");
    let marks: Vec<tracker_engine::Mark> =
        serde_json::from_value(tracked["state"]["tracks"][0]["marks"].clone()).unwrap();
    assert_eq!(marks.len(), expected.len());
    for (m, gold) in marks.iter().zip(&expected) {
        assert_eq!(m.frame, gold.frame);
        assert!((m.pixel.x - gold.pixel.x).hypot(m.pixel.y - gold.pixel.y) < 1.);
    }
    let query = |q| {
        invoke(
            &win,
            "lab_query",
            json!({"session":session,"revision":3,"tracks":[1],"query":q}),
        )
        .unwrap()
        .deserialize::<Value>()
        .unwrap()
    };
    let fit = query(json!({"type":"fit","first":2,"last":12,"axis":"Y","model":"Quadratic"}));
    assert!((fit["c2_m_s2"].as_f64().unwrap() * 2. + 10.26901634).abs() < 0.05);
    assert_eq!(
        query(json!({"type":"csv"}))
            .as_str()
            .unwrap()
            .lines()
            .count(),
        14
    );
    let before = edit(3, json!({"type":"undo"}));
    assert_eq!(before["tracks"][0]["marks"].as_array().unwrap().len(), 1);
    assert_eq!(
        edit(4, json!({"type":"redo"}))["tracks"],
        tracked["state"]["tracks"]
    );
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("toss.json");
    let output = dest.clone();
    tauri::async_runtime::block_on(host.get(session).unwrap().call(Some(5), move |w| {
        w.doc.save_as(&output, false).map_err(message)?;
        let run = w.doc.track_forward(opt, || false).map_err(message)?;
        assert_eq!(run.stop, Stop::Existing { frame: 3 });
        w.doc.session.edit(Edit::Undo).unwrap();
        let mut n = 0;
        let run = w
            .doc
            .track_forward(opt, || {
                n += 1;
                n > 2
            })
            .map_err(message)?;
        assert_eq!(run.stop, Stop::Cancelled);
        assert_eq!(w.doc.session.track(1).unwrap().marks.len(), 1);
        Ok(())
    }))
    .unwrap();
    let reopened = Document::open(&dest).unwrap();
    assert_eq!(reopened.session.track(1).unwrap().automatic.len(), 10);
    assert_eq!(reopened.session.track(1).unwrap().marks, marks);
}

#[test]
fn recovery_through_router_is_exclusive_unsaved_and_offline() {
    let tmp = tempfile::tempdir().unwrap();
    let store = recovery::Store(tmp.path().join("Recovery"));
    let original = tmp.path().join("original.json");
    let mut seed =
        Document::decode(include_bytes!("../../research/ball-toss-tracked.json")).unwrap();
    seed.save_as(&original, false).unwrap();
    let original_bytes = std::fs::read(&original).unwrap();
    let run = |erase_frame| {
        let host = Host::with_store(store.clone());
        let path = original.clone();
        let opened = tauri::async_runtime::block_on(
            host.start(move || Document::open(&path).map_err(message)),
        )
        .unwrap();
        let handle = host.get(opened.state.session).unwrap();
        let edit = |rev, frame| {
            tauri::async_runtime::block_on(handle.call(Some(rev), move |w| {
                w.doc
                    .session
                    .edit(Edit::Erase { track: 1, frame })
                    .map_err(message)
            }))
            .unwrap()
        };
        edit(0, erase_frame);
        assert!(
            store.list().unwrap().is_empty(),
            "a live window owns this draft"
        );
        edit(1, erase_frame + 1);
        // Dropping the sender without lab_close simulates a lost UI.
    };
    run(2);
    let app = register(mock_builder().manage(Host::with_store(store.clone())))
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
    let pending = || {
        for _ in 0..100 {
            let list = call("lab_recovery_list", json!({}));
            if let Some(row) = list.as_array().unwrap().first() {
                return row.clone();
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("no recoverable experiment")
    };
    let first = pending();
    assert_eq!(first["source_name"], "BallToss.mp4");
    assert_eq!(first["marks"], 9);
    let arg = json!({"id":first["id"]});
    let recovered = call("lab_recover", arg.clone());
    let state = &recovered["state"];
    assert_eq!(state["history"]["dirty"], true);
    assert!(state["filename"].is_null());
    assert_eq!(state["linked"], false);
    assert_eq!(state["tracks"][0]["marks"][0]["frame"], 4);
    assert_eq!(call("lab_recovery_list", json!({})), json!([]));
    for cmd in ["lab_discard_recovery", "lab_recover"] {
        assert_eq!(
            invoke(&win, cmd, arg.clone()).err().unwrap(),
            "recovery_in_use"
        );
        assert!(invoke(&win, cmd, json!({"id":"../original"})).is_err());
    }
    call(
        "lab_close",
        json!({"session":state["session"],"revision":state["history"]["revision"],"discard":true}),
    );
    assert_eq!(std::fs::read_dir(&store.0).unwrap().count(), 0);
    run(4);
    let second = pending();
    call("lab_discard_recovery", json!({"id":second["id"]}));
    assert_eq!(call("lab_recovery_list", json!({})), json!([]));
    assert_eq!(std::fs::read(&original).unwrap(), original_bytes);
}

#[test]
fn periodic_recovery_writes_after_idle_and_clears_on_save() {
    use std::time::{Duration, Instant};
    let tmp = tempfile::tempdir().unwrap();
    let store = recovery::Store(tmp.path().join("Recovery"));
    let host = Host::with_store(store.clone());
    let opened = tauri::async_runtime::block_on(host.start(|| {
        Document::decode(include_bytes!("../../research/ball-toss-input.json")).map_err(message)
    }))
    .unwrap();
    let handle = host.get(opened.state.session).unwrap();
    for frame in [2, 3] {
        tauri::async_runtime::block_on(handle.call(None, move |w| {
            w.doc
                .session
                .edit(Edit::Erase { track: 1, frame })
                .map_err(message)
        }))
        .unwrap();
    }
    let path = std::fs::read_dir(&store.0)
        .unwrap()
        .flatten()
        .find(|e| e.path().extension().unwrap() == "json")
        .unwrap()
        .path();
    let deadline = Instant::now() + Duration::from_secs(6);
    loop {
        if Document::open(&path)
            .unwrap()
            .session
            .track(1)
            .unwrap()
            .marks
            .len()
            == 9
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "idle session never flushed its latest revision"
        );
        std::thread::sleep(Duration::from_millis(30));
    }
    let save = tmp.path().join("manual.json");
    tauri::async_runtime::block_on(
        handle.call(None, move |w| w.doc.save_as(&save, false).map_err(message)),
    )
    .unwrap();
    assert!(!path.exists());
    assert_eq!(std::fs::read_dir(&store.0).unwrap().count(), 0);
}

#[test]
#[ignore = "requires a mixed-speed iPhone export as TRACKER_TEST_IPHONE"]
fn mac_iphone_timing() {
    use std::path::PathBuf;
    use tauri::async_runtime::block_on;
    let path = PathBuf::from(std::env::var_os("TRACKER_TEST_IPHONE").unwrap());
    let host = Host::default();
    let movie = path.clone();
    let opened =
        block_on(host.start(move || Document::from_video(&movie).map_err(message))).unwrap();
    let timing = opened.iphone_timing.unwrap();
    let lab = opened.media.timestamps;
    let pts = timing.presentation;
    assert_eq!(lab.len(), pts.len());
    assert_eq!(opened.state.clip.capture_fps, None);
    for frame in [0, (timing.first_slow + timing.last_slow) / 2, pts.len() - 2] {
        let fps = if frame == 0 || frame == pts.len() - 2 {
            30.
        } else {
            timing.estimated_capture_fps as f64
        };
        assert!((lab[frame + 1].elapsed(lab[frame]) - 1. / fps).abs() < 1e-6);
    }
    let track = host.get(opened.state.session).unwrap();
    let sample = timing.first_slow + 1;
    let before = block_on(track.frame(1, sample, PreviewSize::Full)).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("ramp.json");
    let saved = project.clone();
    block_on(track.call(None, move |w| w.doc.save_as(&saved, false).map_err(message))).unwrap();
    let reopened = block_on(host.start(move || {
        let mut d = Document::open(&project).map_err(message)?;
        d.relink(&path).map_err(message)?;
        Ok(d)
    }))
    .unwrap();
    assert_eq!(reopened.media.timestamps, lab);
    assert_eq!(reopened.iphone_timing.unwrap().presentation, pts);
    assert!(!reopened.state.history.dirty);
    let after = block_on(host.get(reopened.state.session).unwrap().frame(
        1,
        sample,
        PreviewSize::Full,
    ))
    .unwrap();
    assert_eq!(&before[20..], &after[20..]);
}

#[test]
#[ignore = "requires a real Mac video decoder for embedded tutorial MP4"]
fn mac_tutorial_end_to_end() {
    use tracker_lab::TrackingOptions;
    let tmp = tempfile::tempdir().unwrap();
    let recovery = tmp.path().join("Recovery");
    let app = install_for_check(mock_builder(), recovery.clone())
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

    let opened = call("lab_open", json!({"kind":"tutorial"}));
    assert_eq!(opened["media"]["width"], 960);
    assert_eq!(opened["media"]["height"], 540);
    assert_eq!(opened["media"]["timestamps"].as_array().unwrap().len(), 60);
    assert_eq!(opened["state"]["linked"], true);
    assert_eq!(opened["state"]["history"]["dirty"], false);
    assert_eq!(opened["state"]["tracks"][0]["name"], "Orange Ball");
    let session = opened["state"]["session"].as_u64().unwrap();
    let mut rev = opened["state"]["history"]["revision"].as_u64().unwrap();

    // Decode full frame 5
    let raw = invoke(
        &win,
        "lab_frame",
        json!({"session":session,"request":1,"frame":5,"size":"full"}),
    )
    .unwrap();
    let InvokeResponseBody::Raw(bytes) = raw else {
        panic!("expected binary frame");
    };
    assert_eq!(bytes.len(), 20 + 960 * 540 * 4);

    // Calibrate on 1.00 m meter stick and set masses + seed marks for all 3 objects
    let edit = |rev: &mut u64, e: Value, display: Option<u32>| {
        let next = call(
            "lab_edit",
            json!({"session":session,"revision":*rev,"edit":e,"display":display}),
        );
        *rev = next["history"]["revision"].as_u64().unwrap();
        next
    };

    let cal_state = edit(
        &mut rev,
        json!({"type":"calibrate","a":{"x":120.0,"y":478.0},"b":{"x":320.0,"y":478.0},
               "length_m":1.0,"origin_px":{"x":110.0,"y":420.0},"angle_rad":0.0}),
        Some(1),
    );
    assert_eq!(cal_state["ruler"]["length_m"], 1.0);
    assert!(
        (cal_state["calibration"]["pixels_per_meter"]
            .as_f64()
            .unwrap()
            - 200.0)
            .abs()
            < 1e-9
    );

    // This clip is drawn flat, so an exact correction leaves it alone.
    let line = json!({"frame":5,"a":{"x":30.0,"y":437.0},"b":{"x":930.0,"y":433.0}});
    let trace = |rev: u64, display: u32| {
        invoke(
            &win,
            "lab_straighten",
            json!({"session":session,"revision":rev,"display":display,"line":line}),
        )
    };
    assert!(trace(rev, 9).is_err());
    assert!(trace(rev + 1, 1).is_err());
    let traced = trace(rev, 1).unwrap().deserialize::<Value>().unwrap();
    rev = traced["history"]["revision"].as_u64().unwrap();
    assert!(
        traced["view_guides"]["edges"][0]["points"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| (p["y"].as_f64().unwrap() - 435.35).abs() < 0.5)
    );
    assert!(
        traced["view_report"]["edges_px"][0]["after"]
            .as_f64()
            .unwrap()
            < 0.3
    );
    let mut state = traced;
    for x in [60.0, 640.0] {
        state = edit(
            &mut rev,
            json!({"type":"add_length","frame":5,"a":{"x":x,"y":420.0},"b":{"x":x+200.0,"y":420.0}}),
            Some(1),
        );
    }
    let view = &state["calibration"]["view"];
    for key in ["k1", "k2", "tilt_x", "tilt_y"] {
        assert!(view[key].as_f64().unwrap().abs() < 0.005, "{view}");
    }
    state = edit(&mut rev, json!({"type":"clear_view"}), None);
    assert!(state["calibration"].get("view").is_none() && state.get("view_guides").is_none());
    for key in ["pixels_per_meter", "angle_rad"] {
        let value = |s: &Value| s["calibration"][key].as_f64().unwrap();
        assert!((value(&state) - value(&cal_state)).abs() < 1e-9);
    }

    edit(
        &mut rev,
        json!({"type":"set_track","id":1,"name":"Orange Ball","mass_kg":0.25}),
        None,
    );
    edit(
        &mut rev,
        json!({"type":"place","track":1,"frame":5,"pixel":{"x":110.0,"y":396.0}}),
        Some(1),
    );
    // The guide teaches widening the search at the bounce. Keep that
    // distinction and verify an undo restores just the manual seed.
    let short = call(
        "lab_track",
        json!({"session":session,"revision":rev,"display":1,
               "options":TrackingOptions{track:1,start:5,end:59,radius:7,search:48,minimum:0.6,max_gap:5}}),
    );
    assert_eq!(short["run"]["stop"]["reason"], "lost");
    assert_eq!(short["run"]["stop"]["frame"], 39);
    rev = short["state"]["history"]["revision"].as_u64().unwrap();
    let undone = edit(&mut rev, json!({"type":"undo"}), None);
    assert_eq!(undone["tracks"][0]["marks"].as_array().unwrap().len(), 1);
    let t1 = call(
        "lab_track",
        json!({"session":session,"revision":rev,"display":1,
               "options":TrackingOptions{track:1,start:5,end:59,radius:7,search:68,minimum:0.6,max_gap:5}}),
    );
    assert_eq!(t1["run"]["accepted"], 54);
    assert_eq!(t1["run"]["stop"]["reason"], "complete");
    rev = t1["state"]["history"]["revision"].as_u64().unwrap();

    // Add and auto-track Blue Ball (vertical toss)
    edit(
        &mut rev,
        json!({"type":"add_track","id":2,"name":"Blue Ball","mass_kg":0.35}),
        None,
    );
    edit(
        &mut rev,
        json!({"type":"place","track":2,"frame":5,"pixel":{"x":745.0,"y":396.0}}),
        Some(1),
    );
    let t2 = call(
        "lab_track",
        json!({"session":session,"revision":rev,"display":1,
               "options":TrackingOptions{track:2,start:5,end:59,radius:7,search:68,minimum:0.6,max_gap:5}}),
    );
    assert_eq!(t2["run"]["accepted"], 54);
    rev = t2["state"]["history"]["revision"].as_u64().unwrap();

    // Replay both runs from their original seeds in one pass through the video.
    edit(&mut rev, json!({"type":"undo"}), None);
    edit(&mut rev, json!({"type":"clear","track":1}), None);
    let seeds = edit(
        &mut rev,
        json!({"type":"place","track":1,"frame":5,
                                     "pixel":{"x":110.0,"y":396.0}}),
        Some(1),
    );
    let orange = TrackingOptions {
        track: 1,
        start: 5,
        end: 59,
        radius: 7,
        search: 68,
        minimum: 0.6,
        max_gap: 5,
    };
    let blue = TrackingOptions { track: 2, ..orange };
    let args = |revision, display, options: [TrackingOptions; 2]| json!({"session":session,"revision":revision,"display":display,"options":options});
    for invalid in [
        args(rev, 1, [orange, orange]),
        args(rev, 1, [orange, TrackingOptions { start: 6, ..blue }]),
        args(rev, 2, [orange, blue]),
        args(rev - 1, 1, [orange, blue]),
    ] {
        assert!(invoke(&win, "lab_track_many", invalid).is_err());
    }
    let host = app.state::<Host>();
    tauri::async_runtime::block_on(host.get(session as u32).unwrap().call(Some(rev), move |w| {
        let mut checks = 0;
        let runs = w
            .doc
            .track_many(&[orange, blue], || {
                checks += 1;
                checks > 3
            })
            .map_err(message)?;
        assert_eq!(runs.len(), 2);
        assert!(
            runs.iter()
                .all(|r| r.run.stop == tracker_lab::Stop::Cancelled && r.run.accepted == 0)
        );
        assert_eq!(w.doc.session.history().revision, rev);
        Ok(())
    }))
    .unwrap();

    // When both searches follow the same ball, neither gets a new point.
    edit(
        &mut rev,
        json!({"type":"place","track":2,"frame":5,
                          "pixel":{"x":110.0,"y":396.0}}),
        Some(1),
    );
    let conflict = call("lab_track_many", args(rev, 1, [orange, blue]));
    assert_eq!(conflict["state"]["history"]["revision"], rev);
    for i in 0..2 {
        assert_eq!(conflict["runs"][i]["accepted"], 0);
        assert_eq!(
            conflict["runs"][i]["stop"],
            json!({"reason":"conflict","frame":6})
        );
    }
    edit(&mut rev, json!({"type":"undo"}), None);

    // Losing Orange at the bounce leaves Blue free to finish.
    let partial = call(
        "lab_track_many",
        args(
            rev,
            1,
            [
                TrackingOptions {
                    search: 48,
                    ..orange
                },
                blue,
            ],
        ),
    );
    assert_eq!(partial["runs"][0]["stop"], short["run"]["stop"]);
    assert_eq!(partial["runs"][1]["accepted"], 54);
    assert_eq!(partial["runs"][1]["stop"]["reason"], "complete");
    rev = partial["state"]["history"]["revision"].as_u64().unwrap();
    let undone = edit(&mut rev, json!({"type":"undo"}), None);
    assert_eq!(undone["tracks"], seeds["tracks"]);

    let both = call("lab_track_many", args(rev, 1, [orange, blue]));
    assert_eq!(both["runs"][0]["track"], 1);
    assert_eq!(both["runs"][1]["track"], 2);
    assert_eq!(both["state"]["tracks"], t2["state"]["tracks"]);
    assert_eq!(both["state"]["history"]["revision"], rev + 1);
    rev += 1;
    assert_eq!(
        edit(&mut rev, json!({"type":"undo"}), None)["tracks"],
        seeds["tracks"]
    );
    assert_eq!(
        edit(&mut rev, json!({"type":"redo"}), None)["tracks"],
        t2["state"]["tracks"]
    );

    // Seek to frame 0 and add + auto-track Green Spring-Mass (SHM)
    invoke(
        &win,
        "lab_frame",
        json!({"session":session,"request":2,"frame":0,"size":"full"}),
    )
    .unwrap();
    edit(
        &mut rev,
        json!({"type":"add_track","id":3,"name":"Spring Mass","mass_kg":0.15}),
        None,
    );
    edit(
        &mut rev,
        json!({"type":"place","track":3,"frame":0,"pixel":{"x":870.0,"y":240.0}}),
        Some(2),
    );
    let t3 = call(
        "lab_track",
        json!({"session":session,"revision":rev,"display":2,
               "options":TrackingOptions{track:3,start:0,end:59,radius:7,search:48,minimum:0.6,max_gap:5}}),
    );
    assert_eq!(t3["run"]["accepted"], 59);
    rev = t3["state"]["history"]["revision"].as_u64().unwrap();

    // Verify all physics fits: Y Quadratic, Vy Linear, System CoM Quadratic, Spring Sinusoidal
    let y_fit = call(
        "lab_query",
        json!({"session":session,"revision":rev,"tracks":[1],
               "query":{"type":"curve_fit","target":"Y","model":"Quadratic","first":5,"last":38}}),
    );
    assert!((y_fit["second_derivative"].as_f64().unwrap() + 9.81).abs() < 0.05);

    let vy_fit = call(
        "lab_query",
        json!({"session":session,"revision":rev,"tracks":[1],
               "query":{"type":"curve_fit","target":"Vy","model":"Linear","first":6,"last":37}}),
    );
    assert!((vy_fit["c1"].as_f64().unwrap() + 9.81).abs() < 0.08);

    let sys_fit = call(
        "lab_query",
        json!({"session":session,"revision":rev,"tracks":[1,2],
               "query":{"type":"curve_fit","target":"Y","model":"Quadratic","first":5,"last":38}}),
    );
    assert!((sys_fit["second_derivative"].as_f64().unwrap() + 9.81).abs() < 0.05);

    let shm_fit = call(
        "lab_query",
        json!({"session":session,"revision":rev,"tracks":[3],
               "query":{"type":"curve_fit","target":"Y","model":"Sinusoidal","first":0,"last":59}}),
    );
    assert!((shm_fit["frequency_hz"].as_f64().unwrap() - 1.25).abs() < 0.01);
    assert!((shm_fit["amplitude"].as_f64().unwrap() - 0.45).abs() < 0.01);

    // Verify bounce impulse on Orange Ball across frames 36..41
    let bounce = call(
        "lab_query",
        json!({"session":session,"revision":rev,"tracks":[1],
               "query":{"type":"interval","first":36,"last":41}}),
    );
    // The interval measures net impulse. The bench also has to overcome
    // the downward gravitational impulse over the five frame intervals.
    let net = bounce["impulse_kg_m_s"]["y"].as_f64().unwrap();
    let bench = net + 0.25 * 9.81 * 5. / 30.;
    let delta_k = bounce["kinetic_change_j"].as_f64().unwrap();
    println!(
        "Tutorial: ay = {}, f = {}, Jy = {net}, bench = {bench}, ΔK = {delta_k}",
        y_fit["second_derivative"], shm_fit["frequency_hz"]
    );
    assert!((net - 1.87).abs() < 0.04);
    assert!((bench - 2.28).abs() < 0.04);
    assert!((delta_k + 2.06).abs() < 0.08);

    // Save without a file picker and close the session owning the temporary MP4.
    let host = app.state::<Host>();
    let project = tmp.path().join("lab.json");
    let save = project.clone();
    tauri::async_runtime::block_on(host.get(session as u32).unwrap().call(Some(rev), move |w| {
        w.doc.save_as(&save, false).map_err(message)
    }))
    .unwrap();
    call(
        "lab_close",
        json!({"session":session,"revision":rev,"discard":false}),
    );
    assert!(!tmp.path().join("ball-toss-tutorial.mp4").exists());
    let data = std::fs::read(&project).unwrap();
    let reopened = tauri::async_runtime::block_on(
        host.start(move || Document::open(&project).map_err(message)),
    )
    .unwrap();
    assert!(!reopened.state.history.dirty);
    assert_eq!(reopened.state.filename.as_deref(), Some("lab.json"));

    let id = uuid::Uuid::new_v4().to_string();
    std::fs::write(recovery.join(format!("{id}.json")), &data).unwrap();
    let recovered = call("lab_recover", json!({"id":id}));
    assert_eq!(recovered["state"]["history"]["dirty"], true);
    assert!(recovered["state"]["filename"].is_null());
    for state in [json!(reopened.state), recovered["state"].clone()] {
        assert_eq!(state["linked"], true);
        assert_eq!(state["tracks"], t3["state"]["tracks"]);
        assert_eq!(state["ruler"], cal_state["ruler"]);
        let raw = invoke(
            &win,
            "lab_frame",
            json!({"session":state["session"],"request":1,"frame":5,"size":"full"}),
        )
        .unwrap();
        let InvokeResponseBody::Raw(pixels) = raw else {
            panic!("expected binary frame")
        };
        assert_eq!(&pixels[20..], &bytes[20..]);
        call(
            "lab_close",
            json!({"session":state["session"],
            "revision":state["history"]["revision"],"discard":true}),
        );
    }
    assert_eq!(call("lab_recovery_list", json!({})), json!([]));

    // A matching name alone cannot substitute the tutorial for different media.
    let mut wrong_hash: Value = serde_json::from_slice(&data).unwrap();
    let mut wrong_media = wrong_hash.clone();
    wrong_hash["source"]["blake3"] = json!("0".repeat(64));
    wrong_media["experiment"]["media"]["width"] = json!(961);
    for altered in [wrong_hash, wrong_media] {
        let mut doc = Document::decode(&serde_json::to_vec(&altered).unwrap()).unwrap();
        assert!(doc.link_embedded(TUTORIAL_VIDEO).is_err());
        assert!(!doc.linked());
    }
}

#[test]
#[ignore = "requires the camera fixture from scripts/check-mac.py"]
fn mac_stabilize_and_reacquire() {
    use tauri::async_runtime::block_on;
    let path = std::path::PathBuf::from(std::env::var_os("TRACKER_TEST_SHAKE").unwrap());
    let app = install(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    let win = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let host = app.state::<Host>();
    let opened =
        block_on(host.start(move || Document::from_video(&path).map_err(message))).unwrap();
    let session = opened.state.session;
    let request = |cmd, args| {
        invoke(&win, cmd, args)
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
    };
    invoke(
        &win,
        "lab_frame",
        json!({"session":session,"frame":0,"request":1,"size":"full"}),
    )
    .unwrap();
    let edit = |rev, edit: Value| {
        request(
            "lab_edit",
            json!({"session":session,"revision":rev,"display":1,"edit":edit}),
        )
    };
    edit(
        0,
        json!({"type":"place","track":1,"frame":0,"pixel":{"x":90,"y":120}}),
    );
    let args = |display, reference| json!({"session":session,"revision":1,"display":display,"options":{"reference":reference}});
    assert!(invoke(&win, "lab_stabilize", args(2, 0)).is_err());
    assert!(invoke(&win, "lab_stabilize", args(1, 1)).is_err());
    block_on(host.get(session).unwrap().call(Some(1), |w| {
        let mut checks = 0;
        assert!(
            w.doc
                .stabilize(Default::default(), || {
                    checks += 1;
                    checks > 5
                })
                .map_err(message)?
                .is_none()
        );
        assert!(w.doc.session.experiment().camera_motion.is_none());
        Ok(())
    }))
    .unwrap();
    let stabilized = request("lab_stabilize", args(1, 0));
    let poses = &stabilized["camera_motion"]["poses"];
    assert_eq!(poses.as_array().unwrap().len(), 36);
    assert_eq!(stabilized["history"]["revision"], 2);
    assert!(stabilized["camera_steady"].as_f64().unwrap() > 0.5);
    assert!(stabilized["camera_motion"].get("region").is_none());
    for i in 0..36 {
        let dx = [0., 4., 8., 4., -6., -9., -2.][i % 7];
        let dy = [0., -5., -7., 2., 6., 5.][i % 6];
        assert!((poses[i]["dx"].as_f64().unwrap() - dx).abs() < 0.2);
        assert!((poses[i]["dy"].as_f64().unwrap() - dy).abs() < 0.2);
    }
    let track = |revision| {
        request(
            "lab_track",
            json!({"session":session,"revision":revision,
        "display":1,"options":{"track":1,"start":0,"end":35,"radius":7,"search":6,"minimum":0.7}}),
        )
    };
    let r = track(2);
    assert_eq!(r["run"]["stop"]["reason"], "complete");
    assert_eq!(r["run"]["accepted"], 31);
    assert_eq!(
        r["run"]["reacquired"],
        json!([{"lost_at":12,"resumed_at":16}])
    );
    let state = &r["state"];
    let t = &state["tracks"][0];
    assert_eq!(t["marks"].as_array().unwrap().len(), 32);
    assert_eq!(t["automatic"].as_object().unwrap().len(), 31);
    let m = request(
        "lab_query",
        json!({"session":session,"revision":3,"tracks":[1],
        "query":{"type":"measurements","position_sigma_px":0.5}}),
    );
    for (i, row) in m["tracks"][0]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        if (12..16).contains(&i) {
            assert!(row["position"].is_null());
            assert!(row["velocity"].is_null());
        } else {
            assert!((row["position"]["x"].as_f64().unwrap() - 90. - 3. * i as f64).abs() < 0.2);
        }
    }
    block_on(host.get(session).unwrap().call(Some(3), |w| {
        let d = Document::decode(&w.doc.encode().map_err(message)?).map_err(message)?;
        assert_eq!(
            d.session.experiment().camera_motion,
            w.doc.session.experiment().camera_motion
        );
        assert_eq!(
            d.session
                .measurements(&[1], Default::default())
                .unwrap()
                .csv(),
            w.doc
                .session
                .measurements(&[1], Default::default())
                .unwrap()
                .csv()
        );
        Ok(())
    }))
    .unwrap();
    assert_eq!(
        edit(3, json!({"type":"undo"}))["tracks"][0]["marks"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(
        edit(4, json!({"type":"undo"}))
            .get("camera_motion")
            .is_none()
    );
    assert_eq!(
        edit(5, json!({"type":"redo"}))["camera_motion"],
        stabilized["camera_motion"]
    );
    assert_eq!(edit(6, json!({"type":"redo"}))["tracks"], state["tracks"]);
    let cleared = edit(7, json!({"type":"clear_camera_motion"}));
    assert_eq!(cleared["tracks"], state["tracks"]);
    assert!(cleared.get("camera_motion").is_none());
}
