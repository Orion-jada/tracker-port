# Reproduce the Tracker 6.3.5 comparison on macOS

See [the impact and blur results](../../research/COLLISION_AND_BLUR.md) and [the original comparison](../../research/HEAD_TO_HEAD.md) for scope and interpretation. The Java drivers use the installed Tracker and Xuggle classes. They do not contain or redistribute those libraries. The runner assumes a desktop session, the Intel runtime inside Tracker.app, JDK 21 for javac, Python 3.13 with NumPy and OpenCV, FFmpeg with libx264, ffprobe and the Rust workspace toolchain. The desktop must be able to run Intel binaries. AVFoundation needs normal Mac media access.

Run from the repository root. Generated videos, classes, individual marks, logs and isolated Java preferences go under the ignored target/head2head directory. Keep the lab copies private. Repeating a trial replaces its previous result of the same name. Use a fresh target directory when changing datasets.

```sh
cargo build --locked --release -p tracker-cli
cargo test --locked -p tracker-lab --lib timing::
app=/Applications/Tracker.app/Contents
mkdir -p target/head2head/home
javac -cp "$app/app/tracker.jar:$app/app/*" -d target/head2head scripts/head2head/*.java
cd scripts/head2head
python3.13 synthetic.py
python3.13 run.py toss:rust,java elastic:rust,java sticky:java,rust spring:rust,java orbit:java,rust
python3.13 run.py shake:java,rust shakeRef:java,rust dim:java,rust vfr:rust,java vfr:timing
python3.13 run.py short:rust,java,javaSkip,rustStrict long:rust,java,javaSkip,rustLong
python3.13 run.py blur:rust,java,javaSkip elastic:javaSkip:2 sticky:javaSkip:2
python3.13 streak.py
python3.13 run.py diagonal:rust,java,javaSkip vertical:rust,java,javaSkip distractor:rust,java,javaSkip
python3.13 physics.py
python3.13 challenge.py
python3.13 run.py toss:java,rust:1:2 toss:rust,java:1:3 toss:java,rust:1:4
```

The synthetic portion runs without the classroom videos. For an isolated math check, run `python3.13 physics.py --noise-only` after generating the fixtures. Rerun the full physics command before summarizing video results. For repeat timings, wait for any other workers to exit first.

The remaining steps need the four private scen-1 through scen-4 MOVs and their corresponding tracked JSON files under ~/Downloads/physics-lab. Each project supplies its two starting clicks and a frame count for validation. No later marks enter the reference calculation. A separate peak-preservation check runs the current filter on the saved projects. Only the last command below writes the small summary tables to research/collision. The original tables in research/head2head remain available for comparison.

```sh
python3.13 labs.py
python3.13 run.py scen-1:timing scen-2:timing scen-3:timing scen-4:timing
python3.13 run.py scen-1:java,rust scen-2:java,rust scen-3:java,rust scen-4:java,rust
python3.13 run.py scen-1:javaWide
python3.13 verify.py
python3.13 score.py
```

Each run argument is `clip:method[,method...][:one_based_target][:repetition]`. Omit the target to run all markers independently. The script launches a new worker per target and checks the frame count. The Java worker advances the video on the Swing event thread and verifies both the panel and video indices before AutoTracker makes each mark. A warning dialog for skipped frames is disabled in that child process. The runner imposes a 240 second limit per worker. Slow hardware may need a longer timeout.

The first trial's worker timings in trials.csv cover the Java process and the Rust track command respectively. Opening the Rust seed project is separate. The repeat table speed.csv includes both Rust start and track, and uses the larger peak RSS of those two sequential processes. Worker times exclude fixture generation, compiling the tools, the Python driver, optional camera registration and the analysis pass.
