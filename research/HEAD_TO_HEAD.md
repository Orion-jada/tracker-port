# Tracker 6.3.5 and the Rust port on a Mac

This is the baseline. The [collision and motion blur follow-up](COLLISION_AND_BLUR.md) reports the results after implementing separate impact fits and blur retries.

December 18, 2026 · Apple M3 Max · 48 GiB · macOS 27.2.1

**For these cart labs I would use Rust for positions and smooth motion. For an impact I would check the velocities on either side separately.** Tracker's Bounce Detection did a better job of keeping the impact out of nearby acceleration estimates. Both programs lost the marker when heavy blur started.

The comparison used the installed Tracker classes, all four lab movies, and 11 generated videos. It covers individual backend workflows. It doesn't measure either app's interactive responsiveness, ease of use or overall readiness. The Rust backend had already been developed against these four movies. They are useful regression cases, and a small, familiar sample.

## What happened on the carts

Both programs started with the same first-frame click. I ignored the rest of the saved marks. A separate OpenCV pass located green tape by color, size and shape in a fixed strip of each frame. I compared change in the tracked position to change in the tape's outline center, so a small initial click offset cancels out. A changing outline, blur or perspective can still move that center. The numbers measure **agreement with an independent visual reference**, with unknown absolute accuracy.

| Movie and cart | Paired observations | Tracker median, px | Rust median, px | Tracker 95th percentile, px | Rust 95th percentile, px |
|---|---:|---:|---:|---:|---:|
| 1 left | 483 | 2.34 | 0.64 | 4.51 | 1.21 |
| 1 right | 274 | 2.51 | 0.38 | 6.12 | 0.88 |
| 2 left | 432 | 0.83 | 0.51 | 2.77 | 1.24 |
| 2 right | 432 | 5.32 | 0.59 | 6.68 | 1.03 |
| 3 left | 455 | **2.01** | 2.82 | 4.55 | 3.62 |
| 3 right | 443 | 4.39 | 0.48 | 5.35 | 1.08 |
| 4 left | 371 | 2.73 | 2.56 | 4.56 | 3.09 |
| 4 right | 220 | 2.51 | 0.55 | 3.51 | 1.25 |
| **Pooled** | **3,110** | **2.55** | **0.69** | **5.96** | **3.11** |

- Rust had closer median agreement on seven tracks. The frames are correlated, so 3,110 observations do not represent 3,110 independent experiments.
- Five runs reached the end in both programs. Tracker stopped one frame early on the left cart in movie 4. The right carts in movies 1 and 4 went out of view. Tracker continued two and three frames longer at the edge, where the full tape was no longer measurable.
- Increasing Tracker's mask from 18 × 18 to 42 × 42 pixels on movie 1 reduced the medians from 2.34 to 1.04 px and from 2.51 to 1.51 px. The preset matters, particularly on 4K video.
- I excluded the seed, ambiguous or clipped tape detections and frames missing from either track. The right cart always stayed to the right of x = 1,000. This cutoff removes a similarly colored patch near x = 440 after the cart exits. The [paired table](head2head/paired.csv) uses common frames. The [trial table](head2head/trials.csv) includes every run's own coverage, last frame and settings checks.

## Timing on the original iPhone videos

I ran both readers on the original MOVs. For the cart comparison above I used identical 3840 × 2160 H.264 copies with one frame per decoded image, uniform presentation timestamps and no B-frames. Both readers then returned the same frame counts. This avoids treating different images with the same frame number as tracking errors. Re-encoding can change the pixels slightly. The copies were used only for position comparison.

| Original | Xuggle frames | AVFoundation and FFmpeg frames | Xuggle span, s | Rust presentation, s | Rust measurement, s |
|---|---:|---:|---:|---:|---:|
| 1 | 487 | 491 | 16.233 | 16.333 | 16.333 |
| 2 | 433 | 433 | 14.400 | 14.400 | 5.066 |
| 3 | 456 | 456 | 15.167 | 15.167 | 5.295 |
| 4 | 373 | 373 | 12.400 | 12.400 | 4.418 |

Spans run from first to last image. The Java column is what the installed Xuggle reader supplies before manual clip calibration. Rust inferred a 120 fps slow section between normal-speed ends on movies 2–4. Those are estimates from the recorded metadata. There was no independent stopwatch. **Movie 1 still needs a timing check before using its velocities.** A fixed 120 fps override in an earlier project is an assumption and was excluded here.

Both readers reproduced all 91 timestamps of a separate video alternating 1/120 s and 1/40 s intervals to within a microsecond. This tests reading timestamps. It does not validate every downstream variable-rate calculation. All three Rust timing tests passed, including synthetic 120 and 240 fps clocks, manual overrides and rejecting ambiguous timing. [Timing data](head2head/timing.csv)

## Where a track breaks

The generated videos use known, subpixel centers at 640 × 360. Each has a seed and 90 further images. A valid recovery must be within 3 px of the visible target. I also counted any accepted marks during full occlusion separately. Neither engine invented a mark in either blank interval.

| Test | Tracker | Rust |
|---|---|---|
| Four hidden frames | Paused on frame 41. With skipping enabled, resumed on 45. | Resumed on 45 with the default five-frame allowance. |
| Twelve hidden frames | No recovery, even with skipping enabled. | Stopped by default. A 15-frame allowance recovered on 53. |
| 39 frames of heavy horizontal blur | Paused on 26. With skipping enabled, picked up on 65 when it cleared. | Stopped on 26. The gap exceeds even the 15-frame setting. |
| Elastic collision | Kept one marker. Skipping recovered the other one frame after contact. | Kept both throughout. Maximum error 0.60 px. |
| Perfectly inelastic collision | Kept one marker. The second was lost at contact even with skipping. | Kept both. The second marker had a persistent offset of about 0.6 px after contact. |
| Low contrast with noise | All 90, position RMSE 0.051 px. | All 90, position RMSE 0.066 px. |

For a ball toss, a spring and a circular orbit, both retained all 90 positions. Their respective position RMSEs were 0.119, 0.155 and 0.294 px for Tracker and 0.031, 0.020 and 0.032 px for Rust. The fixtures use bright disks on simple backgrounds. The blur test applies a 13-pixel horizontal box filter. The collision disks have equal mass and different brightness. Classroom backgrounds, lighting and occluders will vary more.

### Camera shake

The known world path had 5.34 px RMS error before compensation. Rust's automatic registration used all 91 frames and reduced that to **0.035 px**. For a second approach I seeded a stationary background detail in both programs and subtracted its tracked displacement from the moving point. That gave **0.034 px in Tracker** and **0.037 px in Rust**. This subtraction was performed by the scorer. Both methods are effective for this example. The practical advantage of automatic registration is avoiding a second manually seeded track. The camera moved by translation only, with a flat, textured background. Perspective, rolling shutter, zoom and camera rotation remain untested in this comparison. [Camera results](head2head/shake.csv)

## Physics accuracy

For the end-to-end ball toss, the known vertical acceleration was −9.81 m/s². On 87 shared interior frames Tracker's standard method averaged −9.799 and Rust's optional filter averaged −9.803 m/s². The individual acceleration samples differed more. Two-axis RMS error was 0.904 m/s² for Tracker standard, 0.921 for Bounce Detection, 0.555 for Rust raw and 0.090 for Rust filtered.

To isolate the math, I gave both engines **identical noisy marks** on seven trajectories. Each had 20 independent trials at 60 fps, 100 px per metre and Gaussian error of 0.35 px per axis. The Rust filter estimated its own noise level. I supplied no collision boundaries. Tracker's standard results and Rust's raw results agreed to the reported precision. These values are the RMS magnitude of the two-axis error in m/s², with equal-length trials pooled.

| Phase | Tracker standard or Rust raw | Tracker Bounce Detection | Rust 11-point adaptive fit |
|---|---:|---:|---:|
| Ball toss, spring and orbit | 9.54 | 5.11 | **1.95** |
| Constant velocity away from impact | 9.43 | 5.75 | **2.09** |
| Within five frames of elastic contact | 29.09 | **10.57** | 28.19 |
| Within five frames of inelastic contact | 17.12 | **10.27** | 11.79 |

The exact impulse frame has no finite acceleration in these idealized collisions, so I excluded it. A nearby estimate can still include the velocity jump in its fitting window. Rust's inelastic near-contact velocity error was 0.319 m/s compared with 0.188 m/s for Bounce Detection. This is the clearest reason to improve how Rust handles impacts. [Per-trajectory velocity and acceleration errors](head2head/physics.csv) include sample counts. Video results for a lost second marker cover only the shared prefix. The noise comparison above has complete observations on both sides.

## Runtime and memory

On three serial repeats of the same 91-frame toss, every worker returned all 90 automatic marks. Each repeat used fresh processes, alternating order. The median elapsed times were **0.24 s for Rust and 12.77 s for Tracker**. Median peak resident memory was **108 MiB and 442 MiB**, respectively. [Repeat data](head2head/speed.csv)

The Java worker loads the installed Intel JDK 21 and Xuggle under translation, builds a Swing panel and runs AutoTracker with prediction, fast mode and painting held. The native release Rust CLI opens a video, then loads the seeded project, relinks, tracks and saves. The repeat timing sums both Rust commands. Peak RSS takes the larger of the two sequential processes. The measurements include startup and the Java panel's per-step work. They cannot establish a speed ratio for the matching algorithms or for the two live desktop apps.

Across the five full-length 4K tracks completed by both, the median Java worker time was 86.82 s versus 1.62 s for the Rust track command. Some of these accuracy runs overlapped with other workers, and the Rust seed-opening command was separate. Use the serial toss runs for the cleaner comparison.

## Reproducing the comparison

The [drivers and commands](../scripts/head2head/README.md) use Tracker 6.3.5's AutoTracker, FirstDerivative, SecondDerivative and BounceDerivatives directly. The main Java runs use the stock 18-pixel mask and 80-pixel search box, stopping at the first rejected step. Rust uses radius 7, search radius 48, minimum score 0.6 and up to five skipped steps. Rust samples a larger neighborhood on 4K material. The two algorithms' confidence thresholds have different meanings. I varied gap handling and Tracker's mask separately.

All ten source files in the lab folder matched their previous SHA-256 checksums. Only aggregate numbers and benchmark code belong in the repository. Generated media and per-frame work files stay under the ignored target directory.
