use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tracker_engine::{Experiment, Project, Session};

const MAX_FILE: u64 = 128 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub name: String,
    pub bytes: u64,
    pub blake3: String,
}

impl Source {
    fn validate(&self) -> Result<()> {
        let mut parts = Path::new(&self.name).components();
        if !matches!(parts.next(),Some(Component::Normal(s)) if s == self.name.as_str())
            || parts.next().is_some()
            || self.name.contains(['\\', '\0'])
            || blake3::Hash::from_hex(&self.blake3).is_err()
        {
            return Err(Error::Invalid("invalid source reference"));
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FileData<T> {
    version: u32,
    source: Option<Source>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    iphone_timing: Option<crate::IphoneTiming>,
    experiment: T,
}

struct Saved {
    path: PathBuf,
    digest: blake3::Hash,
}

pub struct Document {
    pub session: Session,
    pub(crate) iphone_timing: Option<crate::IphoneTiming>,
    pub(crate) source: Option<Source>,
    saved: Option<Saved>,
    pub(crate) linked_path: Option<PathBuf>,
    #[cfg(target_os = "macos")]
    pub(crate) reader: Option<tracker_video_macos::Reader>,
    // Dropped after the native reader releases its file handle.
    #[cfg(target_os = "macos")]
    pub(crate) embedded: Option<tempfile::NamedTempFile>,
}

fn parent(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

pub fn atomic_write(path: &Path, bytes: &[u8], replace: bool) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(parent(path))?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    if replace {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map_err(|e| e.error)?;
    Ok(())
}

fn read_project(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let f = File::open(path)?;
    if !f.metadata()?.is_file() {
        return Err(Error::Invalid("choose a regular project file"));
    }
    f.take(MAX_FILE + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE {
        return Err(Error::Invalid("project exceeds 128 MiB"));
    }
    Ok(bytes)
}

impl Document {
    pub fn from_session(session: Session) -> Self {
        Self {
            session,
            iphone_timing: None,
            source: None,
            saved: None,
            linked_path: None,
            #[cfg(target_os = "macos")]
            reader: None,
            #[cfg(target_os = "macos")]
            embedded: None,
        }
    }
    /// For decoders that keep the actual video handle outside Rust.
    pub fn from_index(
        mut media: tracker_engine::Media,
        source: Source,
        iphone_clock: &[f64],
    ) -> Result<Self> {
        media.validate()?;
        let timing = crate::timing::correct(&mut media, iphone_clock);
        source.validate()?;
        let mut doc = Self::from_session(Session::new(media)?);
        doc.source = Some(source);
        doc.iphone_timing = timing;
        Ok(doc)
    }

    /// Compare presentation times, including the original clock of retimed projects.
    pub fn check_index(&self, incoming: &tracker_engine::Media) -> Result<()> {
        incoming.validate()?;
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

    pub fn source(&self) -> Option<&Source> {
        self.source.as_ref()
    }
    pub fn iphone_timing(&self) -> Option<&crate::IphoneTiming> {
        self.iphone_timing.as_ref()
    }
    pub fn path(&self) -> Option<&Path> {
        self.saved.as_ref().map(|s| s.path.as_path())
    }
    pub fn linked(&self) -> bool {
        self.linked_path.is_some()
    }

    /// Import version 1 as a new document. Only explicit Save As can replace it.
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        #[derive(Deserialize)]
        struct Header {
            version: u32,
        }
        let header: Header = serde_json::from_slice(bytes)?;
        match header.version {
            1 => {
                let p: Project = serde_json::from_slice(bytes)?;
                let mut session = Session::load(p.try_into()?)?;
                session.mark_unsaved();
                Ok(Self::from_session(session))
            }
            2 => {
                let data: FileData<Experiment> = serde_json::from_slice(bytes)?;
                if let Some(source) = &data.source {
                    source.validate()?;
                }
                let mut doc = Self::from_session(Session::load(data.experiment)?);
                if let Some(timing) = &data.iphone_timing {
                    timing.validate(&doc.session.experiment().media)?;
                }
                doc.iphone_timing = data.iphone_timing;
                doc.source = data.source;
                Ok(doc)
            }
            v => Err(tracker_engine::Error::Version(v).into()),
        }
    }

    /// Recovery never binds a project destination or follows a media path.
    /// The user chooses Save As and may relink a matching video explicitly.
    pub fn restore(path: &Path) -> Result<Self> {
        let mut doc = Self::decode(&read_project(path)?)?;
        doc.session.mark_unsaved();
        Ok(doc)
    }

    pub fn open(path: &Path) -> Result<Self> {
        let path = fs::canonicalize(path)?;
        if is_tracker_file(&path) {
            return crate::tracker::open(&path);
        }
        let bytes = read_project(&path)?;
        let mut doc = Self::decode(&bytes)?;
        if !doc.session.history().dirty {
            doc.saved = Some(Saved {
                path,
                digest: blake3::hash(&bytes),
            });
        }
        Ok(doc)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        let data = FileData {
            version: 2,
            source: self.source.clone(),
            iphone_timing: self.iphone_timing.clone(),
            experiment: self.session.experiment(),
        };
        let bytes = serde_json::to_vec(&data)?;
        if bytes.len() as u64 > MAX_FILE {
            return Err(Error::Invalid("project exceeds 128 MiB"));
        }
        Ok(bytes)
    }

    pub(crate) fn guard_output(&self, path: &Path, allow_project: bool) -> Result<()> {
        if is_tracker_file(path) {
            return Err(Error::Invalid(
                "Tracker files are read-only, choose JSON or CSV",
            ));
        }
        if path.exists() {
            let target = fs::canonicalize(path)?;
            if is_tracker_file(&target)
                || self.linked_path.as_deref() == Some(&target)
                || (!allow_project && self.path() == Some(&target))
            {
                return Err(Error::Collision);
            }
        }
        Ok(())
    }

    pub fn export_csv(&self, ids: &[u32], path: &Path, replace: bool) -> Result<()> {
        self.guard_output(path, false)?;
        atomic_write(path, self.session.mechanics(ids)?.csv().as_bytes(), replace)
    }

    pub fn export_measurements(
        &self,
        ids: &[u32],
        options: tracker_engine::MeasurementOptions,
        path: &Path,
        replace: bool,
    ) -> Result<()> {
        self.guard_output(path, false)?;
        let result = self.session.measurements(ids, options)?;
        atomic_write(path, result.csv().as_bytes(), replace)
    }

    pub fn save(&mut self) -> Result<()> {
        let saved = self
            .saved
            .as_ref()
            .ok_or(Error::Invalid("choose Save As first"))?;
        if blake3::hash(&read_project(&saved.path)?) != saved.digest {
            return Err(Error::Modified);
        }
        let path = saved.path.clone();
        self.save_as(&path, true)
    }

    pub fn save_as(&mut self, path: &Path, replace: bool) -> Result<()> {
        self.guard_output(path, true)?;
        let bytes = self.encode()?;
        atomic_write(path, &bytes, replace)?;
        self.saved = Some(Saved {
            path: fs::canonicalize(path)?,
            digest: blake3::hash(&bytes),
        });
        self.session.mark_saved();
        Ok(())
    }
}

fn is_tracker_file(path: &Path) -> bool {
    ["trk", "trz"]
        .iter()
        .any(|ext| crate::tracker::extension(path, ext))
}
