//! Tracker archives are containers, never directories to unpack. Read one tab
//! and only its explicitly referenced movie. All unrelated content stays inert.
use super::{Imported, MAX_XML, extension, imported, parse};
use crate::{Document, Error, Result};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
};
use zip::ZipArchive;

const MAX_VIDEO: u64 = 1024 * 1024 * 1024;
const MAX_ARCHIVE: u64 = MAX_VIDEO + 64 * 1024 * 1024;

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(['\\', ':', '\0'])
        && name.split('/').all(|s| !matches!(s, "" | "." | ".."))
}

fn copy_entry(
    zip: &mut ZipArchive<impl Read + io::Seek>,
    name: &str,
    max: u64,
    mut output: impl Write,
) -> Result<()> {
    if !safe_name(name) {
        return Err(Error::Invalid("unsafe Tracker archive reference"));
    }
    let entry = zip.by_name(name)?;
    let size = entry.size();
    if !entry.is_file() || entry.is_symlink() || entry.encrypted() || size > max || size == 0 {
        return Err(Error::Invalid("invalid or oversized Tracker archive entry"));
    }
    if io::copy(&mut entry.take(size + 1), &mut output)? != size {
        return Err(Error::Invalid("incorrect Tracker archive entry size"));
    }
    Ok(())
}

fn read(path: &Path) -> Result<(ZipArchive<File>, Imported)> {
    let file = File::open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > MAX_ARCHIVE {
        return Err(Error::Invalid(
            "expected a local Tracker archive up to 1088 MiB",
        ));
    }
    read_tab(file)
}

pub(super) fn read_tab<R: Read + io::Seek>(file: R) -> Result<(ZipArchive<R>, Imported)> {
    let mut zip = ZipArchive::new(file)?;
    if zip.len() > 1024 {
        return Err(Error::Invalid("Tracker archive exceeds entry limit"));
    }
    // Java ZIP streams often use data descriptors. Check the central
    // directory here and independently cap each actual decompression above.
    let mut remaining = MAX_ARCHIVE;
    let mut tab = None;
    for index in 0..zip.len() {
        let entry = zip.by_index_raw(index)?;
        remaining = remaining
            .checked_sub(entry.size())
            .ok_or(Error::Invalid("Tracker archive exceeds size limit"))?;
        let name = entry.name();
        if entry.is_symlink() || !safe_name(name.strip_suffix('/').unwrap_or(name)) {
            return Err(Error::Invalid("unsafe Tracker archive entry name"));
        }
        if extension(Path::new(name), "trk") && tab.replace(name.to_owned()).is_some() {
            return Err(Error::Invalid(
                "multiple Tracker tabs found, open one .trk separately",
            ));
        }
    }
    let tab = tab.ok_or(Error::Invalid("no .trk tab in this archive"))?;
    let mut bytes = Vec::new();
    copy_entry(&mut zip, &tab, MAX_XML, &mut bytes)?;
    let xml = std::str::from_utf8(&bytes)
        .map_err(|_| Error::Invalid("expected UTF-8 in Tracker project"))?;
    let mut data = parse(xml)?;
    if let Some(video) = &mut data.video {
        let name = video.strip_prefix("./").unwrap_or(video);
        if !safe_name(name) {
            return Err(Error::Invalid(
                "expected a relative path to an embedded Tracker video",
            ));
        }
        *video = match tab.rsplit_once('/') {
            Some((folder, _)) => format!("{folder}/{name}"),
            None => name.to_owned(),
        };
    }
    Ok((zip, data))
}

#[cfg(target_os = "macos")]
fn movie(
    zip: &mut ZipArchive<impl Read + io::Seek>,
    name: &str,
) -> Result<tempfile::NamedTempFile> {
    let suffix = ["mp4", "mov", "m4v"]
        .into_iter()
        .find(|ext| extension(Path::new(name), ext))
        .ok_or(Error::Invalid(
            "expected a MOV, MP4 or M4V in the Tracker archive",
        ))?;
    let mut temp = tempfile::Builder::new()
        .prefix("tracker-")
        .suffix(&format!(".{suffix}"))
        .tempfile()?;
    copy_entry(zip, name, MAX_VIDEO, &mut temp)?;
    temp.flush()?;
    Ok(temp)
}

#[cfg(target_os = "macos")]
pub(crate) fn extract_video(path: &Path) -> Result<tempfile::NamedTempFile> {
    let (mut zip, data) = read(path)?;
    movie(&mut zip, data.video.as_deref().ok_or(Error::Offline)?)
}

pub(super) fn open(path: &Path) -> Result<Document> {
    let (zip, data) = read(path)?;
    #[cfg(target_os = "macos")]
    if let Some(name) = data.video {
        let mut zip = zip;
        let temp = movie(&mut zip, &name)?;
        let reader = tracker_video_macos::Reader::open(temp.path(), crate::video::FRAME_BUDGET)?;
        let mut experiment = data.experiment;
        let actual = reader.media();
        if actual.width != experiment.media.width
            || actual.height != experiment.media.height
            || actual.timestamps.len() != experiment.media.timestamps.len()
        {
            return Err(Error::Invalid(
                "archived video dimensions or frame count disagree with Tracker",
            ));
        }
        experiment.media = actual.clone();
        let mut doc = imported(experiment)?;
        // The durable reference is the original archive. Never serialize a
        // temporary file's name or accept an unrelated replacement movie.
        doc.source = Some(crate::video::fingerprint(path, None)?);
        doc.linked_path = Some(path.to_owned());
        doc.reader = Some(reader);
        doc.embedded = Some(temp);
        return Ok(doc);
    }
    drop(zip);
    imported(data.experiment)
}
