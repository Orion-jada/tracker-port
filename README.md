# Tracker Port

Turn a video into graphs of position, velocity, and acceleration. Test how closely a physics model matches what you filmed.

## For students and teachers

**[Download the Apple Silicon Mac beta](https://github.com/Orion-jada/tracker-port/releases/download/v0.1.0-beta.2/Tracker-Port-0.1.0-beta.2-macos-arm64.zip)** · **[Open the Chromebook preview](https://orion-jada.github.io/tracker-port/)**

On a Mac, unzip the download, drag **Tracker Port.app** into Applications, and open **Ball Toss Tutorial**. Apple hasn’t notarized this beta. If macOS blocks it, see the [first-launch guide](START_HERE.txt).

On a Chromebook, open the link in Chrome. Choose **Ball Toss Tutorial** for a guided lab or **Ball Toss Data** for a finished graph. No installation or account needed.

**Why try it instead of Tracker?** The Mac app runs natively on Apple Silicon without Java. You can follow several objects in one pass and see how much smoothing changes your acceleration graph.

In [four cart videos](research/HEAD_TO_HEAD.md), the median difference between tracked motion and an independent tape-marker reference was **0.69 pixels** for Tracker Port and **2.55 pixels** for Tracker 6.3.5. Results will vary with your footage.

**Try your own lab**

1. Film a moving object with a ruler beside it. Choose **Open Video**. A short, regular-speed MP4 works well.
2. Choose **Calibrate**, drag the on-screen ruler’s ends to a known distance, enter its length in meters, and click **Apply**.
3. Choose **Mark** and click the same spot on the object in each frame. Or choose **Auto-track**, click the object once, and press **Track**. Check the marks before using them.
4. Choose **y(t)** for height or **vy(t)** for vertical velocity. Double-click the graph to zoom in. Turn on **±1σ** to see estimated uncertainty.
5. Click **Save** and keep the original video with the project. Choose **Export → Export CSV** for a spreadsheet.

Videos stay on your device. For slow motion, check the timing settings before trusting the results. Both versions can detect some iPhone speed changes automatically.

## For developers

The Svelte 5 and TypeScript UI shares a Rust analysis engine across Tauri 2 on macOS and a WebAssembly worker in Chrome. The Mac video reader uses AVFoundation. The browser uses Mediabunny and WebCodecs.

With stable Rust, Node.js LTS, Python 3, and Xcode command-line tools installed, run from the repo root on macOS.

```sh
npm --prefix frontend ci
python3 scripts/build-mac.py
open "target/release/Tracker Port.app"
```

[Web build and tests](GUIDE.md#build-and-test-the-browser-app) · [CLI and measurement guide](GUIDE.md) · [API](api/HANDOFF.md) · [Benchmarks](research/COLLISION_AND_BLUR.md) · [GPL-3.0-or-later](LICENSE) · [Credits](NOTICE)
