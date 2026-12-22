//! Experiment documents and local media.
mod camera;
mod document;
mod edge;
mod query;
pub use camera::{CameraOptions, CameraRegion, CameraScan};
pub use edge::{EdgeLine, straighten};
pub use query::{Data, Query};
mod graph;
mod timing;
pub use graph::{GraphImage, ImageFormat};
pub use timing::IphoneTiming;
mod tracker;
mod tracking;
pub use tracking::{ObjectRun, Reacquisition, Run, Stop, TrackingOptions, TrackingPass};
#[cfg(target_os = "macos")]
mod video;
pub use document::{Document, Source, atomic_write};
#[cfg(target_os = "macos")]
pub use video::{Preview, PreviewSize};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Engine(#[from] tracker_engine::Error),
    #[error("file error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid project: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Tracker project: {0}")]
    Tracker(String),
    #[error("Tracker archive: {0}")]
    Archive(#[from] zip::result::ZipError),
    #[error("invalid or unsupported project: {0}")]
    Invalid(&'static str),
    #[error("{0}")]
    Guide(&'static str),
    #[error("select the original video matching this project's fingerprint and frame times")]
    Mismatch,
    #[error("relink the source video first")]
    Offline,
    #[error("the file changed on disk, use Save As")]
    Modified,
    #[error("cannot overwrite the source video or project with this output")]
    Collision,
    #[cfg(target_os = "macos")]
    #[error(transparent)]
    Video(#[from] tracker_video_macos::Error),
}
pub type Result<T> = std::result::Result<T, Error>;

fn check_pixels(media: &tracker_engine::Media, pixels: &[u8]) -> Result<()> {
    let bytes = (media.width as usize)
        .checked_mul(media.height as usize)
        .and_then(|n| n.checked_mul(4));
    if bytes != Some(pixels.len()) {
        return Err(Error::Invalid("incorrect decoded frame size"));
    }
    Ok(())
}
