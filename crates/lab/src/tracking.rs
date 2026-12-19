//! Fixed-template tracking for high-contrast lab markers. No external models.
//! Keep the original template so a weak match cannot train the next one.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use tracker_engine::Session;
use tracker_engine::{CameraPose, Mark, Point};

mod blur;
use blur::BlurSeed;

const MAX_SEARCH: u32 = 128;
const MAX_SIDE: usize = 2 * MAX_SEARCH as usize + 1;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TrackingOptions {
    pub track: u32,
    pub start: usize,
    pub end: usize,
    pub radius: u32,
    pub search: u32,
    pub minimum: f64,
    /// Maximum number of missing sampled steps. Zero stops at the first loss.
    #[serde(default = "default_gap")]
    pub max_gap: usize,
}

fn default_gap() -> usize {
    5
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "reason", rename_all = "snake_case")]
pub enum Stop {
    Complete,
    Existing { frame: usize },
    Lost { frame: usize, score: f64 },
    Conflict { frame: usize },
    Cancelled,
}

#[derive(Debug, Serialize)]
pub struct Run {
    pub accepted: usize,
    pub stop: Stop,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub reacquired: Vec<Reacquisition>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Reacquisition {
    pub lost_at: usize,
    pub resumed_at: usize,
}

#[derive(Debug, Serialize)]
pub struct ObjectRun {
    pub track: u32,
    #[serde(flatten)]
    pub run: Run,
}

pub(crate) struct Template {
    width: usize,
    height: usize,
    radius: i32,
    offset: Point,
    features: Vec<(usize, [u8; 3])>,
    contrast: f64,
    mean_rgb: f64,
    total_energy: f64,
}

impl Template {
    pub(crate) fn new(
        image: &[u8],
        width: usize,
        height: usize,
        point: Point,
        radius: i32,
    ) -> Result<Self> {
        let x = point.x.round() as i32;
        let y = point.y.round() as i32;
        if x < radius || y < radius || x + radius >= width as i32 || y + radius >= height as i32 {
            return Err(Error::Invalid("seed template crosses the image edge"));
        }
        let offset = Point {
            x: point.x - x as f64,
            y: point.y - y as f64,
        };
        let origin = ((y - radius) as usize * width + (x - radius) as usize) * 4;
        Self::sampled((width, height), radius, offset, |dx, dy| {
            let i = origin + (dy * width + dx) * 4;
            [image[i], image[i + 1], image[i + 2]]
        })
    }

    fn sampled(
        (width, height): (usize, usize),
        radius: i32,
        offset: Point,
        pixel: impl Fn(usize, usize) -> [u8; 3],
    ) -> Result<Self> {
        let mut features = Vec::new();
        let step = (radius as usize).div_ceil(8);
        let mut mean = [0.; 3];
        for dy in (0..=2 * radius as usize).step_by(step) {
            for dx in (0..=2 * radius as usize).step_by(step) {
                let i = (dy * width + dx) * 4;
                let rgb = pixel(dx, dy);
                for c in 0..3 {
                    mean[c] += rgb[c] as f64;
                }
                features.push((i, rgb));
            }
        }
        for m in &mut mean {
            *m /= features.len() as f64;
        }
        let energy = |rgb: &[u8; 3]| {
            (0..3)
                .map(|c| (rgb[c] as f64 - mean[c]).powi(2))
                .sum::<f64>()
        };
        let contrast = features.iter().map(|(_, rgb)| energy(rgb)).sum::<f64>();
        if contrast < 3. * 36. * features.len() as f64 {
            return Err(Error::Invalid(
                "select a more distinctive feature or increase the template radius",
            ));
        }
        // Check the most distinctive pixels first to reject bad candidates early.
        features.sort_by_cached_key(|(_, rgb)| std::cmp::Reverse(energy(rgb) as u32));
        let mean_rgb = mean.iter().sum::<f64>() / 3.;
        let total_energy = contrast
            + features.len() as f64 * mean.iter().map(|m| (m - mean_rgb).powi(2)).sum::<f64>();
        Ok(Self {
            width,
            height,
            radius,
            offset,
            features,
            contrast,
            mean_rgb,
            total_energy,
        })
    }

    pub(crate) fn cost(&self, image: &[u8], x: i32, y: i32, limit: u32) -> u32 {
        let base = ((y - self.radius) as usize * self.width + (x - self.radius) as usize) * 4;
        let mut sum = 0;
        for &(i, rgb) in &self.features {
            let p = &image[base + i..base + i + 3];
            for c in 0..3 {
                let d = p[c] as i32 - rgb[c] as i32;
                sum += (d * d) as u32;
            }
            if sum >= limit {
                return limit;
            }
        }
        sum
    }

    // Minimize sum((seed - gain * pixel - offset)^2). One gain and offset
    // shared by B, G and R preserve color differences. Bound the gain to
    // avoid amplifying tiny fluctuations on a blank background.
    fn exposure_cost(&self, image: &[u8], x: i32, y: i32, limit: u32) -> u32 {
        let base = ((y - self.radius) as usize * self.width + (x - self.radius) as usize) * 4;
        // At most 17 × 17 × 3 samples, so even 255² per sample fits u32.
        let (mut sum, mut squares, mut product) = (0u32, 0u32, 0u32);
        for &(i, rgb) in &self.features {
            let p = &image[base + i..base + i + 3];
            for c in 0..3 {
                let v = u32::from(p[c]);
                sum += v;
                squares += v * v;
                product += v * u32::from(rgb[c]);
            }
        }
        let sum = f64::from(sum);
        let variance = f64::from(squares) - sum * sum / (3 * self.features.len()) as f64;
        if variance <= 0. {
            return limit;
        }
        let covariance = f64::from(product) - self.mean_rgb * sum;
        let gain = (covariance / variance).clamp(0.5, 2.0);
        let residual = self.total_energy + gain * (gain * variance - 2. * covariance);
        (residual.round() as u32).min(limit)
    }

    fn locate(
        &self,
        image: &[u8],
        prediction: Point,
        r: i32,
        minimum: f64,
    ) -> Option<(Point, f64)> {
        let direct = self.search(prediction, r, |x, y, cap| self.cost(image, x, y, cap));
        if direct.is_some_and(|(_, score)| score >= minimum) {
            return direct;
        }
        // Retry against the same seed and search window. Demand a strong,
        // distinct peak when fitting extra brightness/contrast parameters.
        self.search(prediction, r, |x, y, cap| {
            self.exposure_cost(image, x, y, cap)
        })
        .filter(|(_, score)| *score >= 0.72)
        .or(direct)
    }

    pub(crate) fn search(
        &self,
        prediction: Point,
        r: i32,
        cost: impl Fn(i32, i32, u32) -> u32,
    ) -> Option<(Point, f64)> {
        let (x, y) = (prediction.x.round() as i32, prediction.y.round() as i32);
        let x0 = x.saturating_sub(r).max(self.radius);
        let x1 = x.saturating_add(r).min(self.width as i32 - 1 - self.radius);
        let y0 = y.saturating_sub(r).max(self.radius);
        let y1 = y
            .saturating_add(r)
            .min(self.height as i32 - 1 - self.radius);
        if x1 < x0 || y1 < y0 {
            return None;
        }
        // A distinct competitor must be outside the best point's neighborhood
        // in x OR y. Row and column minima give that exact runner-up without
        // allocating and scanning a full 257 × 257 grid for every frame.
        let cap = self.contrast.ceil() as u32;
        let mut columns = [cap; MAX_SIDE];
        let mut rows = [cap; MAX_SIDE];
        let mut best = (u32::MAX, 0, 0);
        for (row, cy) in rows.iter_mut().zip(y0..=y1) {
            for (column, cx) in columns.iter_mut().zip(x0..=x1) {
                let value = cost(cx, cy, (*row).max(*column));
                *row = (*row).min(value);
                *column = (*column).min(value);
                if value < best.0 {
                    best = (value, cx, cy);
                }
            }
        }
        let (value, bx, by) = best;
        let outside = |minima: &[u32], index: i32| {
            minima
                .iter()
                .enumerate()
                .filter(|(i, _)| (*i as i32 - index).abs() > self.radius / 2)
                .map(|(_, &v)| v)
                .min()
                .unwrap_or(cap)
        };
        let runner_up = outside(&columns, bx - x0).min(outside(&rows, by - y0));
        if runner_up == 0 || value >= runner_up {
            return None;
        }
        // Relative separation from a distinct second choice, capped by the
        // seed's contrast. This is a quality score, not a probability.
        let score = (1. - value as f64 / self.contrast.min(runner_up as f64)).clamp(0., 1.);
        let refine = |dx, dy| {
            let lo = cost(bx - dx, by - dy, u32::MAX) as f64;
            let hi = cost(bx + dx, by + dy, u32::MAX) as f64;
            let denom = lo + hi - 2. * value as f64;
            if denom > 0. {
                ((lo - hi) / (2. * denom)).clamp(-0.5, 0.5)
            } else {
                0.
            }
        };
        let fx = if bx > x0 && bx < x1 { refine(1, 0) } else { 0. };
        let fy = if by > y0 && by < y1 { refine(0, 1) } else { 0. };
        Some((
            Point {
                x: bx as f64 + fx + self.offset.x,
                y: by as f64 + fy + self.offset.y,
            },
            score,
        ))
    }
}

// A small seed on high-resolution footage can land entirely inside a sticker,
// or inside a hole in it. Keep a second fixed template at a coarser scale. Pool
// just the local search patch, keeping the original full-resolution frames.
struct Context {
    seed: Template,
    color: Option<Template>,
    scale: usize,
    size: (usize, usize),
    pixels: Vec<u8>,
}

impl Context {
    fn new(image: &[u8], size: (usize, usize), point: Point, opt: TrackingOptions) -> Option<Self> {
        let radius = opt.radius as usize;
        let scale = (size.0.max(size.1) / 1280).min(4).min(48 / radius);
        if scale < 2 || opt.search < 2 * scale as u32 || radius < 4 {
            return None;
        }
        let side = 2 * (radius + opt.search as usize / scale) + 1;
        if side * scale > size.0.min(size.1) {
            return None;
        }
        let mut pixels = vec![0; side * side * 4];
        let pos = Self::pool(image, size, point, scale, side, &mut pixels);
        let seed = Template::new(&pixels, side, side, pos, radius as i32).ok()?;
        Self::chroma(&mut pixels);
        let color = Template::new(&pixels, side, side, pos, radius as i32).ok();
        Some(Self {
            seed,
            color,
            scale,
            size,
            pixels,
        })
    }

    // Suppress changes in brightness while retaining the outline of a colored
    // marker. A flat or neutral patch cannot create a second template.
    fn chroma(pixels: &mut [u8]) {
        for p in pixels.as_chunks_mut::<4>().0 {
            let mean = (p[0] as i16 + p[1] as i16 + p[2] as i16) / 3;
            for c in &mut p[..3] {
                *c = (128 + 3 * (*c as i16 - mean)).clamp(0, 255) as u8;
            }
        }
    }

    fn pool(
        image: &[u8],
        (width, height): (usize, usize),
        point: Point,
        scale: usize,
        side: usize,
        pixels: &mut [u8],
    ) -> Point {
        let origin = |v: f64, bound: usize| {
            (v.round() as usize)
                .saturating_sub(side * scale / 2)
                .min(bound - side * scale)
        };
        let (x0, y0) = (origin(point.x, width), origin(point.y, height));
        let source = image.as_chunks::<4>().0;
        for (i, dst) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let top = (y0 + (i / side) * scale) * width + x0 + (i % side) * scale;
            let mut sum = [0u16; 3];
            for y in 0..scale {
                let k = top + y * width;
                for px in &source[k..k + scale] {
                    for c in 0..3 {
                        sum[c] += px[c] as u16;
                    }
                }
            }
            for c in 0..3 {
                dst[c] = (sum[c] / (scale * scale) as u16) as u8;
            }
        }
        Point {
            x: (point.x - (x0 + scale / 2) as f64) / scale as f64,
            y: (point.y - (y0 + scale / 2) as f64) / scale as f64,
        }
    }

    fn locate(
        &mut self,
        image: &[u8],
        prediction: Point,
        opt: TrackingOptions,
    ) -> Option<(Point, f64)> {
        let pos = Self::pool(
            image,
            self.size,
            prediction,
            self.scale,
            self.seed.width,
            &mut self.pixels,
        );
        let radius = (opt.search as usize / self.scale) as i32;
        let mut peak = self.seed.locate(&self.pixels, pos, radius, opt.minimum);
        if peak.is_none_or(|(_, s)| s < opt.minimum)
            && let Some(color) = &self.color
        {
            Self::chroma(&mut self.pixels);
            if let Some(alt) = color.search(pos, radius, |x, y, cap| {
                color.exposure_cost(&self.pixels, x, y, cap)
            }) && peak.is_none_or(|(_, s)| alt.1 > s)
            {
                peak = Some(alt);
            }
        }
        let (found, score) = peak?;
        let dx = (found.x - pos.x) * self.scale as f64;
        let dy = (found.y - pos.y) * self.scale as f64;
        if dx.abs().max(dy.abs()) > opt.search as f64 {
            return None;
        }
        Some((
            Point {
                x: prediction.x + dx,
                y: prediction.y + dy,
            },
            score,
        ))
    }
}

// Use two adjacent manual marks to acquire a fast marker, including across
// an iPhone timing transition. Do not extrapolate through gaps or corrections
// made after an automatic match.
fn initial_velocity(
    session: &tracker_engine::Session,
    id: u32,
    start: usize,
    last: Point,
) -> Result<Point> {
    let clip = session.experiment().clip;
    let track = session.track(id)?;
    if let Some(previous) = start.checked_sub(clip.stride)
        && clip.includes(previous)
        && !track.automatic.contains_key(&start)
        && !track.automatic.contains_key(&previous)
        && let Some(p) = track.pixel(previous)
        && let Some(pose) = session.camera_pose(previous)
    {
        let p = pose.to_reference(p);
        let dt = session.time_at(start)? - session.time_at(previous)?;
        let v = Point {
            x: (last.x - p.x) / dt,
            y: (last.y - p.y) / dt,
        };
        if v.x.is_finite() && v.y.is_finite() {
            return Ok(v);
        }
    }
    Ok(Point { x: 0., y: 0. })
}

struct Marker {
    opt: TrackingOptions,
    seed: Option<Template>,
    context: Option<Context>,
    blur: Option<BlurSeed>,
    last_pixel: Point,
    last: Point,
    velocity: Point,
    accepted: Vec<(Mark, f64)>,
    stop: Option<Stop>,
    gap: Option<Gap>,
    reacquired: Vec<Reacquisition>,
}

struct Gap {
    first: usize,
    score: f64,
    missed: usize,
    elapsed: f64,
    // Require a second observation before recording either point.
    pending: Option<(Mark, f64, Point)>,
}

impl Marker {
    fn new(
        opt: TrackingOptions,
        image: &[u8],
        size: (usize, usize),
        last: Point,
        velocity: Point,
    ) -> Result<Self> {
        let context = Context::new(image, size, last, opt);
        let seed = match Template::new(image, size.0, size.1, last, opt.radius as i32) {
            Ok(seed) => Some(seed),
            Err(_) if context.is_some() => None,
            Err(e) => return Err(e),
        };
        let radius = opt.radius as usize * context.as_ref().map_or(1, |c| c.scale);
        Ok(Self {
            opt,
            seed,
            context,
            blur: BlurSeed::new(image, size, last, radius),
            last_pixel: last,
            last,
            velocity,
            accepted: Vec::new(),
            stop: None,
            gap: None,
            reacquired: vec![],
        })
    }

    fn predict(&self, dt: f64) -> Point {
        Point {
            x: self.last.x + dt * self.velocity.x,
            y: self.last.y + dt * self.velocity.y,
        }
    }

    fn prediction(&self, dt: f64, pose: CameraPose) -> Point {
        let mut prediction = self.predict(dt);
        if let Some(gap) = &self.gap {
            prediction = if let Some((_, _, p)) = gap.pending {
                Point {
                    x: p.x + (p.x - self.last.x) * dt / gap.elapsed,
                    y: p.y + (p.y - self.last.y) * dt / gap.elapsed,
                }
            } else {
                self.predict(dt + gap.elapsed)
            };
        }
        pose.to_image(prediction)
    }

    fn locate(
        &mut self,
        image: &[u8],
        dt: f64,
        frame: usize,
        pose: Option<CameraPose>,
    ) -> Option<(Point, f64)> {
        let Some(pose) = pose else {
            self.miss(frame, dt, 0.);
            return None;
        };
        let mut opt = self.opt;
        if self.gap.is_some() {
            opt.minimum = opt.minimum.max(0.75);
        }
        let prediction = self.prediction(dt, pose);
        if !prediction.x.is_finite() || !prediction.y.is_finite() {
            self.miss(frame, dt, 0.);
            return None;
        }
        let mut found = self
            .context
            .as_mut()
            .and_then(|c| c.locate(image, prediction, opt));
        if found.is_none_or(|(_, s)| s < opt.minimum)
            && let Some(fine) = self
                .seed
                .as_ref()
                .and_then(|s| s.locate(image, prediction, opt.search as i32, opt.minimum))
            && found.is_none_or(|(_, s)| fine.1 > s)
        {
            found = Some(fine);
        }
        // Subpixel camera correction can move the pooled sticker boundary
        // across a bin. Retry other sample alignments near a weak peak
        // without relaxing the score threshold or widening the search.
        if (pose != CameraPose::default() || self.gap.is_some())
            && let Some((_, score)) = found
            && score >= 0.4
            && score < opt.minimum
            && let Some(context) = &mut self.context
        {
            for dx in -1..=1 {
                for dy in -1..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let offset = Point {
                        x: prediction.x + f64::from(dx),
                        y: prediction.y + f64::from(dy),
                    };
                    if let Some((p, s)) = context.locate(image, offset, opt)
                        && (p.x - prediction.x).abs().max((p.y - prediction.y).abs())
                            <= f64::from(opt.search)
                        && s > found.unwrap().1
                    {
                        found = Some((p, s));
                    }
                }
            }
        }
        // A smeared lookalike can already pass the normal RGB/exposure
        // search. Once motion is established, reject implausible jumps
        // before trying a blur match near the prediction. Allow a full
        // elastic reversal, and leave launches from rest unconstrained.
        if self.gap.is_none() && self.accepted.len() >= 2 {
            let prior = pose.to_image(self.last);
            let travel = (prediction.x - prior.x).hypot(prediction.y - prior.y);
            let scale = self.context.as_ref().map_or(1, |c| c.scale) as f64;
            let diameter = 2. * f64::from(opt.radius) * scale;
            if travel >= 1. {
                let reach = diameter.max(2.25 * travel);
                found =
                    found.filter(|(p, _)| (p.x - prediction.x).hypot(p.y - prediction.y) <= reach);
            }
        }
        if found.is_none_or(|(_, s)| s < opt.minimum)
            && let Some(seed) = &self.blur
            && let Some(hit) = seed.locate(image, self.last_pixel, prediction, opt)
        {
            found = Some(hit);
        }
        let reliable = found.filter(|(p, s)| {
            if *s < opt.minimum {
                return false;
            }
            let Some(gap) = &self.gap else { return true };
            // Search the entire window for competing matches. Only accept a
            // return near the extrapolated path, tighter on confirmation.
            let room = if gap.pending.is_some() { 1.0 } else { 1.5 };
            let gate = (room * f64::from(opt.radius))
                .max(3.)
                .min(f64::from(opt.search));
            (p.x - prediction.x).hypot(p.y - prediction.y) <= gate
        });
        let Some(hit) = reliable else {
            self.miss(frame, dt, found.map_or(0., |(_, score)| score));
            return None;
        };
        Some(hit)
    }

    fn miss(&mut self, frame: usize, dt: f64, score: f64) {
        let gap = self.gap.get_or_insert(Gap {
            first: frame,
            score,
            missed: 0,
            elapsed: 0.,
            pending: None,
        });
        if gap.pending.take().is_some() {
            // A one-frame lookalike never becomes an accepted observation.
            gap.missed += 1;
        }
        gap.missed += 1;
        gap.elapsed += dt;
        if gap.missed > self.opt.max_gap {
            self.finish(Stop::Complete);
        }
    }

    fn finish(&mut self, fallback: Stop) {
        self.stop = Some(self.gap.take().map_or(fallback, |g| Stop::Lost {
            frame: g.first,
            score: g.score,
        }));
    }

    fn accept(&mut self, mark: Mark, score: f64, dt: f64, pose: CameraPose) {
        let p = pose.to_reference(mark.pixel);
        if let Some(gap) = self.gap.as_mut() {
            let Some((first, quality, previous)) = gap.pending.take() else {
                gap.pending = Some((mark, score, p));
                gap.elapsed += dt;
                return;
            };
            self.reacquired.push(Reacquisition {
                lost_at: gap.first,
                resumed_at: first.frame,
            });
            self.accepted.push((first, quality));
            self.last = previous;
            self.gap = None;
        }
        self.accepted.push((mark, score));
        self.last_pixel = mark.pixel;
        self.velocity = Point {
            x: (p.x - self.last.x) / dt,
            y: (p.y - self.last.y) / dt,
        };
        self.last = p;
    }
}

const MAX_MARKERS: usize = 16;

#[cfg(target_os = "macos")]
impl crate::Document {
    /// Stop before a manual point or unresolved loss. Commit accepted marks
    /// in one edit. Cancellation or a decoder error leaves the track unchanged.
    pub fn track_forward(
        &mut self,
        opt: TrackingOptions,
        cancelled: impl FnMut() -> bool,
    ) -> Result<Run> {
        Ok(self.track_many(&[opt], cancelled)?.remove(0).run)
    }

    /// Track distinct markers from a shared displayed frame. A loss stops
    /// only that track. Undo, cancellation and decoder errors cover the batch.
    pub fn track_many(
        &mut self,
        options: &[TrackingOptions],
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<Vec<ObjectRun>> {
        let abort = || {
            options
                .iter()
                .map(|o| ObjectRun {
                    track: o.track,
                    run: Run {
                        accepted: 0,
                        stop: Stop::Cancelled,
                        reacquired: vec![],
                    },
                })
                .collect()
        };

        let start = options
            .first()
            .ok_or(Error::Invalid("select between 1 and 16 tracks"))?
            .start;
        if start >= self.session.experiment().media.timestamps.len() {
            return Err(Error::Invalid("start frame outside video"));
        }
        let reader = self.reader.as_mut().ok_or(Error::Offline)?;
        let mut pass = TrackingPass::new(&self.session, options, reader.frame(start)?.bgra)?;
        while let Some(frame) = pass.next_frame() {
            if cancelled() {
                return Ok(abort());
            }
            pass.push(&self.session, frame, reader.frame(frame)?.bgra)?;
        }
        if cancelled() {
            return Ok(abort());
        }
        pass.commit(&mut self.session)
    }
}

/// Incremental matcher shared by native decoders and WebCodecs. Drop to cancel.
/// Only commit writes observations to the experiment.
pub struct TrackingPass {
    markers: Vec<Marker>,
    next: Option<usize>,
    time: f64,
    revision: u64,
    size: (u32, u32),
}
impl TrackingPass {
    pub fn new(session: &Session, options: &[TrackingOptions], image: &[u8]) -> Result<Self> {
        if options.is_empty() || options.len() > MAX_MARKERS {
            return Err(Error::Invalid("select between 1 and 16 tracks"));
        }
        let start = options[0].start;
        let e = session.experiment();
        crate::check_pixels(&e.media, image)?;
        let clip = e.clip;
        let start_pose = session.camera_pose(start).ok_or(Error::Invalid(
            "choose a frame with a reliable camera transform",
        ))?;
        let full = (e.media.width as usize, e.media.height as usize);
        let mut initial = Vec::with_capacity(options.len());
        for (i, &opt) in options.iter().enumerate() {
            if !(2..=48).contains(&opt.radius)
                || !(2..=MAX_SEARCH).contains(&opt.search)
                || !(0.01..=1.).contains(&opt.minimum)
                || opt.max_gap > 15
                || opt.end <= start
            {
                return Err(Error::Invalid(
                    "invalid tracking interval, template, search radius, threshold or maximum gap (0–15)",
                ));
            }
            if opt.start != start || !clip.includes(start) || opt.end > clip.end {
                return Err(Error::Invalid(
                    "select one included start and ends inside the clip",
                ));
            }
            if options[..i].iter().any(|prev| prev.track == opt.track) {
                return Err(Error::Invalid("select each track only once"));
            }
            let track = session.track(opt.track)?;
            let last = track
                .pixel(start)
                .ok_or(Error::Invalid("mark the starting frame first"))?;
            let velocity =
                initial_velocity(session, opt.track, start, start_pose.to_reference(last))?;
            initial.push((opt, last, velocity));
        }
        let mut markers = initial
            .into_iter()
            .map(|(opt, p, v)| Marker::new(opt, image, full, p, v))
            .collect::<Result<Vec<_>>>()?;
        for marker in &mut markers {
            marker.last = start_pose.to_reference(marker.last);
        }

        Ok(Self {
            markers,
            next: clip.next(start),
            time: session.time_at(start)?,
            revision: session.history().revision,
            size: (e.media.width, e.media.height),
        })
    }
    pub fn next_frame(&self) -> Option<usize> {
        self.next
    }
    /// Full-resolution squares needed for the next search (x, y, side).
    /// A host may update just these pixels in a frame-sized scratch buffer.
    /// None means use the entire frame, including for small or crowded images.
    pub fn search_windows(&self, session: &Session) -> Option<Vec<[usize; 3]>> {
        let frame = self.next?;
        let pose = session.camera_pose(frame)?;
        let dt = session.time_at(frame).ok()? - self.time;
        let (w, h) = (self.size.0 as usize, self.size.1 as usize);
        let mut windows = Vec::new();
        let mut rows = 0;
        let mut columns = 0;
        for marker in self.markers.iter().filter(|m| m.stop.is_none()) {
            let p = marker.prediction(dt, pose);
            if !p.x.is_finite() || !p.y.is_finite() {
                return None;
            }
            // Include the entire search, scaled blur template, pooled pixel
            // footprint and the +/-1 alignment retries. Pooling shifts inward
            // at image edges, so shift the whole square instead of clipping.
            let scale = marker.context.as_ref().map_or(1, |c| c.scale);
            let pad = marker.opt.search as usize + marker.opt.radius as usize * scale + scale + 2;
            let side = 2 * pad + 1;
            if side > w.min(h) {
                return None;
            }
            let start =
                |v: f64, edge: usize| (v.round() as usize).saturating_sub(pad).min(edge - side);
            windows.push([start(p.x, w), start(p.y, h), side]);
            rows += side;
            columns = columns.max(side);
        }
        (!windows.is_empty() && rows <= 4096 && rows * columns < w * h / 2).then_some(windows)
    }

    pub fn push(&mut self, session: &Session, frame: usize, image: &[u8]) -> Result<()> {
        let e = session.experiment();
        if self.next != Some(frame)
            || session.history().revision != self.revision
            || self.size != (e.media.width, e.media.height)
        {
            return Err(Error::Invalid("stale tracking frame"));
        }
        crate::check_pixels(&e.media, image)?;
        let markers = &mut self.markers;
        let count = markers.len();
        let next_time = session.time_at(frame)?;
        let dt = next_time - self.time;
        let pose = session.camera_pose(frame);
        let mut positions = [None; MAX_MARKERS];
        for (i, m) in markers.iter_mut().enumerate() {
            positions[i] = session.track(m.opt.track)?.pixel(frame);
            if m.stop.is_some() {
                continue;
            }
            if frame > m.opt.end {
                m.finish(Stop::Complete);
            } else if positions[i].is_some() {
                m.finish(Stop::Existing { frame });
            }
        }
        if markers.iter().all(|m| m.stop.is_some()) {
            self.next = None;
            return Ok(());
        }
        let mut scores = [0.; MAX_MARKERS];
        for (i, m) in markers.iter_mut().enumerate() {
            if m.stop.is_none()
                && let Some((pixel, score)) = m.locate(image, dt, frame, pose)
            {
                positions[i] = Some(pixel);
                scores[i] = score;
            }
        }
        // Evaluate all candidates before committing any. Two searches
        // converging on one pixel must never silently duplicate a cart.
        for (i, m) in markers.iter_mut().enumerate() {
            if m.stop.is_some() {
                continue;
            }
            let Some(pixel) = positions[i] else { continue };
            if positions[..count].iter().enumerate().any(|(j, other)| {
                i != j && other.is_some_and(|p| (p.x - pixel.x).hypot(p.y - pixel.y) <= 1.)
            }) {
                m.stop = Some(Stop::Conflict { frame });
                continue;
            }
            m.accept(
                Mark { frame, pixel },
                scores[i],
                dt,
                pose.expect("matched a registered frame"),
            );
        }

        self.time = next_time;
        self.next = e.clip.next(frame).filter(|next| {
            markers
                .iter()
                .any(|m| m.stop.is_none() && *next <= m.opt.end)
        });
        Ok(())
    }
    pub fn commit(self, session: &mut Session) -> Result<Vec<ObjectRun>> {
        if self.next.is_some() || session.history().revision != self.revision {
            return Err(Error::Invalid("incomplete or stale tracking pass"));
        }
        let mut markers = self.markers;
        for m in &mut markers {
            if m.stop.is_none() {
                m.finish(Stop::Complete);
            }
        }
        session
            .place_automatic_batch(markers.iter().map(|m| (m.opt.track, m.accepted.as_slice())))?;
        Ok(markers
            .into_iter()
            .map(|m| ObjectRun {
                track: m.opt.track,
                run: Run {
                    accepted: m.accepted.len(),
                    stop: m.stop.unwrap_or(Stop::Complete),
                    reacquired: m.reacquired,
                },
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn dots(xs: &[usize]) -> Vec<u8> {
        let mut image = vec![0; 4 * 80 * 40];
        for &x in xs {
            for y in 18..23 {
                for i in x - 2..=x + 2 {
                    image[(y * 80 + i) * 4 + 1] = 255;
                }
            }
        }
        image
    }

    #[test]
    fn moving_windows_match_full_frames_near_an_edge_and_across_a_gap() {
        use tracker_engine::{Media, Timestamp};
        const W: usize = 2560;
        const H: usize = 192;
        let mut session = Session::new(Media {
            width: W as u32,
            height: H as u32,
            timestamps: (0..8).map(|ticks| Timestamp { ticks, scale: 30 }).collect(),
        })
        .unwrap();
        session
            .place_many(
                1,
                &[Mark {
                    frame: 0,
                    pixel: Point { x: 20., y: 96. },
                }],
            )
            .unwrap();
        let render = |frame: usize| {
            let mut pixels = vec![0; W * H * 4];
            if frame != 3 {
                for y in 91..102 {
                    for x in 15..26 {
                        pixels[4 * (W * y + x + frame * 12) + 1] = 255;
                    }
                }
            }
            pixels
        };
        let options = [TrackingOptions {
            track: 1,
            start: 0,
            end: 7,
            radius: 7,
            search: 24,
            minimum: 0.6,
            max_gap: 5,
        }];
        let mut full = TrackingPass::new(&session, &options, &render(0)).unwrap();
        let mut partial = TrackingPass::new(&session, &options, &render(0)).unwrap();
        assert!(partial.markers[0].context.is_some());
        for frame in 1..=7 {
            let image = render(frame);
            let [x, y, side] = partial.search_windows(&session).unwrap()[0];
            if frame == 1 {
                assert_eq!(x, 0);
            }
            if frame == 7 {
                assert!(x > 0);
            }
            let mut scratch = vec![177; image.len()];
            for row in y..y + side {
                let offset = 4 * (row * W + x);
                let range = offset..offset + 4 * side;
                scratch[range.clone()].copy_from_slice(&image[range]);
            }
            full.push(&session, frame, &image).unwrap();
            partial.push(&session, frame, &scratch).unwrap();
            assert_eq!(full.markers[0].accepted, partial.markers[0].accepted);
        }
        assert_eq!(partial.commit(&mut session).unwrap()[0].run.accepted, 6);
    }

    #[test]
    fn streamed_marks_are_atomic_and_reject_wrong_frames() {
        use tracker_engine::{Edit, Media, Timestamp};
        let mut session = Session::new(Media {
            width: 80,
            height: 40,
            timestamps: (0..3).map(|ticks| Timestamp { ticks, scale: 30 }).collect(),
        })
        .unwrap();
        session
            .place_many(
                1,
                &[Mark {
                    frame: 0,
                    pixel: Point { x: 20., y: 20. },
                }],
            )
            .unwrap();
        let opts = [TrackingOptions {
            track: 1,
            start: 0,
            end: 2,
            radius: 6,
            search: 8,
            minimum: 0.6,
            max_gap: 5,
        }];
        let mut pass = TrackingPass::new(&session, &opts, &dots(&[20])).unwrap();
        assert!(pass.push(&session, 2, &dots(&[24])).is_err());
        assert!(pass.push(&session, 1, &[0; 4]).is_err());
        pass.push(&session, 1, &dots(&[22])).unwrap();
        assert!(pass.commit(&mut session).is_err());
        assert_eq!(session.track(1).unwrap().marks.len(), 1);
        let mut pass = TrackingPass::new(&session, &opts, &dots(&[20])).unwrap();
        pass.push(&session, 1, &dots(&[22])).unwrap();
        pass.push(&session, 2, &dots(&[24])).unwrap();
        assert_eq!(pass.commit(&mut session).unwrap()[0].run.accepted, 2);
        session.edit(Edit::Undo).unwrap();
        assert_eq!(session.track(1).unwrap().marks.len(), 1);
    }

    #[test]
    fn adjacent_manual_marks_predict_motion_across_a_speed_change() {
        use tracker_engine::{Edit, Media, Session, Timestamp};
        let mut session = Session::new(Media {
            width: 80,
            height: 40,
            timestamps: [0, 1, 2, 6, 10]
                .into_iter()
                .map(|ticks| Timestamp { ticks, scale: 120 })
                .collect(),
        })
        .unwrap();
        let first = Mark {
            frame: 1,
            pixel: Point { x: 20., y: 20. },
        };
        let last = Point { x: 25., y: 20. };
        session
            .place_many(
                1,
                &[
                    first,
                    Mark {
                        frame: 2,
                        pixel: last,
                    },
                ],
            )
            .unwrap();
        let opt = TrackingOptions {
            track: 1,
            start: 2,
            end: 3,
            radius: 6,
            search: 5,
            minimum: 0.6,
            max_gap: 5,
        };
        let velocity = initial_velocity(&session, 1, 2, last).unwrap();
        let mut marker = Marker::new(opt, &dots(&[25]), (80, 40), last, velocity).unwrap();
        // Frame 3 takes four times as long. The target has moved 20 px,
        // well outside a 5 px search around either the seed or x = 30.
        let dt = session.time_at(3).unwrap() - session.time_at(2).unwrap();
        let (pixel, _) = marker
            .locate(&dots(&[45]), dt, 3, Some(CameraPose::default()))
            .unwrap();
        assert_eq!(pixel, Point { x: 45., y: 20. });

        let zero = Point { x: 0., y: 0. };
        session.edit(Edit::Erase { track: 1, frame: 1 }).unwrap();
        assert_eq!(initial_velocity(&session, 1, 2, last).unwrap(), zero);
        session.place_automatic(1, &[(first, 0.9)]).unwrap();
        assert_eq!(initial_velocity(&session, 1, 2, last).unwrap(), zero);
    }

    fn moving_marker(max_gap: usize) -> Marker {
        let opt = TrackingOptions {
            track: 1,
            start: 0,
            end: 15,
            radius: 5,
            search: 15,
            minimum: 0.6,
            max_gap,
        };
        Marker::new(
            opt,
            &dots(&[20]),
            (80, 40),
            Point { x: 20., y: 20. },
            Point { x: 2., y: 0. },
        )
        .unwrap()
    }

    fn step(m: &mut Marker, frame: usize, xs: &[usize], dt: f64) {
        let pose = CameraPose::default();
        if let Some((pixel, score)) = m.locate(&dots(xs), dt, frame, Some(pose)) {
            m.accept(Mark { frame, pixel }, score, dt, pose);
        }
    }

    #[test]
    fn recover_with_real_elapsed_time_but_never_record_occluded_steps() {
        let mut m = moving_marker(2);
        step(&mut m, 1, &[], 1.);
        step(&mut m, 2, &[], 4.);
        step(&mut m, 3, &[38], 4.);
        assert!(m.accepted.is_empty());
        step(&mut m, 4, &[40], 1.);
        assert_eq!(m.accepted.len(), 2);
        assert_eq!(m.accepted[0].0.frame, 3);
        assert_eq!(m.accepted[1].0.frame, 4);
        assert_eq!(m.velocity, Point { x: 2., y: 0. });
        assert_eq!(
            m.reacquired,
            [Reacquisition {
                lost_at: 1,
                resumed_at: 3
            }]
        );
    }

    #[test]
    fn refuse_transient_distant_ambiguous_and_unconfirmed_returns() {
        let mut m = moving_marker(4);
        step(&mut m, 1, &[], 1.);
        step(&mut m, 2, &[35], 1.); // good template, wrong trajectory
        step(&mut m, 3, &[26], 1.); // plausible single-frame lookalike
        step(&mut m, 4, &[24, 32], 1.); // tied candidates
        assert!(m.accepted.is_empty() && m.reacquired.is_empty());
        step(&mut m, 5, &[], 1.);
        assert!(matches!(m.stop, Some(Stop::Lost { frame: 1, .. })));
        let mut m = moving_marker(3);
        step(&mut m, 1, &[], 1.);
        step(&mut m, 2, &[24], 1.);
        m.finish(Stop::Complete);
        assert!(m.accepted.is_empty());
        assert!(matches!(m.stop, Some(Stop::Lost { frame: 1, .. })));
        let mut m = moving_marker(0);
        step(&mut m, 1, &[], 1.);
        assert!(matches!(m.stop, Some(Stop::Lost { frame: 1, .. })));
    }

    #[test]
    fn find_or_stop_on_occlusion_or_tie() {
        let p = Point { x: 20., y: 20. };
        let t = Template::new(&dots(&[20]), 80, 40, p, 6).unwrap();
        let (center, score) = t.locate(&dots(&[30]), p, 24, 0.6).unwrap();
        assert_eq!(center, Point { x: 30., y: 20. });
        assert_eq!(score, 1.);
        assert!(t.locate(&dots(&[10, 30]), p, 24, 0.6).is_none());
        assert!(t.locate(&dots(&[]), p, 24, 0.6).is_none());
        assert!(Template::new(&dots(&[]), 80, 40, p, 6).is_err());
    }

    #[test]
    fn pooled_search_tracks_the_outline_of_a_large_marker() {
        let opts = TrackingOptions {
            track: 1,
            start: 0,
            end: 10,
            radius: 7,
            search: 48,
            minimum: 0.6,
            max_gap: 5,
        };
        let size = (3840, 180);
        let point = Point {
            x: 500.25,
            y: 90.25,
        };
        let picture = |xs: &[usize]| {
            let mut img = vec![62; 4 * size.0 * size.1];
            for &cx in xs {
                for y in 78..=102usize {
                    for x in cx - 18..=cx + 18 {
                        if y.abs_diff(90) >= 9 || x.abs_diff(cx) >= 12 {
                            let i = (y * size.0 + x) * 4;
                            img[i..i + 3].copy_from_slice(&[130, 158, 82]);
                        }
                    }
                }
            }
            img
        };
        let start = picture(&[500]);
        assert!(Template::new(&start, size.0, size.1, point, 7).is_err());
        let mut tracker = Context::new(&start, size, point, opts).unwrap();
        let (pos, score) = tracker.locate(&picture(&[524]), point, opts).unwrap();
        assert!((pos.x - 524.25).abs() < 0.1 && (pos.y - 90.25).abs() < 0.1);
        assert!(score > 0.99);
        // No fabricated points outside the search radius, across an
        // occlusion, or if two identical outlines have the same score.
        for image in [picture(&[596]), picture(&[]), picture(&[470, 530])] {
            assert!(
                tracker
                    .locate(&image, point, opts)
                    .is_none_or(|(_, s)| s < opts.minimum)
            );
        }
    }

    #[test]
    fn a_small_search_can_still_find_a_large_template() {
        let p = Point { x: 20., y: 20. };
        let t = Template::new(&dots(&[20]), 80, 40, p, 10).unwrap();
        assert_eq!(
            t.locate(&dots(&[22]), p, 2, 0.8),
            Some((Point { x: 22., y: 20. }, 1.))
        );
        assert!(t.locate(&dots(&[]), p, 2, 0.8).is_none());
    }

    #[test]
    fn exposure_retry_corrects_lighting_without_mistaking_color_or_noise() {
        let p = Point { x: 20., y: 20. };
        let t = Template::new(&dots(&[20]), 80, 40, p, 6).unwrap();
        let expose = |xs: &[usize], strength: u8, channel: usize| {
            let mut img = dots(xs);
            for rgb in img.as_chunks_mut::<4>().0 {
                let color = if rgb[1] != 0 { strength } else { 0 };
                rgb[..3].fill(83);
                rgb[channel] += color;
            }
            img
        };
        let lit = expose(&[31], 140, 1);
        assert!(
            t.search(p, 24, |x, y, cap| t.cost(&lit, x, y, cap))
                .is_none()
        );
        let (mark, score) = t.locate(&lit, p, 24, 0.8).unwrap();
        assert!((mark.x - 31.).abs() < 0.01 && (mark.y - 20.).abs() < 0.01);
        assert!(score > 0.99);
        for frame in [
            expose(&[12, 30], 140, 1),
            expose(&[31], 140, 2),
            expose(&[31], 6, 1),
            expose(&[], 140, 1),
        ] {
            assert!(t.locate(&frame, p, 24, 0.6).is_none_or(|(_, s)| s < 0.6));
        }
    }

    #[test]
    fn motion_blur_and_brightness_shift_preserve_center() {
        let p = Point { x: 20., y: 20. };
        let t = Template::new(&dots(&[20]), 80, 40, p, 6).unwrap();
        let dot = dots(&[33]);
        let mut blurred = vec![60; dot.len()];
        for i in 4..dot.len() - 4 {
            blurred[i] +=
                ((u16::from(dot[i - 4]) + u16::from(dot[i]) + u16::from(dot[i + 4])) / 4) as u8;
        }
        let (mark, score) = t.locate(&blurred, p, 24, 0.75).unwrap();
        assert!((mark.x - 33.).abs() < 0.05 && (mark.y - 20.).abs() < 0.05);
        assert!(score > 0.75);
    }

    fn horizontal_streak(xs: &[usize]) -> Vec<u8> {
        let image = dots(xs);
        let mut blurred = vec![0; image.len()];
        for y in 0..40 {
            for x in 5..75 {
                let i = 4 * (80 * y + x) + 1;
                let sum: usize = (0..11).map(|k| image[i + 4 * k - 20] as usize).sum();
                blurred[i] = ((sum + 5) / 11) as u8;
            }
        }
        blurred
    }

    #[test]
    fn retry_blurred_frames_then_return_to_the_sharp_seed() {
        let mut m = moving_marker(0);
        let pose = CameraPose::default();
        let streak = horizontal_streak(&[22]);
        let sharp = m.seed.as_ref().unwrap();
        assert!(
            sharp
                .locate(&streak, m.predict(1.), 15, 0.6)
                .is_none_or(|(_, s)| s < 0.6)
        );
        for frame in 1..=8 {
            let x = 20 + 2 * frame;
            let image = horizontal_streak(&[x]);
            let (pixel, score) = m.locate(&image, 1., frame, Some(pose)).unwrap();
            assert!((pixel.x - x as f64).abs() < 0.05 && score > 0.99);
            m.accept(Mark { frame, pixel }, score, 1., pose);
        }
        step(&mut m, 9, &[38], 1.);
        assert_eq!(m.accepted.len(), 9);
        assert_eq!(m.accepted[8].1, 1.);
        assert!(m.reacquired.is_empty());
    }

    #[test]
    fn reject_blurred_lookalikes_and_missing_targets() {
        for xs in [&[22, 36][..], &[34], &[]] {
            let mut m = moving_marker(0);
            assert!(
                m.locate(&horizontal_streak(xs), 1., 1, Some(CameraPose::default()))
                    .is_none()
            );
            assert!(matches!(m.stop, Some(Stop::Lost { frame: 1, .. })));
        }
        let mut m = moving_marker(0);
        m.velocity.x = 0.;
        assert!(
            m.locate(
                &horizontal_streak(&[20]),
                1.,
                1,
                Some(CameraPose::default())
            )
            .is_none()
        );
    }

    #[test]
    fn a_strong_distant_match_cannot_steal_an_established_track() {
        let mut m = moving_marker(2);
        step(&mut m, 1, &[22], 1.);
        step(&mut m, 2, &[24], 1.);
        step(&mut m, 3, &[40], 1.); // still inside the search box
        step(&mut m, 4, &[28], 1.);
        step(&mut m, 5, &[30], 1.);
        assert_eq!(
            m.accepted.iter().map(|(p, _)| p.frame).collect::<Vec<_>>(),
            [1, 2, 4, 5]
        );
        assert_eq!(m.reacquired[0].resumed_at, 4);
    }

    #[test]
    fn a_fast_elastic_reversal_remains_in_reach() {
        let mut m = moving_marker(0);
        step(&mut m, 1, &[27], 1.);
        step(&mut m, 2, &[34], 1.);
        step(&mut m, 3, &[27], 1.);
        assert_eq!(m.accepted.len(), 3);
        assert_eq!(m.velocity.x, -7.);
    }
}
