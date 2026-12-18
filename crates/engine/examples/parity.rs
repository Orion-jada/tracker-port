//! Small WebAssembly smoke test. Has no browser, Tauri or file-system imports.
//! Exercise parsing, analysis, fits and CSV export in the actual Wasm runtime.
use tracker_engine::{Axis, Model, Project};

#[unsafe(no_mangle)]
pub extern "C" fn check_ball_toss() -> f64 {
    let project: Project =
        serde_json::from_str(include_str!("../../../research/ball-toss-input.json")).unwrap();
    let result = project.analyze().unwrap();
    let csv = result.csv();
    let mut actual = csv.lines();
    let mut expected = include_str!("../../../research/ball-toss-reference.csv").lines();
    assert_eq!(actual.next(), expected.next());
    assert_eq!(actual.clone().count(), 13);
    assert_eq!(expected.clone().count(), 13);
    for (a, b) in actual.zip(expected) {
        assert_eq!(a.split(',').count(), 8);
        for (x, y) in a.split(',').zip(b.split(',')) {
            if y.is_empty() {
                assert!(x.is_empty());
            } else {
                assert!((x.parse::<f64>().unwrap() - y.parse::<f64>().unwrap()).abs() < 1e-8);
            }
        }
    }
    2. * result
        .fit(Axis::Y, Model::Quadratic, 0..=12)
        .unwrap()
        .c2_m_s2
}

#[test]
fn matches_tracker() {
    assert!((check_ball_toss() + 10.26901634292).abs() < 1e-8);
}
