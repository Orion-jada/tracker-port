//! Every AVFoundation reader is created, used and dropped on its own thread.
//! Tauri async tasks pass messages, never raw pixel pointers or native handles.
use super::*;
use recovery::{Checkpoint, Store};
use std::collections::HashMap;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU32, Ordering},
    mpsc,
};
use std::time::Instant;
use tokio::sync::oneshot;

type Job = Box<dyn FnOnce(&mut Worker) + Send>;
const STOPPED: &str = "session_closed";
const SKIPPED: &str = "superseded";

#[derive(Clone)]
pub struct Handle {
    tx: mpsc::Sender<Job>,
    pub latest: Arc<AtomicU32>,
}

#[derive(Default)]
pub struct Host {
    handles: Mutex<HashMap<u32, Handle>>,
    next: AtomicU32,
    recovery: Option<Store>,
}

pub struct Worker {
    pub doc: Document,
    pub id: u32,
    pub displayed: Option<(u32, usize)>,
    pub closed: bool,
    latest: Arc<AtomicU32>,
    pub checkpoint: Option<Checkpoint>,
}

impl Worker {
    pub fn snapshot(&self) -> Snapshot {
        let e = self.doc.session.experiment();
        Snapshot {
            recovery_error: self.checkpoint.as_ref().and_then(|c| c.error.clone()),
            session: self.id,
            history: self.doc.session.history(),
            filename: self
                .doc
                .path()
                .and_then(|p| p.file_name())
                .map(|x| x.to_string_lossy().into_owned()),
            source: self.doc.source().cloned(),
            linked: self.doc.linked(),
            clip: e.clip,
            calibration: e.calibration,
            camera_motion: e.camera_motion.clone(),
            camera_steady: None,
            ruler: e.ruler,
            view_guides: e.view_guides.clone(),
            view_report: self.doc.session.view_report(),
            tracks: e.tracks.clone(),
        }
    }
    pub fn confirm(&self, seq: Option<u32>, frame: Option<usize>) -> Result<()> {
        if !self.doc.linked() {
            return Err("video_offline".into());
        }
        let Some((request, n)) = self.displayed else {
            return Err("frame_pending".into());
        };
        if Some(request) != seq
            || frame.is_some_and(|f| f != n)
            || request != self.latest.load(Ordering::Acquire)
        {
            return Err("stale_frame".into());
        }
        Ok(())
    }

    fn frame(&mut self, request: u32, frame: usize, size: PreviewSize) -> Result<Vec<u8>> {
        if self.latest.load(Ordering::Acquire) != request {
            return Err(SKIPPED.into());
        }
        self.displayed = None;
        let mut bytes = vec![0; 20];
        let (width, height, _) = self
            .doc
            .write_preview(frame, size, &mut bytes)
            .map_err(message)?;
        if self.latest.load(Ordering::Acquire) != request {
            return Err(SKIPPED.into());
        }
        let header = [
            self.id,
            request,
            frame.try_into().map_err(message)?,
            width,
            height,
        ];
        for (dest, n) in bytes[..20].as_chunks_mut::<4>().0.iter_mut().zip(header) {
            *dest = n.to_le_bytes();
        }
        if matches!(size, PreviewSize::Full) {
            self.displayed = Some((request, frame));
        }
        Ok(bytes)
    }
}

impl Host {
    pub fn with_store(store: Store) -> Self {
        Self {
            recovery: Some(store),
            ..Self::default()
        }
    }
    pub fn store(&self) -> Result<Store> {
        self.recovery
            .clone()
            .ok_or_else(|| "recovery_unavailable".into())
    }
    pub async fn recover(&self, id: String) -> Result<Opened> {
        let store = self.store()?;
        self.start_with(move || {
            let (doc, checkpoint) = store.restore(&id)?;
            Ok((doc, Some(checkpoint)))
        })
        .await
    }
    pub async fn start(
        &self,
        open: impl FnOnce() -> Result<Document> + Send + 'static,
    ) -> Result<Opened> {
        let store = self.recovery.clone();
        self.start_with(move || {
            let doc = open()?;
            let checkpoint = store.map(|s| Checkpoint::new(s, &doc));
            Ok((doc, checkpoint))
        })
        .await
    }
    async fn start_with(
        &self,
        open: impl FnOnce() -> Result<(Document, Option<Checkpoint>)> + Send + 'static,
    ) -> Result<Opened> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = mpsc::channel::<Job>();
        let latest = Arc::new(AtomicU32::new(0));
        let handle = Handle {
            tx,
            latest: latest.clone(),
        };
        let (done, ready) = oneshot::channel();
        std::thread::Builder::new()
            .name(format!("lab-{id}"))
            .spawn(move || {
                let (mut doc, checkpoint) = match open() {
                    Ok(d) => d,
                    Err(e) => {
                        let _ = done.send(Err(e));
                        return;
                    }
                };
                // The bundled movie is available even for recovered drafts.
                // Only explicitly opened projects have a path for sibling lookup.
                // Failed matches leave the experiment usable offline.
                if !doc.linked()
                    && doc.link_embedded(super::TUTORIAL_VIDEO).is_err()
                    && doc.path().is_some()
                {
                    let _ = doc.link_sibling();
                }
                let mut w = Worker {
                    checkpoint,
                    doc,
                    id,
                    displayed: None,
                    closed: false,
                    latest,
                };
                let opened = Opened {
                    state: w.snapshot(),
                    media: w.doc.session.experiment().media.clone(),
                    iphone_timing: w.doc.iphone_timing().cloned(),
                };
                if done.send(Ok(opened)).is_err() {
                    return;
                }
                loop {
                    let job = match w.checkpoint.as_ref().and_then(|c| c.delay(&w.doc)) {
                        Some(delay) => match rx.recv_timeout(delay) {
                            Ok(job) => job,
                            Err(mpsc::RecvTimeoutError::Timeout) => {
                                if let Some(c) = &mut w.checkpoint {
                                    c.refresh(&w.doc, false, Instant::now());
                                }
                                continue;
                            }
                            Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        },
                        None => match rx.recv() {
                            Ok(job) => job,
                            Err(_) => break,
                        },
                    };
                    job(&mut w);
                    if w.closed {
                        break;
                    }
                }
                // A disconnect without lab_close is an unexpected shutdown.
                // Flush pending work without removing its recovery file.
                if !w.closed
                    && let Some(c) = &mut w.checkpoint
                {
                    c.flush(&w.doc);
                }
            })
            .map_err(message)?;
        let opened = ready.await.map_err(message)??;
        self.handles.lock().map_err(message)?.insert(id, handle);
        Ok(opened)
    }

    pub fn get(&self, id: u32) -> Result<Handle> {
        self.handles
            .lock()
            .map_err(message)?
            .get(&id)
            .cloned()
            .ok_or_else(|| STOPPED.into())
    }
    pub fn remove(&self, id: u32) -> Result<()> {
        self.handles.lock().map_err(message)?.remove(&id);
        Ok(())
    }
}

impl Handle {
    pub async fn call<T: Send + 'static>(
        &self,
        expected: Option<u64>,
        run: impl FnOnce(&mut Worker) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (send, recv) = oneshot::channel();
        self.tx
            .send(Box::new(move |w| {
                if send.is_closed() {
                    return;
                }
                let response =
                    if expected.is_some_and(|rev| rev != w.doc.session.history().revision) {
                        Err("stale_revision".into())
                    } else {
                        run(w)
                    };
                if let Some(c) = &mut w.checkpoint {
                    c.refresh(&w.doc, w.closed, Instant::now());
                }
                let _ = send.send(response);
            }))
            .map_err(|_| STOPPED)?;
        recv.await.map_err(|_| STOPPED.to_string())?
    }
    pub async fn frame(&self, request: u32, frame: usize, size: PreviewSize) -> Result<Vec<u8>> {
        // A newer request invalidates waiting seeks before any extra decoding.
        if self.latest.fetch_max(request, Ordering::AcqRel) >= request {
            return Err(SKIPPED.into());
        }
        self.call(None, move |w| w.frame(request, frame, size))
            .await
    }
}
