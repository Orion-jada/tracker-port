use std::fs;
use tracker_lab::{Document, GraphImage, ImageFormat::*};

#[test]
fn graph_write_is_atomic_and_preserves_the_project() {
    let dir = tempfile::tempdir().unwrap();
    let mut doc =
        Document::decode(include_bytes!("../../../research/ball-toss-input.json")).unwrap();
    let project = dir.path().join("saved.json");
    doc.save_as(&project, false).unwrap();
    let original = fs::read(&project).unwrap();
    let svg=br#"<svg xmlns="http://www.w3.org/2000/svg"><g style="font-variant-numeric: tabular-nums"><text x="1">y &amp; x</text></g></svg>"#;
    let image = GraphImage::new(Svg, svg.to_vec()).unwrap();
    let out = dir.path().join("data.svg");
    fs::write(&out, "original").unwrap();
    assert!(doc.export_image(&image, &out, false).is_err());
    assert_eq!(fs::read(&out).unwrap(), b"original");
    assert!(doc.export_image(&image, &project, true).is_err());
    assert_eq!(fs::read(&project).unwrap(), original);
    assert!(
        doc.export_image(&image, &dir.path().join("wrong.png"), true)
            .is_err()
    );
    doc.export_image(&image, &out, true).unwrap();
    assert_eq!(fs::read(&out).unwrap(), svg);
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
    encoder.set_color(png::ColorType::Rgb);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&[10, 20, 30, 40, 50, 60])
        .unwrap();
    assert!(GraphImage::new(Png, bytes[..bytes.len() / 2].to_vec()).is_err());
    let image = GraphImage::new(Png, bytes.clone()).unwrap();
    let path = dir.path().join("lab.PNG");
    doc.export_image(&image, &path, false).unwrap();
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert!(!doc.session.history().dirty);
}

#[test]
fn graph_input_cannot_supply_a_path_or_active_svg() {
    assert_eq!(Png.suggested_name("../../hidden.html"), "Graph.png");
    assert_eq!(Svg.suggested_name("Cart A.svg"), "Cart A.svg");
    assert!(GraphImage::new(Png, b"not PNG".to_vec()).is_err());
    for content in [
        "<script/>",
        "<image href='file:///tmp/x'/>",
        "<rect onload='x'/>",
        "<text fill='url(abc)'/>",
        "<text fill='url(#a)'/>",
        "<g clip-path='url(https://example.com/a.svg#a)'/>",
        "<g clip-path='url(#a) url(//example.com)'/>",
        "<defs><style>*{}</style></defs>",
    ] {
        let svg = format!("<svg xmlns='http://www.w3.org/2000/svg'>{content}</svg>");
        assert!(GraphImage::new(Svg, svg.into_bytes()).is_err());
    }
}

/// Written by the app's own exporter in graphExport.test.ts, so the two cannot drift apart.
#[test]
fn accepts_the_graphs_the_app_exports() {
    let svg = include_bytes!("graph-export.svg");
    GraphImage::new(Svg, svg.to_vec()).unwrap();
}
