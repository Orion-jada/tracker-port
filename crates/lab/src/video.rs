use crate::{Document, Error, Result, Source};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Write,
    path::Path,
};
use tracker_engine::{Clip, Experiment, Session, Timestamp, Track};
use tracker_video_macos::Reader;

pub(crate) const FRAME_BUDGET: usize = 96 * 1024 * 1024;

fn open_embedded(bytes: &[u8]) -> Result<(Reader, tempfile::NamedTempFile)> {
    let mut temp = tempfile::Builder::new()
        .prefix("tracker-")
        .suffix(".mp4")
        .tempfile()?;
    temp.write_all(bytes)?;
    temp.flush()?;
    Ok((Reader::open(temp.path(), FRAME_BUDGET)?, temp))
}

pub(crate) fn fingerprint(path: &Path, expected: Option<&Source>) -> Result<Source> {
    let mut f = File::open(path)?;
    let metadata = f.metadata()?;
    if !metadata.is_file() || expected.is_some_and(|s| s.bytes != metadata.len()) {
        return Err(Error::Mismatch);
    }
    let mut digest = blake3::Hasher::new();
    digest.update_reader(&mut f)?;
    let hash = digest.finalize().to_hex().to_string();
    if expected.is_some_and(|s| s.blake3 != hash) {
        return Err(Error::Mismatch);
    }
    Ok(Source {
        name: path
            .file_name()
            .ok_or(Error::Mismatch)?
            .to_string_lossy()
            .into_owned(),
        bytes: metadata.len(),
        blake3: hash,
    })
}

#[derive(Debug, Copy, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewSize {
    Full,
    Proxy,
}

#[derive(Debug, Serialize)]
pub struct Preview {
    pub frame: usize,
    pub timestamp: Timestamp,
    pub width: u32,
    pub height: u32,
    #[serde(skip)]
    pub rgba: Vec<u8>,
}

impl Document {
    pub fn from_video(path: &Path) -> Result<Self> {
        let path = fs::canonicalize(path)?;
        let source = fingerprint(&path, None)?;
        let reader = Reader::open(&path, FRAME_BUDGET)?;
        let mut media = reader.media().clone();
        let timing = crate::timing::correct(&mut media, &reader.iphone_clock());
        let session = Session::new(media)?;
        let mut doc = Self::from_session(session);
        doc.iphone_timing = timing;
        doc.linked_path = Some(path);
        doc.source = Some(source);
        doc.reader = Some(reader);
        Ok(doc)
    }

    /// Open an embedded MP4 byte slice through a managed temporary file while
    /// keeping the canonical filename and BLAKE3 fingerprint so saved projects
    /// can relink against the standalone video on disk.
    pub fn from_embedded_video(
        name: &str,
        bytes: &[u8],
        initial_track: Option<&str>,
    ) -> Result<Self> {
        let (reader, temp) = open_embedded(bytes)?;
        let source = Source {
            name: name.to_owned(),
            bytes: bytes.len() as u64,
            blake3: blake3::hash(bytes).to_hex().to_string(),
        };
        let media = reader.media().clone();
        let end = media
            .timestamps
            .len()
            .checked_sub(1)
            .ok_or(tracker_engine::Error::Media)?;
        let experiment = Experiment {
            camera_motion: None,
            media,
            clip: Clip {
                start: 0,
                end,
                stride: 1,
                t0_s: 0.0,
                capture_fps: None,
            },
            calibration: None,
            ruler: None,
            tracks: vec![Track {
                id: 1,
                name: initial_track.unwrap_or("Object 1").to_owned(),
                mass_kg: None,
                marks: Vec::new(),
                automatic: BTreeMap::new(),
            }],
        };
        let mut doc = Self::from_session(Session::load(experiment)?);
        doc.linked_path = Some(temp.path().to_owned());
        doc.source = Some(source);
        doc.reader = Some(reader);
        doc.embedded = Some(temp);
        Ok(doc)
    }

    /// Reattach a bundled movie only when it matches this offline project.
    /// Keep the student's existing experiment, save destination and history.
    pub fn link_embedded(&mut self, bytes: &[u8]) -> Result<()> {
        let source = self.source().ok_or(Error::Offline)?;
        if self.linked()
            || source.bytes != bytes.len() as u64
            || source.blake3 != blake3::hash(bytes).to_hex().as_str()
        {
            return Err(Error::Mismatch);
        }
        let (reader, temp) = open_embedded(bytes)?;
        self.check_media(&reader)?;
        self.linked_path = Some(temp.path().to_owned());
        self.reader = Some(reader);
        self.embedded = Some(temp);
        Ok(())
    }

    /// Only try a non-symlink sibling. Project data never grants permission to
    /// resolve absolute paths, parent directories or URLs.
    pub fn link_sibling(&mut self) -> Result<()> {
        let path = self
            .path()
            .ok_or(Error::Offline)?
            .with_file_name(&self.source().ok_or(Error::Offline)?.name);
        if !path.symlink_metadata()?.is_file() {
            return Err(Error::Mismatch);
        }
        self.relink(&path)
    }

    pub fn relink(&mut self, path: &Path) -> Result<()> {
        let path = fs::canonicalize(path)?;
        let source = fingerprint(&path, self.source())?;
        let embedded = crate::tracker::extension(&path, "trz")
            .then(|| crate::tracker::extract_video(&path))
            .transpose()?;
        let input = embedded.as_ref().map_or(path.as_path(), |file| file.path());
        let reader = Reader::open(input, FRAME_BUDGET)?;
        self.check_media(&reader)?;
        if self.source() != Some(&source) {
            self.session.mark_unsaved();
        }
        self.linked_path = Some(path);
        self.reader = Some(reader);
        self.embedded = embedded;
        self.source = Some(source);
        Ok(())
    }

    fn check_media(&self, reader: &Reader) -> Result<()> {
        let incoming = reader.media();
        let media = &self.session.experiment().media;
        let original = self
            .iphone_timing()
            .map_or(&media.timestamps, |t| &t.presentation);
        if media.width != incoming.width
            || media.height != incoming.height
            || original.len() != incoming.timestamps.len()
            || original
                .iter()
                .zip(&incoming.timestamps)
                .any(|(a, b)| a.elapsed(*b).abs() > 1e-6)
        {
            return Err(Error::Mismatch);
        }
        Ok(())
    }

    pub fn preview(&mut self, frame: usize, size: PreviewSize) -> Result<Preview> {
        let mut rgba = Vec::new();
        let (width, height, timestamp) = self.write_preview(frame, size, &mut rgba)?;
        Ok(Preview {
            frame,
            width,
            height,
            timestamp,
            rgba,
        })
    }

    /// Append directly to a caller's packet so the IPC header does not
    /// require allocating and copying a second full-resolution frame.
    pub fn write_preview(
        &mut self,
        frame: usize,
        size: PreviewSize,
        packet: &mut Vec<u8>,
    ) -> Result<(u32, u32, Timestamp)> {
        let reader = self.reader.as_mut().ok_or(Error::Offline)?;
        let image = match size {
            PreviewSize::Full => reader.frame(frame)?,
            PreviewSize::Proxy => reader.proxy(frame)?,
        };
        let offset = packet.len();
        packet.reserve_exact(image.bgra.len());
        packet.extend_from_slice(image.bgra);
        for px in packet[offset..].as_chunks_mut::<4>().0 {
            px.swap(0, 2);
        }
        Ok((image.width, image.height, image.timestamp))
    }
}
