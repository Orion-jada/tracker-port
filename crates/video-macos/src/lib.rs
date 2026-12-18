#![cfg(target_os = "macos")]
//! Native reader owned by one worker. All frame indices are in presentation order.
mod native;

use std::collections::VecDeque;
use std::path::Path;
use tracker_engine::{Media, Timestamp};

const MAX_FORWARD_STRIDE: usize = 8;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("video error: {0}")]
    Video(String),
    #[error("no frame at index {0}")]
    Frame(usize),
    #[error(transparent)]
    Timeline(#[from] tracker_engine::Error),
}

/// Pixels are tightly packed BGRA, top-left origin, corrected for camera rotation.
pub struct Frame<'a> {
    pub index: usize,
    pub timestamp: Timestamp,
    pub width: u32,
    pub height: u32,
    pub bgra: &'a [u8],
}

pub struct Reader {
    native: native::Handle,
    media: Media,
    budget: usize,
    dimensions: (u32, u32),
    // While caching previews keep the latest decoded full frame for pausing
    // and reuse its allocation for subsequent decodes. Included in budget.
    full: Option<(usize, Vec<u8>)>,
    capacity: usize,
    cache: VecDeque<(usize, Vec<u8>)>,
    next: Option<usize>,
}

impl Reader {
    /// The budget covers retained pixels. One frame is always required.
    pub fn open(path: &Path, cache_bytes: usize) -> Result<Self, Error> {
        let (native, media) = native::Handle::open(path)?;
        let frame_bytes = media.width as usize * media.height as usize * 4;
        Ok(Self {
            native,
            budget: cache_bytes,
            dimensions: (media.width, media.height),
            full: None,
            media,
            capacity: (cache_bytes / frame_bytes).max(1),
            cache: VecDeque::new(),
            next: None,
        })
    }

    pub fn media(&self) -> &Media {
        &self.media
    }

    pub fn cached_frames(&self) -> usize {
        self.cache.len()
    }

    /// Presentation times of the iPhone light-meter samples, when present.
    pub fn iphone_clock(&self) -> Vec<f64> {
        self.native.iphone_clock(self.media.timestamps.len())
    }

    fn full_bytes(&self) -> usize {
        self.media.width as usize * self.media.height as usize * 4
    }

    fn decode(&mut self, index: usize, pixels: &mut [u8]) -> Result<(), Error> {
        let timestamp = self.media.timestamps[index];
        // Walk short forward skips, then retry a failed walk with a direct
        // seek. Both paths require the exact timestamp. A seek near an open
        // GOP can skip B frames, so allow retry from an earlier indexed PTS.
        let skip = self
            .next
            .take()
            .and_then(|next| index.checked_sub(next))
            .filter(|&n| n < MAX_FORWARD_STRIDE)
            .map(|n| n as u8);
        let preroll = self.media.timestamps[index.saturating_sub(16)];
        if let Err(err) = self.native.decode(timestamp, skip, preroll, pixels) {
            if skip.is_none() {
                return Err(err);
            }
            self.native.decode(timestamp, None, preroll, pixels)?;
        }
        self.next = Some(index + 1);
        Ok(())
    }

    fn load(&mut self, index: usize) -> Result<(), Error> {
        if let Some(hit) = self.cache.iter().position(|(n, _)| *n == index) {
            let entry = self.cache.remove(hit).unwrap();
            self.cache.push_back(entry);
        } else {
            let (w, h) = self.dimensions;
            let len = w as usize * h as usize * 4;
            let mut bytes = if self.cache.len() == self.capacity {
                self.cache.pop_front().unwrap().1
            } else {
                vec![0; len]
            };
            if self.dimensions == (self.media.width, self.media.height) {
                self.decode(index, &mut bytes)?;
            } else {
                let raw = match self.full.take() {
                    Some((n, raw)) if n == index => raw,
                    other => {
                        let mut raw = other.map_or_else(|| vec![0; self.full_bytes()], |(_, v)| v);
                        self.decode(index, &mut raw)?;
                        raw
                    }
                };
                // Sample the same upright pixel centers as the full-size view.
                let (sw, sh) = (self.media.width as usize, self.media.height as usize);
                let (dw, dh) = (w as usize, h as usize);
                let src = raw.as_chunks::<4>().0;
                for (y, row) in bytes
                    .as_chunks_mut::<4>()
                    .0
                    .chunks_exact_mut(dw)
                    .enumerate()
                {
                    let sy = (2 * y + 1) * sh / (2 * dh);
                    for (x, pixel) in row.iter_mut().enumerate() {
                        let sx = (2 * x + 1) * sw / (2 * dw);
                        *pixel = src[sy * sw + sx];
                    }
                }
                if self.full_bytes() + len <= self.budget {
                    self.full = Some((index, raw));
                }
            }
            self.cache.push_back((index, bytes));
        }
        Ok(())
    }

    pub fn frame(&mut self, index: usize) -> Result<Frame<'_>, Error> {
        self.frame_at(index, (self.media.width, self.media.height))
    }

    /// Smaller display-only frames. The cache holds one resolution at a time.
    pub fn proxy(&mut self, index: usize) -> Result<Frame<'_>, Error> {
        let (w, h) = (self.media.width, self.media.height);
        let edge = w.max(h);
        if edge <= 960 {
            return self.frame(index);
        }
        self.frame_at(index, ((w * 960 / edge).max(1), (h * 960 / edge).max(1)))
    }

    fn frame_at(&mut self, index: usize, size: (u32, u32)) -> Result<Frame<'_>, Error> {
        let timestamp = *self
            .media
            .timestamps
            .get(index)
            .ok_or(Error::Frame(index))?;
        if self.dimensions != size {
            if size == (self.media.width, self.media.height) {
                // Never use a reduced frame for measurement or tracking.
                self.cache.clear();
                self.cache.extend(self.full.take());
                self.capacity = (self.budget / self.full_bytes()).max(1);
            } else {
                self.full = self.cache.pop_back();
                self.cache.clear();
                let bytes = size.0 as usize * size.1 as usize * 4;
                self.capacity = (self.budget.saturating_sub(self.full_bytes()) / bytes).max(1);
            }
            self.dimensions = size;
        }
        // After two backwards steps, refill behind the playhead in decode order.
        // Each batch amortizes a seek. Keep the following frame for corrections
        // and bound the work even for small videos with very large caches.
        let mut recent = self.cache.iter().rev().map(|(i, _)| *i);
        if let Some(stride) = recent.next().and_then(|last| last.checked_sub(index))
            && (1..=MAX_FORWARD_STRIDE).contains(&stride)
            && recent.next() == Some(index + 2 * stride)
            && !self.cache.iter().any(|(i, _)| *i == index)
        {
            // Refill only the sampled frames, preserving the stride's phase.
            let ahead = self
                .capacity
                .saturating_sub(2)
                .min(16 / stride)
                .min(index / stride);
            for i in (index - ahead * stride..index).step_by(stride) {
                // An unavailable speculative frame must not block a valid request.
                if self.load(i).is_err() {
                    break;
                }
            }
        }
        self.load(index)?;
        Ok(Frame {
            index,
            timestamp,
            width: size.0,
            height: size.1,
            bgra: &self.cache.back().unwrap().1,
        })
    }
}
