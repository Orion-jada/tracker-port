//! Private local checkpoints. Only UUIDs cross the IPC boundary. A separate
//! lock stays valid when an atomic rename replaces the JSON and is released
//! by the OS on process termination, even after a crash.
use super::{Document, Result, Serialize, message};
use std::{
    fs::{self, File, TryLockError},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;

const INTERVAL: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub struct Store(pub PathBuf);

#[derive(Serialize)]
pub struct Entry {
    id: String,
    updated_ms: u64,
    source_name: Option<String>,
    tracks: usize,
    marks: usize,
}

fn parse_id(id: &str) -> Result<Uuid> {
    Uuid::parse_str(id)
        .ok()
        .filter(|uuid| uuid.to_string() == id)
        .ok_or_else(|| "invalid_recovery_id".into())
}

struct Lease {
    file: File,
    path: PathBuf,
}

impl Lease {
    fn acquire(dir: &Path, id: Uuid) -> Result<Self> {
        fs::create_dir_all(dir).map_err(message)?;
        let path = dir.join(format!("{id}.json"));
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path.with_extension("lock"))
            .map_err(message)?;
        file.try_lock().map_err(|e| match e {
            TryLockError::WouldBlock => "recovery_in_use".to_owned(),
            TryLockError::Error(e) => message(e),
        })?;
        Ok(Self { file, path })
    }
    fn read(&self) -> Result<Document> {
        if !self.path.symlink_metadata().map_err(message)?.is_file() {
            return Err("invalid_recovery_file".into());
        }
        Document::restore(&self.path).map_err(message)
    }
    fn remove(&self) -> Result<()> {
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(message(e)),
        }
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        // Leave a lock inode beside any surviving snapshot. It can be
        // reclaimed after a restart without racing another live document.
        if matches!(self.path.try_exists(), Ok(false)) {
            let _ = fs::remove_file(self.path.with_extension("lock"));
        }
        let _ = self.file.unlock();
    }
}

impl Store {
    pub fn list(&self) -> Result<Vec<Entry>> {
        if !self.0.try_exists().map_err(message)? {
            return Ok(Vec::new());
        }
        let mut entries = Vec::new();
        for file in fs::read_dir(&self.0).map_err(message)? {
            let file = file.map_err(message)?;
            let name = file.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")) else {
                continue;
            };
            let Ok(uuid) = parse_id(id) else { continue };
            let lease = match Lease::acquire(&self.0, uuid) {
                Ok(lease) => lease,
                Err(e) if e == "recovery_in_use" => continue,
                Err(e) => return Err(e),
            };
            // One damaged snapshot must not prevent recovery of the others.
            let Ok(doc) = lease.read() else { continue };
            let tracks = &doc.session.experiment().tracks;
            let updated_ms = file
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH)
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            entries.push(Entry {
                id: id.into(),
                updated_ms,
                source_name: doc.source().map(|s| s.name.clone()),
                tracks: tracks.len(),
                marks: tracks.iter().map(|t| t.marks.len()).sum(),
            });
        }
        entries.sort_by_key(|e| std::cmp::Reverse(e.updated_ms));
        Ok(entries)
    }
    pub fn discard(&self, id: &str) -> Result<()> {
        let lease = Lease::acquire(&self.0, parse_id(id)?)?;
        if !lease.path.try_exists().map_err(message)? {
            return Err("recovery_not_found".into());
        }
        lease.remove()
    }
    pub fn restore(&self, id: &str) -> Result<(Document, Checkpoint)> {
        let lease = Lease::acquire(&self.0, parse_id(id)?)?;
        let doc = lease.read()?;
        let mut checkpoint = Checkpoint::new(self.clone(), &doc);
        checkpoint.lease = Some(lease);
        Ok((doc, checkpoint))
    }
}

pub struct Checkpoint {
    store: Store,
    lease: Option<Lease>,
    revision: u64,
    next_write: Option<Instant>,
    pub error: Option<String>,
}

impl Checkpoint {
    pub fn new(store: Store, doc: &Document) -> Self {
        Self {
            store,
            lease: None,
            revision: doc.session.history().revision,
            next_write: None,
            error: None,
        }
    }

    /// Called on the document worker after a command or a timer wake.
    /// A burst of edits never pushes an existing deadline further out.
    pub fn refresh(&mut self, doc: &Document, closed: bool, now: Instant) {
        let history = doc.session.history();
        if !closed && history.dirty && history.revision == self.revision {
            return;
        }
        if !closed && history.dirty && self.next_write.is_some_and(|when| when > now) {
            return;
        }
        let result = if closed || !history.dirty {
            self.clear()
        } else {
            self.write(doc)
        };
        if let Err(error) = result {
            eprintln!("Recovery checkpoint failed: {error}");
            self.error = Some(error);
            self.next_write = Some(now + INTERVAL);
        } else {
            self.revision = history.revision;
            self.error = None;
            self.next_write = self.lease.as_ref().map(|_| now + INTERVAL);
        }
    }

    pub fn delay(&self, doc: &Document) -> Option<Duration> {
        if self.revision == doc.session.history().revision && self.error.is_none() {
            return None;
        }
        self.next_write
            .map(|d| d.saturating_duration_since(Instant::now()))
    }

    pub fn flush(&mut self, doc: &Document) {
        self.next_write = None;
        self.refresh(doc, false, Instant::now());
    }

    fn write(&mut self, doc: &Document) -> Result<()> {
        if self.lease.is_none() {
            self.lease = Some(Lease::acquire(&self.store.0, Uuid::new_v4())?);
        }
        let path = &self.lease.as_ref().unwrap().path;
        tracker_lab::atomic_write(path, &doc.encode().map_err(message)?, true).map_err(message)
    }

    pub fn clear(&mut self) -> Result<()> {
        if let Some(lease) = &self.lease {
            lease.remove()?;
        }
        self.lease = None;
        Ok(())
    }
}
