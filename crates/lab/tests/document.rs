use std::fs;
use tracker_engine::Edit;
use tracker_lab::{Document, Error};
const INPUT: &[u8] = include_bytes!("../../../research/ball-toss-input.json");

#[test]
fn migrate_save_reopen_protect_external_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("toss.json");
    let mut doc = Document::decode(INPUT).unwrap();
    let before = doc.session.analyze(1).unwrap().csv();
    assert!(doc.save().is_err());
    doc.save_as(&path, false).unwrap();
    assert!(!doc.session.history().dirty);
    assert!(doc.save_as(&path, false).is_err());
    let mut reopened = Document::open(&path).unwrap();
    assert_eq!(reopened.session.analyze(1).unwrap().csv(), before);
    assert!(!reopened.linked());
    reopened
        .session
        .edit(Edit::AddTrack {
            id: 4,
            name: "Object 2".into(),
            mass_kg: Some(1.),
        })
        .unwrap();
    reopened.save().unwrap();
    assert!(!reopened.session.history().dirty);
    assert_eq!(
        Document::open(&path)
            .unwrap()
            .session
            .track(4)
            .unwrap()
            .mass_kg,
        Some(1.)
    );
    assert!(matches!(
        reopened.export_csv(&[1], &path, true),
        Err(Error::Collision)
    ));
    assert!(matches!(
        reopened.export_measurements(&[1], Default::default(), &path, true),
        Err(Error::Collision)
    ));
    let results = dir.path().join("measurements.csv");
    reopened
        .export_measurements(&[1], Default::default(), &results, false)
        .unwrap();
    assert_eq!(
        fs::read_to_string(results).unwrap(),
        reopened
            .session
            .measurements(&[1], Default::default())
            .unwrap()
            .csv()
    );
    reopened.session.edit(Edit::Undo).unwrap();
    fs::write(&path, b"external edit").unwrap();
    assert!(matches!(reopened.save(), Err(Error::Modified)));
    assert_eq!(fs::read(&path).unwrap(), b"external edit");
    assert!(reopened.session.history().dirty);
}

#[test]
fn refuse_untrusted_paths_and_duplicate_points() {
    let d = Document::decode(INPUT).unwrap();
    let mut value: serde_json::Value = serde_json::from_slice(&d.encode().unwrap()).unwrap();
    for name in [
        "/tmp/clip",
        "../footage.mov",
        "..",
        "a/b",
        "\\temp",
        "https://example.com/x",
    ] {
        value["source"] = serde_json::json!({"name":name,"bytes":9,"blake3":"0".repeat(64)});
        assert!(Document::decode(&serde_json::to_vec(&value).unwrap()).is_err());
    }
    value["source"] = serde_json::Value::Null;
    let marks = value["experiment"]["tracks"][0]["marks"]
        .as_array_mut()
        .unwrap();
    marks.push(marks[0].clone());
    assert!(Document::decode(&serde_json::to_vec(&value).unwrap()).is_err());
}

#[test]
fn ruler_roundtrip_and_history_keep_scale_in_sync() {
    use tracker_engine::Point;
    let mut doc = Document::decode(INPUT).unwrap();
    assert!(doc.session.experiment().ruler.is_none());
    let a = Point { x: 9.5, y: 10.25 };
    let b = Point { x: 39.5, y: 50.25 };
    doc.session
        .edit(Edit::Calibrate {
            a,
            b,
            length_m: 0.5,
            origin_px: a,
            angle_rad: 0.,
        })
        .unwrap();
    let bytes = doc.encode().unwrap();
    let mut doc = Document::decode(&bytes).unwrap();
    let s = &mut doc.session;
    let ruler = s.experiment().ruler.unwrap();
    assert_eq!((ruler.a, ruler.b, ruler.length_m), (a, b, 0.5));
    let mut cal = s.experiment().calibration.unwrap();
    assert_eq!(cal.pixels_per_meter, 100.);
    cal.origin_px = b;
    s.edit(Edit::SetCalibration {
        calibration: Some(cal),
    })
    .unwrap();
    assert_eq!(s.experiment().ruler, Some(ruler));
    cal.pixels_per_meter = 101.;
    s.edit(Edit::SetCalibration {
        calibration: Some(cal),
    })
    .unwrap();
    assert!(s.experiment().ruler.is_none());
    s.edit(Edit::Undo).unwrap();
    assert_eq!(s.experiment().ruler, Some(ruler));
    s.edit(Edit::Redo).unwrap();
    assert!(s.experiment().ruler.is_none());
    let mut corrupt: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    corrupt["experiment"]["ruler"]["length_m"] = 2.0.into();
    assert!(Document::decode(&serde_json::to_vec(&corrupt).unwrap()).is_err());
}

#[test]
fn automatic_fit_uses_the_shared_query_format() {
    let doc = Document::decode(include_bytes!("../../../research/ball-toss-input.json")).unwrap();
    let query = serde_json::json!({"type": "auto_fit", "target": "Vy", "first": 2, "last": 12});
    let query: tracker_lab::Query = serde_json::from_value(query).unwrap();
    let fit = serde_json::to_value(query.run(&doc.session, &[1]).unwrap()).unwrap();
    let [segment] = fit["segments"].as_array().unwrap().as_slice() else {
        panic!("{fit}")
    };
    assert_eq!(segment["motion"], "constant_acceleration");
    assert_eq!(segment["fit"]["model"], "Linear");
    assert!((segment["fit"]["c1"].as_f64().unwrap() + 10.269).abs() < 0.001);
    assert!(segment["jump"].is_null());
}
