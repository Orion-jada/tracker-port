use std::{fs, io::Write, path::Path};
use tracker_lab::Document;
use zip::{ZipWriter, write::SimpleFileOptions};

// Handwritten OSP layout for two carts. Coordinates are centimeters and grams.
fn project() -> String {
    let mut xml = String::from(
        r#"<object class="org.opensourcephysics.cabrillo.tracker.TrackerPanel">
<property name="width">320.0</property><property name="height">240</property>
<property name="length_unit">cm</property><property name="mass_unit">g</property>
<property name="videoclip"><object class="org.opensourcephysics.media.core.VideoClip">
<property name="video_framecount">12</property><property name="startframe">2</property>
<property name="stepsize">3</property><property name="stepcount">4</property>
<property name="starttime">-500.0</property></object></property>
<property name="clipcontrol"><object class="org.opensourcephysics.media.core.StepperClipControl">
<property name="rate">0.1</property><property name="delta_t">40</property></object></property>
<property name="coords"><object class="org.opensourcephysics.media.core.ImageCoordSystem">
<property name="fixedorigin">true</property><property name="fixedscale">true</property>
<property name="fixedangle">true</property>
<property name="framedata"><property name="[0]"><object class="org.opensourcephysics.media.core.ImageCoordSystem$FrameData">
<property name="xorigin">50</property><property name="yorigin">100</property>
<property name="angle">90</property>
<property name="xscale">1</property><property name="yscale">1</property>
</object></property></property></object></property>
<property name="tracks">"#,
    );
    for (name, mass, y) in [("Red &amp; white", 500, 50), ("Blue", 250, 200)] {
        xml.push_str(&format!(r#"<property name="item"><object class="org.opensourcephysics.cabrillo.tracker.PointMass">
<property name="name">{name}</property><property name="mass">{mass}</property>
<property name="framedata"><property name="[5]"><object class="org.opensourcephysics.cabrillo.tracker.PointMass$FrameData">
<property name="x">50</property><property name="y">{y}</property>
</object></property></property></object></property>"#));
    }
    xml.push_str("</property></object>");
    xml
}

fn archive(path: &Path, members: &[(&str, &str)]) {
    let mut writer = ZipWriter::new(fs::File::create(path).unwrap());
    for &(name, content) in members {
        writer
            .start_file(name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(content.as_bytes()).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn read_only_import_preserves_sparse_frames_and_physical_units() {
    let dir = tempfile::tempdir().unwrap();
    let xml = project();
    let trk = dir.path().join("carts.TRK");
    let trz = dir.path().join("carts.trz");
    fs::write(&trk, &xml).unwrap();
    archive(
        &trz,
        &[("project.trk", &xml), ("html/ignored.html", "irrelevant")],
    );
    for path in [&trk, &trz] {
        let before = fs::read(path).unwrap();
        let offline = Document::tracker_data(&before, path == &trz).unwrap();
        assert_eq!(offline.session.track(2).unwrap().mass_kg, Some(0.25));
        assert!(!offline.linked());
        let mut doc = Document::open(path).unwrap();
        assert!(!doc.linked() && doc.path().is_none() && doc.session.history().dirty);
        assert_eq!(doc.session.track(1).unwrap().name, "Red & white");
        assert_eq!(doc.session.track(2).unwrap().mass_kg, Some(0.25));
        let a = doc.session.analyze(1).unwrap();
        assert_eq!(
            a.samples.iter().map(|s| s.frame).collect::<Vec<_>>(),
            [2, 5, 8, 11]
        );
        assert!(a.samples[0].position_m.is_none());
        assert_eq!(a.samples[1].t_s, -0.38);
        assert_eq!(a.samples[1].position_m.unwrap().x, 0.5);
        let b = doc.session.mechanics(&[1, 2]).unwrap();
        assert_eq!(b.total_mass_kg, Some(0.75));
        assert_eq!(b.samples[1].kinematics.position_m.unwrap().x, 0.);
        assert!(doc.save().is_err());
        assert!(doc.save_as(path, true).is_err());
        assert!(doc.export_csv(&[1], path, true).is_err());
        assert_eq!(before, fs::read(path).unwrap());
        let json = dir.path().join(format!(
            "{}.json",
            path.file_stem().unwrap().to_string_lossy()
        ));
        doc.save_as(&json, true).unwrap();
        assert_eq!(
            Document::open(&json)
                .unwrap()
                .session
                .analyze(1)
                .unwrap()
                .csv(),
            a.csv()
        );
    }
}

#[test]
fn reject_ambiguous_or_unsupported_tracker_data() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("invalid.trk");
    let xml = project();
    for invalid in [
        xml.replace("true", "false"),
        xml.replace("yscale\">1", "yscale\">2"),
        xml.replace("PointMass\"", "DynamicParticle\""),
        xml.replace("stepcount\">4", "stepcount\">9999999"),
        xml.replace("delta_t\">40", "delta_t\">0"),
        xml.replace("g</property>", "bogus</property>"),
        xml.replace("[5]", "[12]"),
        xml.replace("width", "height"),
        format!("<!DOCTYPE object [<!ENTITY a 'hi'>]>{xml}"),
    ] {
        fs::write(&path, invalid).unwrap();
        assert!(Document::open(&path).is_err());
    }
}

#[test]
fn archives_only_read_a_single_local_tab() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.trz");
    let xml = project();
    for name in ["second.trk", "../outside", "absolute\\file", "/tmp/a"] {
        archive(&path, &[("first.trk", &xml), (name, &xml)]);
        assert!(Document::open(&path).is_err(), "{name}");
    }
    for name in [
        "../outside.mp4",
        "https://invalid.example/video.mp4",
        "/tmp/movie.mov",
    ] {
        let other=xml.replace("<property name=\"video_framecount\">",&format!(r#"<property name="video"><object><property name="path">{name}</property></object></property><property name="video_framecount">"#));
        archive(&path, &[("first.trk", &other)]);
        assert!(Document::open(&path).is_err());
        let standalone = dir.path().join("same.trk");
        fs::write(&standalone, other).unwrap();
        assert!(!Document::open(&standalone).unwrap().linked());
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires the upstream BallToss.trz specified by TRACKER_TEST_ARCHIVE"]
fn upstream_archive() {
    use tracker_lab::PreviewSize;
    let dir = tempfile::tempdir().unwrap();
    let archive = dir.path().join("Original.trz");
    fs::copy(std::env::var_os("TRACKER_TEST_ARCHIVE").unwrap(), &archive).unwrap();
    let mut doc = Document::open(&archive).unwrap();
    assert!(doc.linked());
    assert_eq!(doc.source().unwrap().name, "Original.trz");
    let reference =
        Document::decode(include_bytes!("../../../research/ball-toss-input.json")).unwrap();
    assert_eq!(
        doc.session.track(1).unwrap().marks,
        reference.session.track(1).unwrap().marks
    );
    assert_eq!(doc.session.track(1).unwrap().mass_kg, Some(0.2));
    let expected = reference.session.analyze(1).unwrap().csv();
    let actual = doc.session.analyze(1).unwrap().csv();
    for (r, e) in actual.lines().skip(1).zip(expected.lines().skip(1)) {
        for (v, gold) in r.split(',').zip(e.split(',')) {
            if gold.is_empty() {
                assert!(v.is_empty())
            } else {
                assert!((v.parse::<f64>().unwrap() - gold.parse::<f64>().unwrap()).abs() < 1e-8);
            }
        }
    }
    let pixels = doc.preview(2, PreviewSize::Full).unwrap().rgba;
    let dest = dir.path().join("converted.json");
    doc.save_as(&dest, false).unwrap();
    drop(doc);
    let mut reopened = Document::open(&dest).unwrap();
    assert!(!reopened.linked());
    reopened.link_sibling().unwrap();
    assert_eq!(reopened.preview(2, PreviewSize::Full).unwrap().rgba, pixels);
    let mut changed = fs::read(&archive).unwrap();
    changed[0] ^= 1;
    fs::write(&archive, changed).unwrap();
    assert!(reopened.link_sibling().is_err());
    assert_eq!(reopened.session.analyze(1).unwrap().csv(), actual);
}
