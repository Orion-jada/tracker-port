# Collision and motion blur results

December 18, 2026 · Apple M3 Max · Tracker 6.3.5 · Native Rust release build

**The new Rust filter had lower acceleration error than Tracker's Bounce Detection in both original collision tests and all three additional randomized groups.** In the four heavy-blur videos, Rust located the target on every visible blurred frame. The original Tracker settings used here failed to place a mark during those intervals.

These are local benchmark results. The synthetic cases supply known motion. The four classroom videos check actual tracking behavior and preservation of impact peaks. They have no independent measurement of acceleration.

## Acceleration near a collision

The entries are two-axis RMS error in m/s². Smaller is better. Both programs received identical positions with independent Gaussian noise of 0.35 px per axis, sampled at 60 fps and 100 px/m. No program received a collision time, break or noise estimate. Each row combines both objects over 20 trials each.

| Motion | Previous Rust | Installed Bounce Detection | Updated Rust | Reduction vs Bounce |
|---|---:|---:|---:|---:|
| Elastic impact | 28.19 | 10.57 | **1.32** | 87.5% |
| Perfectly inelastic impact | 11.79 | 10.27 | **1.19** | 88.4% |
| Constant velocity away from impact | 2.09 | 5.75 | **2.09** | 63.7% |
| Ball toss, spring and orbit | 1.95 | 5.11 | **1.95** | 61.8% |

The near-impact score includes five samples before and five after the known impact, 400 observations per collision type. A perfect instantaneous impulse has no finite acceleration at contact. The scorer excludes that single known sample for both methods. It never excludes additional points based on Rust's detection decisions. The test measures how much the impulse contaminates neighboring estimates. It cannot establish the maximum force experienced during contact.

The [full measurements](collision/physics.csv) also include video tracking followed by differentiation. Tracker lost the second disk at contact in the default runs, so those comparisons only cover the shared prefix. The same-input noise tests above provide complete data on both sides. The [previous results](head2head/physics.csv) are preserved.

## Randomized test

I varied the direction of the velocity change, acceleration, starting drift, impact time, and localization noise (0.25–0.45 px). Each group has 64 independent trajectories and 640 scored observations per program. Both sides follow a constant acceleration with a discontinuity in velocity. Contact lies exactly on an observation for the first group. For the other groups the offset is uniform within half a step of the nearest sample. Scoring excludes that nearest sample and penalizes detections on the wrong frame.

| Group | Bounce acceleration (m/s²) | Rust acceleration (m/s²) | Bounce velocity (m/s) | Rust velocity (m/s) |
|---|---:|---:|---:|---:|
| On a sample | 9.47 | **1.29** | 0.173 | **0.077** |
| Between samples | 22.10 | **5.20** | 0.215 | **0.100** |
| Weak, between samples | 8.47 | **5.15** | **0.138** | 0.174 |

Strong changes were 3–6 pixels per step. Weak changes were 0.75–2. Tracker has a real advantage in **velocity on weak impacts**. The impact detector can miss small changes and it can confuse a push or a camera jolt with contact. [Randomized trial results](collision/challenge.csv)

## What changed in Rust

This section and the tables above describe the first version. Smoothed velocity has since moved to a method that uses all the marks between gaps, and these trials have not been repeated with it.

The Smoothed view and its CSV export test a 15-sample neighborhood for a sudden velocity change. The detector compares quadratic motion against quadratic motion plus a velocity jump that keeps position continuous. It uses the actual timestamps and requires evidence well above both the track jitter and the unexplained local motion. The two sides then get independent fits, with derivatives evaluated at the requested sample time. The flagged frame keeps its raw reading without a fitted error bar. A detector needs seven neighbors on either side. Very close events can merge. Manual breaks and missing points remain hard boundaries.

Exact pixel steps sometimes make the median noise estimate zero. In that case the detector uses the scale of pixel rounding for screening. It only tries a one-sided fit where a centered one would touch a detected jump, requires a residual within half a pixel and leaves uncertainties blank. The standard analysis, original positions and raw derivatives remain independent of the filter. [Implementation details](../api/HANDOFF.md#how-the-estimates-work)

## Motion blur

A missed match triggers a search with three blurred versions of the original seed along the predicted direction. The retry needs a distinct peak, a score of at least 0.8 and a location near the prediction. The tracker also checks the ordinary match for implausible jumps after motion is established. This check came from a failure in development where the original exposure search latched onto a decoy.

| Fixture | Visible blurred frames | Tracker within 3 px, skipping enabled | Rust within 3 px | Rust RMS error in px |
|---|---:|---:|---:|---:|
| Original horizontal blur | 39 | 0 | 39 | 0.013 |
| Diagonal motion | 30 | 0 | 30 | 0.061 |
| Vertical motion | 30 | 0 | 30 | 0.076 |
| Diagonal with a decoy | 26 | 0 | 26 | 0.052 |

The original test uses a 13-pixel horizontal box filter. The other three render each exposure from 21 sub-frame positions of a moving disk over fixed texture. The decoy variant hides the original for four frames and offsets a matching disk by 30 px inside the search window. Rust left frames 19–22 blank and recovered on frame 23. The decoy and diagonal cases share a path. Together the four fixtures provide 125 visible blurred observations. All use a sharp seed. A heavily blurred seed, erratic motion, similar objects close together or a streak longer than the sampled patch can still fail.

Tracker used the stock 18-pixel mask and an 80-pixel search box. I ran both stop and skip policies. Skipping can recover a sharp marker after the blurred interval. Rust used radius 7, search radius 48, minimum 0.6 and a five-step allowance throughout. [Blur intervals](collision/streaks.csv) · [Full run coverage and errors](collision/trials.csv)

## Regression checks on the Mac

- Rerunning the four frame-aligned 4K copies preserved every one of the 3,134 automatic Rust positions from the [original benchmark](HEAD_TO_HEAD.md). On 3,110 observations in common, median discrepancy from the independent tape reference remained 0.69 px for Rust and 2.55 px for Tracker. [Paired positions](collision/paired.csv)
- Replaying the eight saved tracks retained the largest horizontal acceleration's exact frame and value in each case. Both carts agreed on frames 129, 181, 134 and 55 in movies 1–4. The detector flagged 25 candidates across the eight tracks, including these eight dominant peaks. The other 17 are unverified changes in velocity. [Peak checks](collision/cart_peaks.csv)
- On the 91-frame toss, three alternating fresh-process runs gave median runtimes of 0.25 s for Rust and 13.07 s for Tracker. Median peak RSS was 108 MiB and 449 MiB. The Intel Java worker includes startup, Xuggle and Swing panel work. The native Rust CLI includes start and track. These times measure these workflows only. [Repeat timings](collision/speed.csv)
- The original video timing and camera tests were also repeated. The first iPhone movie still needs a manual timing check. [Reader results](collision/timing.csv) · [Camera shake](collision/shake.csv)
- 82 workspace tests passed. Seven additional fixture-dependent tests passed separately, including six Mac integration tests and the upstream BallToss archive. Formatting, Clippy with warnings denied, 4K decoding checks and local app signature verification passed.

[Reproduction instructions and benchmark drivers](../scripts/head2head/README.md)
