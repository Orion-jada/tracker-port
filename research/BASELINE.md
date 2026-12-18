# Tracker on Apple Silicon · reference measurements

15 December 2026 · macOS 27.2.1 · arm64 host · installed Tracker 6.3.5

Two things deserve independent tests. **Can the app show every frame?** And **does a set of marks produce the expected physics?** The original Java measurements below exclude the Swing window, painting, user input and project-loading UI because GUI automation timed out. The [Rust follow-up](#rust-follow-up) measures the first Mac reader separately.

## Video reader

I called the installed Xuggle reader directly from the bundled x86_64 runtime. The application launcher, JVM library and bundled Xuggle dynamic library target Intel. I compared its raw MP4 frame counts with a separate arm64 AVFoundation reader and FFmpeg 8.1's `ffprobe -count_frames`.

| H.264 input | Xuggle raw reader | AVFoundation | ffprobe | Last presentation time from AVFoundation |
| --- | ---: | ---: | ---: | ---: |
| [BallToss.trz](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/examples/BallToss.trz), embedded 640 × 480 MP4 | 11 | 13 | 13 | 0.792 s |
| Generated 1920 × 1080, 60 fps, 5 s | 298 | 300 | 300 | 4.983333 s |

For each clip, Xuggle logged two initially incomplete packets. The current [Xuggle loader](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/media/xuggle/XuggleVideo.java#L244-L289) subtracts that count, and also has a path for saved timing metadata. Its [packet loop](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/media/xuggle/XuggleVideo.java#L313-L380) and [frame lookup](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/media/xuggle/XuggleVideo.java#L926-L933) are worth reading together. I opened standalone videos with no project metadata in this probe. A saved project can supply extra information, so the numbers do not establish what a student sees in every project or which images are absent. Neither result applies to the newer JavaCV path.

AVFoundation read decoded BGRA sample buffers to completion. Both sequences started at zero, increased strictly, and matched expected presentation times within 1 µs. This tests sequential decoding on these files only. It leaves random access, orientation, HDR, variable timing and actual phone footage untested.

### Stepping latency

For each run I opened the generated clip using `XuggleVideo(path, null)` with incremental loading off, requested frames 1 through 120, then 119 back through 0. I used a monotonic timer around `setFrameNumber`, `getImage`, a frame-number check and one pixel read. The three runs shared a process, after the smaller sample. The reader returned the requested indices, which alone cannot prove pixel identity. Percentiles use the 120 timings per direction per run. All times are milliseconds.

| Run | Reader open | Forward median¹ | Forward p95 | Backward median¹ | Backward p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 926.78 | 5.89 | 11.47 | 189.73 | 319.70 |
| 2 | 923.93 | 5.57 | 11.63 | 184.80 | 332.77 |
| 3 | 919.13 | 5.68 | 17.77 | 180.41 | 336.76 |

¹ Upper middle sample. The p95 is the 114th sorted sample. The test traverses a long keyframe interval. Compression settings, CPU load and access pattern matter. This is a good test of undoing a bad mark. It cannot predict a universal speedup or isolate a language or CPU effect.

Recreate the synthetic input with FFmpeg and libx264 in an empty scratch folder.

```sh
ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=60:duration=5 -an \
  -c:v libx264 -crf 21 -pix_fmt yuv420p -g 120 -preset veryfast test60.mp4
ffprobe -v error -select_streams v:0 -count_frames \
  -show_entries stream=nb_read_frames,has_b_frames,nb_frames test60.mp4
```

For a future benchmark, use visible frame IDs or precomputed per-frame fingerprints, test jumps across keyframes, and measure both decode latency and click-to-display latency. Compare with and without caching. Include peak resident memory, open-to-first-frame time and stale frames displayed after fast scrubbing. A good initial target is a **cached backward step visible in under 33 ms at p95** on this machine. That is a proposed goal.

## Physics reference

[ball-toss-reference.csv](ball-toss-reference.csv) contains values computed directly from the installed math classes. It uses Douglas Brown's saved marks in [the upstream BallToss project](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/examples/BallToss.trz). No footage is bundled here.

1. Read `BallToss_BallToss.trk` inside the ZIP. The project declares version 5.1.5. Its video is `videos/BallToss_new_BallToss.mp4`. The clip runs from frame 0 to 12, stride 1, start time zero and saved Δt 66 ms. The ball has mass 0.2 kg. The first two frames have no mark.
2. Use the fixed origin, x/y scale and axis angle stored in the XML. Convert degrees to radians for the coordinate transform. Call the installed JAR's `ImageCoordSystem.imageToWorldX/Y` on the original pixel marks.
3. Call the installed [FirstDerivative](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/cabrillo/tracker/FirstDerivative.java#L78-L104) and [SecondDerivative](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/cabrillo/tracker/SecondDerivative.java#L88-L127) classes with half-window sizes 1 and 2, stride 1, 13 frames and the validity mask. Scale the outputs by dividing by 0.066 s or its square. This follows Tracker's [default settings](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/cabrillo/tracker/PointMass.java#L384-L393) and [time scaling](https://github.com/OpenSourcePhysics/tracker/blob/aead892f8b8aa9a10158aab5aee2f612b79cb365/src/org/opensourcephysics/cabrillo/tracker/PointMass.java#L1451-L1459) for this uniform clip.
4. I independently recomputed the affine transform and centered formulas from the XML. All 54 nonempty position, velocity and acceleration components agreed with the rounded CSV within 5 × 10⁻¹³ in SI units. I also checked timestamps and missing cells. Suggested regression tolerance for this CSV is 10⁻⁸ absolute per component with exact missingness.

The file has 13 timeline rows, 11 marked positions, 9 velocities and 7 accelerations. Missing means unknown. **Frame 2 is a real point at (0, 0)**, which catches software that treats zero as missing. Frame 6 is at 0.396 s and has vertical acceleration −10.08677134 m/s². A separate least-squares fit of y = At² + Bt + C over all 11 marks gives 2A = −10.26901634 m/s². A local estimate and a whole-arc fit answer different questions. Do not tune the imported data to return a textbook value.

For uniform step interval h, calculate each component using these weights.

| Quantity | Weights in time order | Divisor | Required observations |
| --- | --- | --- | --- |
| Velocity | −1, 0, 1 | 2h | Three consecutive sampled positions |
| Acceleration | 2, −1, −2, −1, 2 | 7h² | Five consecutive sampled positions |

In a second test, generate an ideal constant-acceleration trajectory with known coefficients. Verify the derivatives and the fitted acceleration analytically, then vary the time intervals, insert missing marks and rotate the axes. Keep uniform compatibility and irregular-time regression tests separate.

### Provenance

| Input | SHA-256 |
| --- | --- |
| BallToss.trz | `bd3c21fc191c75f0def0cea70005f27e69e70a247e1848ce84be23dcd8c6485d` |
| Embedded MP4 | `3003b24cc84450e460298f78388e85d17225fd5916a46a534c14b10d08426918` |
| Installed tracker.jar | `3b655f4370613afa5c4224c8e2e435d21a1f1fdcc28274937890feb90e1460d0` |

## Rust follow-up

The [numerical input](ball-toss-input.json) contains frame times, calibration and the 11 saved image marks from the project above. Both the native build and the WebAssembly test under Node reproduced all nonempty values within 10⁻⁸ and the missing cells exactly. Both returned −10.269016342920894 m/s² for the whole-arc quadratic fit.

I tested the native arm64 release of the Rust CLI with its AVFoundation bridge on this Mac. The [Mac integration test](../scripts/check-mac.py) checks 300 frames of H.264, 50 frames of 240 fps HEVC, a rotated copy of the HEVC clip and 48 irregularly timed H.264 frames. All 448 timestamps matched ffprobe. Upright pixel orientation matched the expected rotation. The 13-frame ball-toss sample passed a separate seek check. Reverse and cold seeks matched hashes from sequential decoding on all five inputs.

The 1080p60 test below uses the same 120 forward and 120 reverse requests as the earlier Java test. A 96 MiB pixel cache holds 12 frames. While stepping backward the reader refills in short forward batches, so the median is usually a cache hit. The mean and p95 capture the cost of refills. Each timing ends after accessing a pixel. Neither test includes screen presentation.

| Run | Open through frame 0 | Forward mean | Forward p95 | Reverse mean | Reverse p95 | Reverse max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 102.51 ms | 1.25 ms | 4.01 ms | 5.64 ms | 62.81 ms | 88.05 ms |
| 2 | 105.70 ms | 1.22 ms | 3.84 ms | 5.69 ms | 58.54 ms | 88.69 ms |
| 3 | 110.51 ms | 1.15 ms | 3.30 ms | 5.60 ms | 59.92 ms | 86.09 ms |

The improvement includes differences in decoder, cache, frame format and architecture. It cannot isolate the impact of Rust. Refills can still exceed a display interval. Test sustained scrubbing and click-to-display latency in the eventual Mac UI. The test clips do not cover real phone HDR, variable-speed edits or managed Chromebook hardware.

## Assisted tracking

The [version 2 example](ball-toss-tracked.json) uses the original scale, axes, 0.2 kg mass and first marked position at frame 2. I cleared every subsequent mark before tracking the ball in the original embedded MP4. The file contains observations, scores and a fingerprint for the video named `BallToss.mp4`. It contains no footage.

With a template radius of 7 pixels, a search radius of 68 pixels and a minimum score of 0.58, the tracker accepted frames 3–12. The ten new marks differed from the saved reference positions by a mean of 0.408 pixels and a maximum of 0.616 pixels rounded up. The quadratic fit over all eleven marks gave −10.2738 m/s², compared with −10.2690 m/s² for the original marks. This measures agreement with a single annotated example. It does not establish accuracy on other footage.

The independent [synthetic test](../scripts/check-mac.py) renders a white disk at x = 20 + 5n and y = 20 + round(0.1n²) pixels on 24 frames at 30 fps. With 20 pixels per meter and positive y up, the underlying motion has vx = 7.5 m/s and ay = −9 m/s². Starting from the first point, the tracker recovered all 23 additional positions and a fitted ay of −8.9637 m/s². Rendering rounds the disk center to whole pixels before compression. The test also checks momentum and missing values in the exported CSV.

## Stepping through a sampled clip

On the generated 300-frame 1080p60 file, I compared two builds of the CLI with the same reader cache and 74 requests in each direction. The command was `tracker-cli bench test60.mp4 4 proxy`. These times include assembling the 960-pixel RGBA preview. They exclude the WebView and screen presentation.

| Every fourth frame | Forward mean | Forward p95 | Reverse mean | Reverse p95 |
| --- | ---: | ---: | ---: | ---: |
| Reopen decoder on every jump | 47.87 ms | 73.72 ms | 42.50 ms | 71.14 ms |
| Keep decoder for short forward skips and refill sampled frames on reverse steps | 4.36 ms | 4.98 ms | 13.40 ms | 80.86 ms |

Reverse p95 rose in this run. Refilling several sampled frames can still stall a reverse step. This is one before-and-after comparison on one Mac. The seek tests independently check full pixel hashes against a sequential pass at strides 2, 4 and 8, including a reverse stride of 4 from a nonzero starting offset.

## December 16 · 4K phone orientation and preview cache

I used two generated 3840 × 2160, 60 fps HEVC clips with a 90° rotation tag on this Mac. The 36-frame clip uses closed groups of pictures. The 48-frame clip uses open groups and is generated by `python3 scripts/check-mac.py --uhd`. Both use a 12-frame keyframe interval. Each row is one release build run of `tracker-cli bench VIDEO 1 proxy` with 35 or 47 steps in each direction, including the RGBA packet and excluding the WebView. These short runs characterize revisiting recent frames. Longer clips and arbitrary jumps will miss the cache more often.

| Portrait clip and implementation | Forward mean | Reverse mean | Reverse p95 | Reverse max |
| --- | ---: | ---: | ---: | ---: |
| 36 frames, original reader | 7.03 ms | 28.88 ms | 71.31 ms | 73.86 ms |
| 36 frames, accelerated rotation and preview cache | 3.43 ms | 1.26 ms | 0.28 ms | 37.01 ms |
| 48 frames, corrected seeks and accelerated rotation | 3.40 ms | 43.00 ms | 175.86 ms | 189.21 ms |
| 48 frames, same reader with preview cache | 3.47 ms | 1.84 ms | 0.30 ms | 77.28 ms |

The original reader failed a backward seek on the open-group clip. AVFoundation returned frame 36 when the requested frame was 35. The reader now retries a mismatched seek from up to 16 indexed frames earlier and requires an exact timestamp. All full-resolution seeks matched the sequential hashes. Pixel comparisons also covered 90°, 180° and 270° rotations of the small HEVC fixture.

The 96 MiB budget holds three full 4K frames, or one full frame and 32 upright 540 × 960 previews. Switching back to measurement discards the small previews. The verifier compares each preview with the corresponding pixels from an independent full-resolution pass and checks full-frame hashes again after pausing on a cached preview. Cache refills can still exceed one display interval.

## December 16 · Tracking and the built-in lesson

The exposure test changes a dark background to light gray, lowers the contrast of a moving disk and applies a three-pixel horizontal blur before H.264 compression. Tracking stopped on the first hidden frame (14). After a new manual seed at 15 it continued through 19. The maximum sum of absolute x and y errors across visible marks was 0.028 pixels in this generated clip. This test exercises a controlled lighting change and a short gap. Real classroom video can have more severe blur, moving backgrounds and size changes.

In the embedded tutorial, the fitted vertical acceleration over orange ball frames 5–38 was −9.81034 m/s². The spring fit over 0–59 gave 1.25002 Hz. The host test checks both search radii at the bounce, undo, a second track, system center of mass, the interval calculation, and exact frame pixels after save, reopen and recovery. The separate WKWebView check runs all 14 live demos in the built interface.

## December 16 · Real cart footage

I tested two colored markers per clip on four local 3840 × 2160 iPhone exports. Each run started from a single manual mark at frame zero, with template radius 7, search radius 48 and minimum score 0.6. Before the change, none of the eight runs got past frame 10. With the additional pooled template and color comparison, six reached the final frame. The other two stopped as the marker crossed the right edge. The eight runs produced 3,134 automatic marks. These clips informed the implementation, so they are development results. Independent footage is still needed to assess generalization.

An independent check decoded the images with FFmpeg and identified candidate green regions by color and connected-component dimensions. It found one unambiguous region of the expected shape for 2,952 of 3,142 marked positions, including the eight seeds. The median distance from the bounding-box center ranged from 0.91 to 1.86 pixels per track. Lighting can change the measured bounds of a sticker. This is an agreement check with a separate detector, not ground truth.

Three files had distinct sensor intervals near 1/120 s at both ends and 1/30 s throughout the central portion. The estimated measurement spans were 5.066, 5.295 and 4.418 s across presentation spans of 14.400, 15.167 and 12.400 s. The fourth file had a uniform cadence and received no automatic correction. The decoder returned identical full-size pixels after save and relink. Timing tests use a synthetic reference trajectory and known intervals to verify velocity through a speed change. The real videos had no independent physical clock to measure the error of the estimated times.

## December 17 · Two markers per video pass

I replayed the four cart projects above from copies containing only the original manual seeds. All three methods used the same clips, time settings and tracking parameters. The table gives elapsed seconds for all four videos on this Mac, rotating method order between trials. Each timed interval includes release CLI startup, opening and relinking the project, tracking and writing the result.

| Method | Trial 1 | Trial 2 | Trial 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Previous CLI, separate passes | 12.740 | 12.659 | 12.733 | 12.733 |
| Updated CLI, separate passes | 12.873 | 12.794 | 12.742 | 12.794 |
| Updated CLI, shared pass | 6.983 | 6.795 | 6.989 | 6.983 |

The shared pass cut median elapsed time by about 45%. It makes one CLI call per video instead of two. These timings include the savings from opening and saving once. They do not measure in-app latency. All 3,134 automatic positions and scores matched exactly, with the same six completed and two lost runs. This measures agreement with the prior implementation. A separate test uses a known trajectory to check the two-mark predictor across a change from 1/120 s to 1/30 s between frames.

## December 17 · Measurement noise and uncertainty

I retracked both markers from their first manual positions on all four 4K movies. The 3,134 automatic observations and scores agreed with the saved projects. I used `tracker-cli measurements PROJECT '{}' 1,2` with automatic jitter estimation and the default 11-step maximum. Clip 1 uses the project's assumed 120 fps. The other three use estimated iPhone timing. Clip 3 has no distance calibration and stays in pixels. No additional scale or timebase uncertainty was supplied.

For each horizontal series I calculated the median absolute difference between adjacent available samples, then the percentage decrease from raw to filtered. This includes rows where the filter kept the raw derivatives. The final column is the source frame of the largest absolute horizontal acceleration. In every track the peak's frame, sign and value matched the raw measurement exactly.

| Clip | Cart | Estimated jitter per axis (px) | Velocity variation decrease | Acceleration variation decrease | Peak frame |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | 1 | 0.077 | 63.5% | 80.2% | 129 |
| 1 | 2 | 0.068 | 82.7% | 88.9% | 129 |
| 2 | 1 | 0.049 | 77.9% | 85.5% | 181 |
| 2 | 2 | 0.058 | 83.2% | 82.3% | 181 |
| 3 | 1 | 0.069 | 83.5% | 85.6% | 134 |
| 3 | 2 | 0.076 | 88.3% | 87.6% | 134 |
| 4 | 1 | 0.073 | 83.9% | 88.3% | 55 |
| 4 | 2 | 0.063 | 79.8% | 87.8% | 55 |

Of 3,142 marks including the seeds, 2,807 received fitted derivatives, 303 kept raw results after the residual check and 32 were at segment edges. The median decreases across tracks were 83.0% and 86.6%. Lower variation can include suppression of real motion. The clips have no independent force or position reference. Automatic jitter estimates exclude drift, absolute marker bias and camera motion. The eight tracks share four experiments.

### Known references

- `python3 scripts/check-mac.py --uhd` tracked the generated 30 fps falling marker. Its ideal vertical acceleration is −9 m/s² before rounding to the pixel grid. On the 14 centers with full 11-point windows, the raw acceleration RMS error was 7.175 m/s² and the fitted error was 0.849 m/s², using 0.5 px input uncertainty.
- `cargo test -p tracker-engine --test measurement -- --nocapture` generated 6,000 constant-velocity marks with uneven timing and independent Gaussian noise of 0.5 px on each axis. Automatic jitter estimation returned 0.4865 px. In a separate run with 0.5 px supplied, the ±1σ intervals included the true horizontal velocity in 68.31% and acceleration in 68.86% of the 5,996 fitted samples. Overlapping windows are correlated. This check applies to the synthetic noise model only.
- A noiseless projectile test crosses a change from 1/120 s to 1/30 s. It checks the derivative at the center sample, compares the analytical uncertainty against perturbing each mark separately, and verifies scale and time propagation. Other tests cover a sudden reversal, missing marks, stride, explicit breaks, flat sequences, pixel units, CSV and history preservation.

## December 17 · Camera compensation and temporary occlusion

I used the first frame of each 3840 × 2160 movie as the reference. Each scan used the same rectangle on the front of the lab bench (x 220, y 1430, width 2700, height 328). It contained fixed details near the cart track. Whole-frame matching in clip 2 produced a consistent pose on only 248 of 433 frames during development. The final implementation rejects a scan below 90% coverage. Choosing the bench gave a usable pose for all 1,753 source frames.

For an independent check, OpenCV 4.11 tracked up to 150 stationary corners per movie with pyramidal Lucas–Kanade optical flow from frame zero. I measured each point’s distance from its starting location before and after applying the inverse camera transform. The values are medians across successful feature matches in a frame, then medians or 95th percentiles across frames. These points observe the same bench as the estimator. The test measures residual bench displacement and does not establish absolute cart accuracy.

| Clip | Frames | Original median (px) | Corrected median (px) | Corrected p95 (px) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 491 | 6.215 | 0.167 | 0.203 |
| 2 | 433 | 50.436 | 1.232 | 1.469 |
| 3 | 456 | 1.938 | 0.147 | 0.205 |
| 4 | 373 | 3.567 | 0.165 | 0.203 |

On the unmodified movies, running the new tracker with camera compensation off reproduced all 3,134 prior automatic marks and their scores exactly. Tracking with compensation on preserved all eight stop points. Six tracks completed and two stopped at the image boundary. Correcting existing projects keeps all original image marks and applies the transform during analysis. I checked each of the 3,142 exported positions, including the manual seeds, against a separate transform calculation. Removing the camera data restored the original project contents.

### Controlled obstructions on real footage

I decoded 46 consecutive frames from each clip, starting at source indices 75, 111, 81 and 76 respectively. Each excerpt was cropped to 3776 × 2096 and encoded at 120 fps. For test copies the crop moved by up to 23 pixels horizontally and 15 vertically. I covered each marker with an opaque 131-pixel square on different frames. The first cart was hidden at local frames 12–15 and the second at 28–30. The largest discrepancy between estimated and injected translation at a point near the track was 0.097 px or less relative to paired control excerpts.

With a seven-pixel template radius, 48-pixel search, 0.6 minimum and five-step recovery limit, all eight runs resumed on the first visible frame after two observations confirmed the return. The 28 hidden observations stayed blank. The 340 visible positions, including eight seeds, were within 3.11 pixels of the translated previous tracks. These excerpts test short interruptions during smooth motion. They cannot establish identity through a hidden collision, an abrupt reversal or a long absence.

The reproducible test in `scripts/check-mac.py --uhd` includes a separate known-motion movie with a four-frame obstruction. The native command test checks the camera poses, corrected position, retained gap, stale display guard, cancellation, grouped history and saved-project round trip. Rust tests cover rotation, scale, foreground outliers, blank scenes, timing changes, lookalikes and ambiguous returns.
