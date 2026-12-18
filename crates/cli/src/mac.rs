use super::*;
use std::hash::{DefaultHasher, Hasher};
use std::io::{self, IsTerminal, Write};
use std::time::Instant;
use tracker_engine::Project;
use tracker_video_macos::Reader;

const BUDGET: usize = 96 * 1024 * 1024;

/// Repeat the 120-step sequence from the Xuggle reference probe. This is a
/// reader benchmark. Neither rendering nor copies into the WebView are timed.
pub fn bench(
    path: &Path,
    stride: usize,
    size: Option<tracker_lab::PreviewSize>,
) -> Result<(), Box<dyn Error>> {
    if stride == 0 {
        return Err("stride must be positive".into());
    }
    let start = Instant::now();
    if let Some(size) = size {
        let mut doc = Document::from_video(path)?;
        return time_steps(
            start,
            doc.session.experiment().media.timestamps.len(),
            stride,
            |index| {
                let mut packet = vec![0; 20];
                doc.write_preview(index, size, &mut packet)?;
                std::hint::black_box(&packet);
                Ok(())
            },
        );
    }
    let mut video = Reader::open(path, BUDGET)?;
    time_steps(start, video.media().timestamps.len(), stride, |index| {
        std::hint::black_box(video.frame(index)?.bgra[0]);
        Ok(())
    })
}

fn time_steps(
    start: Instant,
    frames: usize,
    stride: usize,
    mut request: impl FnMut(usize) -> Result<(), Box<dyn Error>>,
) -> Result<(), Box<dyn Error>> {
    let n = 120.min((frames - 1) / stride);
    if n == 0 {
        return Err("at least two selected frames required".into());
    }
    request(0)?;
    println!(
        "Open through frame zero {:.3} ms",
        start.elapsed().as_secs_f64() * 1000.
    );
    for reverse in [false, true] {
        let mut times = Vec::with_capacity(n);
        for i in 0..n {
            let index = if reverse { n - 1 - i } else { i + 1 };
            let t = Instant::now();
            request(index * stride)?;
            times.push(t.elapsed());
        }
        times.sort_unstable();
        println!(
            "{} {n} requests, mean {:.3} ms, median {:.6} ms, p95 {:.3} ms, max {:.3} ms",
            if reverse { "Backward" } else { "Forward" },
            times.iter().map(|t| t.as_secs_f64()).sum::<f64>() * 1000. / n as f64,
            times[n / 2].as_secs_f64() * 1000.,
            times[(n * 95).div_ceil(100) - 1].as_secs_f64() * 1000.,
            times[n - 1].as_secs_f64() * 1000.
        );
    }
    Ok(())
}

pub fn new_project(path: &Path) -> Result<(), Box<dyn Error>> {
    let video = Reader::open(path, BUDGET)?;
    let project = Project::new(video.media().clone())?;
    println!("{}", serde_json::to_string_pretty(&project)?);
    Ok(())
}

pub fn frame(path: &Path, index: usize) -> Result<(), Box<dyn Error>> {
    if io::stdout().is_terminal() {
        return Err("redirect frame output to a BGRA file".into());
    }
    let mut video = Reader::open(path, BUDGET)?;
    io::stdout().lock().write_all(video.frame(index)?.bgra)?;
    Ok(())
}

fn hash(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    hasher.write(bytes);
    hasher.finish()
}

/// Exercise both cache hits and independent cold seeks. Compare the full pixel
/// buffer hash against sequential decode rather than trusting only timestamps.
pub fn verify(path: &Path) -> Result<(), Box<dyn Error>> {
    let start = Instant::now();
    let mut video = Reader::open(path, BUDGET)?;
    let open_ms = start.elapsed().as_secs_f64() * 1000.;
    let media = video.media();
    let (width, height, n) = (media.width, media.height, media.timestamps.len());
    let mut hashes = Vec::with_capacity(n);
    let edge = width.max(height);
    let (pw, ph) = ((width * 960 / edge).max(1), (height * 960 / edge).max(1));
    let mut previews = Vec::new();
    let mut sampled = Vec::new();
    for index in 0..n {
        let f = video.frame(index)?;
        hashes.push(hash(f.bgra));
        if edge > 960 {
            // Independent reference from full pixels, before any cache switches.
            sampled.clear();
            for y in 0..ph {
                let row = ((y as f64 + 0.5) * height as f64 / ph as f64) as usize;
                for x in 0..pw {
                    let col = ((x as f64 + 0.5) * width as f64 / pw as f64) as usize;
                    let i = 4 * (row * width as usize + col);
                    sampled.extend_from_slice(&f.bgra[i..i + 4]);
                }
            }
            previews.push(hash(&sampled));
        }
    }
    let cached = video.cached_frames();
    for index in (0..n).rev() {
        if hash(video.frame(index)?.bgra) != hashes[index] {
            return Err(format!("cache mismatch at {index}").into());
        }
    }
    if video.frame(n).is_ok() {
        return Err("out of range frame accepted".into());
    }
    // Include a nonzero stride phase and reverse cache refills.
    for index in (1..n).step_by(4).rev() {
        if hash(video.frame(index)?.bgra) != hashes[index] {
            return Err(format!("reverse stride mismatch at {index}").into());
        }
    }
    if !previews.is_empty() {
        for index in (0..n).chain((0..n).rev()) {
            let f = video.proxy(index)?;
            if (f.width, f.height) != (pw, ph) || hash(f.bgra) != previews[index] {
                return Err(format!("proxy pixel mismatch at {index}").into());
            }
        }
        // Pause both on the most recently decoded frame and on a cache hit.
        for index in [n / 2, n.saturating_sub(2), n / 2] {
            video.proxy(index)?;
            video.proxy((index + 1).min(n - 1))?;
            video.proxy(index)?;
            let full = video.frame(index)?;
            if (full.width, full.height) != (width, height) || hash(full.bgra) != hashes[index] {
                return Err(format!("wrong measurement frame after preview at {index}").into());
            }
        }
    }
    drop(video);
    let mut cold = Reader::open(path, 0)?;
    for index in [n - 1, 0, n / 2, n / 3, n.saturating_sub(2), 0] {
        if hash(cold.frame(index)?.bgra) != hashes[index] {
            return Err(format!("seek mismatch at {index}").into());
        }
    }
    // Check skipped samples across keyframe boundaries with an empty cache.
    for stride in [2, 4, 8] {
        for index in (0..n).step_by(stride) {
            if hash(cold.frame(index)?.bgra) != hashes[index] {
                return Err(format!("stride {stride} mismatch at {index}").into());
            }
        }
    }
    let last = cold.media().timestamps[n - 1];
    println!(
        "{}  {width}x{height}  {n} frames  last PTS {}/{}  index {open_ms:.2} ms  {cached} cached  seeks OK",
        path.display(),
        last.ticks,
        last.scale
    );
    Ok(())
}
