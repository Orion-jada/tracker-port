fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=src/reader.m");
    cc::Build::new()
        .file("src/reader.m")
        .flag("-fobjc-arc")
        .compile("tracker_av");
    for framework in [
        "AVFoundation",
        "Foundation",
        "CoreMedia",
        "CoreVideo",
        "Accelerate",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
