// End-to-end check of the production build under a non-root URL. Use a temporary
// browser profile, synthetic media, and a sandboxed file handle for the save dialog.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const clip = fileURLToPath(new URL("../../assets/ball-toss-tutorial.mp4", import.meta.url));
const server = await preview({
  configFile: false,
  base: "/tracker-port/",
  build: { outDir: "dist-web" },
  preview: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", chromiumSandbox: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = new URL(process.env.TRACKER_WEB_TEST_URL || server.resolvedUrls.local[0]);
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin.origin && request.method() === "GET") {
      await route.continue();
    } else {
      errors.push("Unexpected network request: " + request.method() + " " + request.url());
      await route.abort();
    }
  });
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () =>
      (await navigator.storage.getDirectory()).getFileHandle("test.json", { create: true });
  });
  const button = (name) => page.getByRole("button", { name }).first();
  const pick = async (name, file) => {
    const chooser = page.waitForEvent("filechooser");
    await button(name).click();
    await (await chooser).setFiles(file);
  };
  const mode = (name) => page.getByText(name, { exact: true }).first().click();

  await page.goto(origin.href);
  await button(/Ball Toss Data/).click();
  await button(/^Auto$/).click();
  await page.getByText(/^\s*Constant acceleration/).first().waitFor();
  await button(/Export graph/).click();
  await page.getByRole("menuitemradio", { name: "2880 × 1800" }).click();
  const image = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Save PNG" }).click();
  const png = readFileSync(await (await image).path());
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [2880, 1800]);
  await button(/Expand graph in Graph Inspector/).click();
  const inspector = page.getByRole("dialog", { name: /Graph Inspector/ });
  await inspector.getByLabel("Zoom in", { exact: true }).click();
  await inspector.getByLabel("Reset view and fit all data").click();
  await page.keyboard.press("Escape");
  await inspector.waitFor({ state: "hidden" });
  await mode("Compare");
  await page.getByText(/11 frames/).first().waitFor();
  await page.getByText("0.9691", { exact: true }).first().waitFor();
  await mode("Simulation");
  await button(/Free fall/).click();
  await page.locator('canvas[aria-label*="simulation canvas"]').first().waitFor();
  await mode("Video");
  await page.reload();
  await pick(/Open Video/, clip);
  const stage = page.locator("canvas.stage-canvas").first();
  await stage.waitFor();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  // One continuous decoder for playback, plus an exact seek on pause. A
  // moving counter alone would miss a frozen canvas on long-GOP footage.
  await page.evaluate(() => {
    window.playStats = { decoders: 0, pictures: 0 };
    const configure = VideoDecoder.prototype.configure;
    VideoDecoder.prototype.configure = function (config) {
      window.playStats.decoders++;
      return configure.call(this, config);
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    const updated = new WeakSet();
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (this.canvas.classList?.contains("stage-canvas") && updated.delete(source)) {
        window.playStats.pictures++;
      }
      updated.add(this.canvas);
      return draw.call(this, source, ...args);
    };
  });
  await button(/^Play$/).click();
  await page.waitForFunction(() => window.playStats.pictures >= 8);
  await button(/^Pause$/).click();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  const playback = await page.evaluate(() => window.playStats);
  assert.equal(playback.decoders, 2);
  await button(/^Play$/).click();
  await page.getByText("Frame 59 of 59", { exact: true }).waitFor();
  await button(/^Play$/).waitFor();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  await button(/^Jump to clip start$/).click();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  await button(/^Apply$/).click();
  await page.getByText(/px\/m/).first().waitFor();
  await page.keyboard.press("m");
  const rect = await stage.boundingBox();
  for (let i = 0; i < 4; i++) {
    await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
    await page.mouse.click(rect.x + rect.width / 2 + 5 * i, rect.y + rect.height / 2 + 6 * i);
    await page.getByText("Frame " + (i + 1) + " of 59", { exact: true }).waitFor();
  }
  const download = page.waitForEvent("download");
  await page.getByTitle("Save as, or export measurements").click();
  await page.getByRole("menuitem", { name: /^Export CSV/ }).click();
  const csv = await (await download).createReadStream();
  let rows = "";
  for await (const chunk of csv) rows += chunk;
  assert.equal(rows.trim().split("\n").length, 61);
  const second = rows.split("\n")[2].split(",");
  assert.equal(Number(second[1]), 1 / 30);
  assert.ok(second[2] && Number.isFinite(Number(second[2])));

  await page.keyboard.press("Control+s");
  await page.getByText(/Saved test.json/).first().waitFor();
  const saved = await page.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("test.json");
    return (await handle.getFile()).text();
  });
  const project = JSON.parse(saved);
  assert.equal(project.version, 2);
  assert.equal(project.experiment.tracks[0].marks.length, 4);
  assert.equal(project.experiment.media.timestamps.length, 60);
  assert.ok(project.experiment.calibration.pixels_per_meter > 0);
  // Lens and angle: this clip is drawn flat, so tracing its ground line and
  // repeating one length must leave the measurements almost unchanged.
  await button(/^Jump to clip start$/).click();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  await page.keyboard.press("c");
  await button(/Lens & angle/).click();
  const fit = Math.min((rect.width - 36) / 960, (rect.height - 36) / 540);
  const drag = async (...points) => {
    const [from, to] = points.map(([x, y]) =>
      [rect.x + rect.width / 2 + (x - 480) * fit, rect.y + rect.height / 2 + (y - 270) * fit]);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
    await page.mouse.move(...to);
    await page.mouse.up();
  };
  await drag([30, 438], [930, 433]);
  await button("Edge 1").waitFor();
  await button(/^Same length$/).click();
  await drag([60, 400], [260, 400]);
  await page.getByText(/in one more place/).waitFor();
  await drag([640, 400], [840, 400]);
  await page.getByText(/Mark a third/).waitFor();
  await page.keyboard.press("Control+s");
  const corrected = async () => JSON.parse(await page.evaluate(async () => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("test.json");
    return (await handle.getFile()).text();
  }));
  // A read can land while the page is still replacing the file.
  let lens = await corrected().catch(() => null);
  for (let i = 0; !lens?.experiment.view_guides && i < 50; i++) {
    await page.waitForTimeout(100);
    lens = await corrected().catch(() => null);
  }
  assert.equal(lens.experiment.view_guides.lengths.length, 2);
  const view = lens.experiment.calibration.view;
  for (const v of [view.k1, view.k2, view.tilt_x, view.tilt_y]) assert.ok(Math.abs(v) < 0.02, JSON.stringify(view));
  await button("Remove Length 2").click();
  await button("Remove Length 2").waitFor({ state: "detached" });
  await button(/^Clear$/).click();
  await button("Edge 1").waitFor({ state: "detached" });
  await button(/^Done$/).click();
  await button(/^Lens & angle$/).waitFor();
  console.log("Chrome traced a straight edge, matched two lengths, saved and cleared the correction.");
  // Relink a synthetic iPhone-style project. Its movie plays at 30 fps, while
  // intervals 10–50 represent a cart filmed at 120 fps. Check the timestamps
  // of the pictures that actually reach the stage, not just the playhead.
  const ramp = structuredClone(project);
  ramp.iphone_timing = {
    estimated_capture_fps: 120, first_slow: 10, last_slow: 50,
    presentation: ramp.experiment.media.timestamps,
  };
  ramp.experiment.media.timestamps = Array.from({ length: 60 }, (_, i) => ({
    ticks: 4 * i - 3 * Math.max(0, Math.min(40, i - 10)), scale: 120,
  }));
  await page.reload();
  await pick(/Open Project/, {
    name: "slow.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(ramp)),
  });
  await pick(/Relink/, clip);
  await page.getByText("Source video relinked.").first().waitFor();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  const speed = page.locator(".speed-select");
  assert.equal(await speed.inputValue(), "slow");
  await page.evaluate(() => {
    const sourceFrames = new WeakMap();
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    window.slowFrames = [];
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      if (source instanceof VideoFrame) {
        sourceFrames.set(this.canvas, Math.round(source.timestamp * 30 / 1e6));
      }
      if (this.canvas.classList.contains("stage-canvas") && sourceFrames.has(source)) {
        window.slowFrames.push(sourceFrames.get(source));
        sourceFrames.delete(source);
      }
      return draw.call(this, source, ...args);
    };
  });
  await button(/^Play$/).click();
  await page.getByText("Frame 59 of 59", { exact: true }).waitFor();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  const middle = await page.evaluate(() => window.slowFrames.filter(f => f >= 10 && f <= 50));
  assert.deepEqual(middle, Array.from({ length: 41 }, (_, i) => 10 + i));
  const experimentTime = page.locator(".readout-time .time-val");
  assert.equal(Number(await experimentTime.textContent()), 0.967);
  await speed.selectOption("1");
  assert.equal(Number(await experimentTime.textContent()), 0.967);
  console.log("Chrome displayed all 41 slow-motion pictures with the correct experiment time.");
  await page.reload();
  await pick(/Open Project/, { name: "test.json", mimeType: "application/json", buffer: Buffer.from(saved) });
  await pick(/Relink/, clip);
  await page.getByText("Source video relinked.").first().waitFor();
  await page.locator("canvas.stage-canvas[aria-busy=false]").waitFor();
  assert.equal(await page.getByText(/Couldn't load this frame/).count(), 0);
  // One click follows the whole picture. A drawn box can replace it.
  await button(/^Correct shake$/).click();
  await button(/^Shake correction: on$/).click();
  await page.getByText(/Choose what the shake correction follows/).waitFor();
  const area = await stage.boundingBox();
  const unit = Math.min((area.width - 36) / 960, (area.height - 36) / 540);
  const place = (x, y) => [area.x + area.width / 2 + (x - 480) * unit, area.y + area.height / 2 + (y - 270) * unit];
  await page.mouse.move(...place(20, 425));
  await page.mouse.down();
  await page.mouse.move(...place(500, 480));
  await page.mouse.move(...place(940, 530));
  await page.mouse.up();
  await page.getByText(/Choose what the shake correction follows/).waitFor({ state: "detached" });
  await button(/^Shake correction: on$/).click();
  await button(/^Remove correction$/).click();
  await button(/^Remove correction$/).waitFor({ state: "detached" });
  await button(/^Use whole picture$/).click();
  await button(/^Shake correction: on$/).waitFor();
  await page.reload();
  await button(/^Restore$/).click();
  await page.getByText("Video offline").first().waitFor();
  await pick(/Relink/, clip);
  await button(/^Shake correction: on$/).waitFor();
  await page.reload();
  await button(/Ball Toss Tutorial/).click();
  await page.locator(".guide-rail").waitFor();
  await page.locator('[data-tutorial-target="tool-track"]').waitFor();
  for (let i = 1; i <= 18; i++) {
    const title = await page.locator(".chapter-title").innerText();
    const demo = page.locator(".guide-rail .demo-btn");
    await demo.click();
    await page.locator(".guide-rail .demo-btn:enabled").waitFor();
    const failure = await page.locator(".toast.error").allTextContents();
    assert.deepEqual(failure, [], title + " " + failure);
    if (i === 9) await page.locator(".hero-num").filter({ hasText: "9.81" }).first().waitFor();
    if (i === 12) await page.locator(".hero-num").filter({ hasText: "1.25" }).first().waitFor();
    console.log("Tutorial", i, title);
    if (i < 18) await page.locator(".rail-foot button").filter({ hasText: "Next" }).click();
  }
  // The standalone benchmark must leave no lab or recovery data behind.
  const device = new URL(origin);
  device.searchParams.set("benchmark", "");
  // Exercise the local software path even on machines with native HEVC.
  const requested = new Set();
  page.on("request", r => requested.add(new URL(r.url()).pathname.split("/").pop()));
  await page.addInitScript(() => {
    if (!window.VideoDecoder) return;
    const supports = VideoDecoder.isConfigSupported.bind(VideoDecoder);
    VideoDecoder.isConfigSupported = config => /^(hvc1|hev1)/.test(config.codec)
      ? Promise.resolve({ supported: false, config }) : supports(config);
  });
  await page.goto(device.href);
  const run = button(/^Run benchmark$/);
  await run.click();
  await button(/^Cancel$/).click();
  await page.getByText("Test cancelled.").waitFor();
  const recoveryCount = () => page.evaluate(() =>
    Object.keys(sessionStorage).filter(k => k.startsWith("tracker-port:recovery:")).length);
  const before = await recoveryCount();
  await run.click();
  const reportButton = button(/^Download report$/);
  await reportButton.waitFor({ timeout: 60000 });
  const jsonDownload = page.waitForEvent("download");
  await reportButton.click();
  const file = await jsonDownload;
  assert.equal(file.suggestedFilename(), "tracker-benchmark.json");
  let reportText = "";
  for await (const part of await file.createReadStream()) reportText += part;
  const report = JSON.parse(reportText);
  assert.equal(report.benchmark, 2);
  assert.equal(report.checks.length, 10);
  assert.equal(report.uhd.expected, 60);
  assert.deepEqual(report.uhdTracking.accepted, [54, 54]);
  assert.equal(report.codecs.HEVC, false);
  assert.equal(report.hevc.expected, 24);
  assert.ok(report.hevc.shown > 1);
  assert.ok(requested.has("hevc-decode.wasm"));
  assert.equal(report.physics.acceleration, -9.81);
  assert.deepEqual(report.tracking.accepted, [54, 54]);
  assert.equal(report.decoding.frames, 180);
  assert.equal(report.standard.shown, 180);
  assert.equal(report.standard.previewWidth, 1280);
  assert.equal(report.light.shown, 180);
  assert.equal(report.light.previewWidth, 720);
  assert.ok(["standard", "light"].includes(report.recommendation));
  assert.equal(await recoveryCount(), before);
  assert.doesNotMatch(reportText, /Mozilla|https?:|\.mp4|\.json|blake3/i);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await button(/^Copy report$/).click();
  assert.equal(await page.getByLabel("Report text").inputValue(), reportText);
  console.log("Benchmark passed", report.checks.map(c => c.detail), report.recommendation);

  // A private replay must check the fingerprint, never publish a name or
  // persist the temporary changes. Reuse the synthetic saved lab above.
  const files = [
    { name: "private.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(ramp)) },
    { name: "private.mp4", mimeType: "video/mp4", buffer: readFileSync(clip) },
  ];
  const replay = page.getByLabel("Lab project and video");
  await replay.setInputFiles([files[0], { ...files[1], buffer: readFileSync(
    new URL("../../assets/benchmark-120.mp4", import.meta.url)) }]);
  await page.getByText(/matching original movie/).first().waitFor();
  await replay.setInputFiles(files);
  await page.getByText(/Verified in memory/).first().waitFor();
  await reportButton.waitFor();
  await button(/^Copy report$/).click();
  const labText = await page.getByLabel("Report text").inputValue();
  assert.doesNotMatch(labText, /private|https?:|\.mp4|\.json|blake3|pixel|fingerprint/i);
  const { lab } = JSON.parse(labText);
  assert.equal(lab.captureFps, 120);
  assert.equal(lab.playback.shown, 60);
  assert.equal(lab.analysis.rows, 60);
  assert.ok(lab.roundTripMs >= 0);
  assert.equal(await recoveryCount(), before);
  console.log("Lab replay verified saved measurements, matching video and report privacy.");

  // Simulate unavailable video and storage on a managed device.
  await page.addInitScript(() => {
    Object.defineProperty(window, "VideoDecoder", { value: undefined });
    Object.defineProperty(window, "localStorage", { get() { throw new Error("Denied"); } });
  });
  await page.reload();
  await page.getByLabel("Preview quality").selectOption("light");
  await page.getByText(/blocked saving preview quality/).waitFor();
  await run.click();
  await reportButton.waitFor();
  await page.getByText("Video unavailable", { exact: true }).waitFor();
  await page.getByText(/100 fits in/).waitFor();
  assert.deepEqual(errors, []);
  console.log("Chrome passed graph zoom, Compare, Simulation, streamed playback, pause, calibration, four marks, CSV, save and relink.");
} finally {
  await browser?.close();
  await server.close();
}
