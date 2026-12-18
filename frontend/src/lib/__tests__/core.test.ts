import { describe, expect, it } from "vitest";
import type { Calibration, Clip, CurveFit, Fit, Media } from "../adapter/types";
import { buildGraphSvg } from "../plots/graphExport";
import { formatTick } from "../plots/graphRenderer";
import { QUANTITY_MAP } from "../plots/metrics";
import { TUTORIAL_CHAPTERS } from "../tutorial/chapters";
import {
  clipIncludes,
  curveFitEquationParts,
  evaluateCurveFit,
  evaluateFit,
  formatCurveFitEquation,
  formatFitEquation,
  formatMinus,
  frameTimeDisplay,
  nearestClipFrame,
} from "../utils/format";
import {
  angleFromOriginImage,
  axisXDirImage,
  axisYDirImage,
  canvasToImage,
  clampImagePixel,
  computeViewport,
  imageToCanvas,
  worldToImagePx,
} from "../video/coords";
import { decodeFramePacket, FRAME_HEADER_BYTES } from "../video/frameDecoder";

function rustWorldFromPixel(pixel: { x: number; y: number }, cal: Calibration) {
  // Mirror of crates/engine/src/project.rs Calibration::world for roundtrip verification
  const x = (pixel.x - cal.origin_px.x) / cal.pixels_per_meter;
  const y = (cal.origin_px.y - pixel.y) / cal.pixels_per_meter;
  const sin = Math.sin(cal.angle_rad);
  const cos = Math.cos(cal.angle_rad);
  return {
    x: x * cos + y * sin,
    y: y * cos - x * sin,
  };
}

describe("binary frame packet decoder", () => {
  function makePacket(session: number, req: number, frame: number, w: number, h: number): ArrayBuffer {
    const buf = new ArrayBuffer(FRAME_HEADER_BYTES + w * h * 4);
    const dv = new DataView(buf);
    dv.setUint32(0, session, true);
    dv.setUint32(4, req, true);
    dv.setUint32(8, frame, true);
    dv.setUint32(12, w, true);
    dv.setUint32(16, h, true);
    const bytes = new Uint8Array(buf, FRAME_HEADER_BYTES);
    bytes[0] = 255;
    bytes[1] = 128;
    bytes[2] = 64;
    bytes[3] = 255;
    return buf;
  }

  it("decodes valid RGBA8 packet", () => {
    const pkt = makePacket(2, 17, 5, 4, 3);
    const out = decodeFramePacket(pkt, 2, 17);
    expect(out.sessionId).toBe(2);
    expect(out.requestId).toBe(17);
    expect(out.frame).toBe(5);
    expect(out.width).toBe(4);
    expect(out.height).toBe(3);
    expect(out.rgba.length).toBe(48);
    expect(Array.from(out.rgba.slice(0, 4))).toEqual([255, 128, 64, 255]);
  });

  it("rejects mismatched session or request id", () => {
    const pkt = makePacket(2, 17, 5, 2, 2);
    expect(() => decodeFramePacket(pkt, 3, 17)).toThrow(/Session mismatch/);
    expect(() => decodeFramePacket(pkt, 2, 18)).toThrow(/Request mismatch/);
  });

  it("rejects truncated payload", () => {
    const pkt = makePacket(1, 1, 0, 10, 10).slice(0, 50);
    expect(() => decodeFramePacket(pkt, 1, 1)).toThrow(/length mismatch/);
  });
});

describe("coordinate transforms", () => {
  it("round-trips canvas and image coordinates accurately with zoom and pan", () => {
    const vp = computeViewport(800, 600, 640, 480, 2.5, -40, 32, 18);
    const imgPt = { x: 312.74, y: 99.1 };
    const canvasPt = imageToCanvas(imgPt, vp);
    const recovered = canvasToImage(canvasPt, vp);
    expect(recovered.x).toBeCloseTo(imgPt.x, 8);
    expect(recovered.y).toBeCloseTo(imgPt.y, 8);
  });

  it("worldToImagePx is exact inverse of Rust Calibration::world at rotated angles", () => {
    for (const deg of [0, 27.5, 90, -42, 180]) {
      const cal: Calibration = {
        origin_px: { x: 131.28, y: 207.86 },
        pixels_per_meter: 398.71,
        angle_rad: (deg * Math.PI) / 180,
      };
      const world = { x: 0.85, y: -0.42 };
      const px = worldToImagePx(world, cal);
      const back = rustWorldFromPixel(px, cal);
      expect(back.x).toBeCloseTo(world.x, 9);
      expect(back.y).toBeCloseTo(world.y, 9);
    }
  });

  it("axis directions and angleFromOriginImage follow counterclockwise y-up convention", () => {
    const origin = { x: 100, y: 200 };
    const deg45 = Math.PI / 4;
    const xDir = axisXDirImage(deg45);
    const yDir = axisYDirImage(deg45);
    // +x at +45 deg points right and UP (negative image y)
    expect(xDir.x).toBeCloseTo(Math.SQRT1_2, 8);
    expect(xDir.y).toBeCloseTo(-Math.SQRT1_2, 8);
    // +y at +45 deg points left and UP
    expect(yDir.x).toBeCloseTo(-Math.SQRT1_2, 8);
    expect(yDir.y).toBeCloseTo(-Math.SQRT1_2, 8);

    const handle = { x: origin.x + xDir.x * 100, y: origin.y + xDir.y * 100 };
    expect(angleFromOriginImage(origin, handle)).toBeCloseTo(deg45, 8);
  });

  it("clamps image pixels strictly inside [0, width) x [0, height)", () => {
    const clamped = clampImagePixel({ x: 640, y: -5 }, 640, 480);
    expect(clamped.x).toBeLessThan(640);
    expect(clamped.y).toBe(0);
  });
});

describe("clip timing and formatting helpers", () => {
  const media: Media = {
    width: 640,
    height: 480,
    timestamps: Array.from({ length: 13 }, (_, i) => ({ ticks: i * 66, scale: 1000 })),
  };

  it("respects stride inclusion and nearest snapping", () => {
    const clip: Clip = { start: 2, end: 12, stride: 3, t0_s: 0, capture_fps: null };
    expect(clipIncludes(clip, 2)).toBe(true);
    expect(clipIncludes(clip, 5)).toBe(true);
    expect(clipIncludes(clip, 8)).toBe(true);
    expect(clipIncludes(clip, 11)).toBe(true);
    expect(clipIncludes(clip, 3)).toBe(false);
    expect(clipIncludes(clip, 12)).toBe(false);
    expect(nearestClipFrame(clip, 4)).toBe(5);
    expect(nearestClipFrame(clip, 12)).toBe(11);
  });

  it("switches between exact timestamps and capture_fps override", () => {
    const nativeClip: Clip = { start: 0, end: 12, stride: 1, t0_s: 0, capture_fps: null };
    expect(frameTimeDisplay(6, nativeClip, media)).toBeCloseTo(0.396, 8);

    const sloMoClip: Clip = { start: 2, end: 12, stride: 1, t0_s: 0.5, capture_fps: 240 };
    expect(frameTimeDisplay(6, sloMoClip, media)).toBeCloseTo(0.5 + 4 / 240, 8);
  });

  it("treats zero as a valid measurement and formats equations cleanly", () => {
    expect(formatMinus(0, 3)).toBe("0.000");
    expect(formatMinus(-0.00001, 3)).toBe("0.000");
    expect(formatMinus(null, 3)).toBe("—");
    expect(formatTick(0.25, 0.25)).toBe("0.25");
    expect(formatTick(-0.25, 0.25)).toBe("−0.25");
    expect(formatTick(0.5, 0.25)).toBe("0.50");

    const fit: Fit = {
      axis: "Y",
      model: "Quadratic",
      count: 11,
      reference_s: 0.462,
      c0_m: 0.25,
      c1_m_s: -0.35,
      c2_m_s2: -5.13450817,
      rms_m: 0.0021,
    };
    expect(formatFitEquation(fit)).toContain("y(t) =");
    expect(evaluateFit(fit, 0.462)).toBeCloseTo(0.25, 9);
    expect(2 * fit.c2_m_s2).toBeCloseTo(-10.26901634, 6);
  });

  it("exports publication SVG with fit annotation and breaks lines across null gaps", () => {
    const svg = buildGraphSvg({
      experimentTitle: "Ball Toss",
      subtitle: "Ball",
      quantity: QUANTITY_MAP.y_t,
      series: [
        {
          id: "1",
          label: "Ball",
          color: "#2563eb",
          samples: [
            { frame: 0, t_s: 0, position_m: { x: 0, y: 0 }, velocity_m_s: null, acceleration_m_s2: null, speed_m_s: null, momentum_kg_m_s: null, kinetic_j: null, angular_momentum_kg_m2_s: null, angle_rad: null, omega_rad_s: null, alpha_rad_s2: null },
            { frame: 1, t_s: 0.1, position_m: { x: 0.1, y: 0.2 }, velocity_m_s: null, acceleration_m_s2: null, speed_m_s: null, momentum_kg_m_s: null, kinetic_j: null, angular_momentum_kg_m2_s: null, angle_rad: null, omega_rad_s: null, alpha_rad_s2: null },
            { frame: 2, t_s: 0.2, position_m: null, velocity_m_s: null, acceleration_m_s2: null, speed_m_s: null, momentum_kg_m_s: null, kinetic_j: null, angular_momentum_kg_m2_s: null, angle_rad: null, omega_rad_s: null, alpha_rad_s2: null },
            { frame: 3, t_s: 0.3, position_m: { x: 0.3, y: 0.1 }, velocity_m_s: null, acceleration_m_s2: null, speed_m_s: null, momentum_kg_m_s: null, kinetic_j: null, angular_momentum_kg_m2_s: null, angle_rad: null, omega_rad_s: null, alpha_rad_s2: null },
            { frame: 4, t_s: 0.4, position_m: { x: 0.4, y: -0.2 }, velocity_m_s: null, acceleration_m_s2: null, speed_m_s: null, momentum_kg_m_s: null, kinetic_j: null, angular_momentum_kg_m2_s: null, angle_rad: null, omega_rad_s: null, alpha_rad_s2: null },
          ],
        },
      ],
      fit: {
        axis: "Y",
        model: "Quadratic",
        count: 4,
        reference_s: 0.2,
        c0_m: 0.2,
        c1_m_s: 0,
        c2_m_s2: -5.1345,
        rms_m: 0.001,
      },
      fitRange: { first: 0, last: 4 },
    });

    expect(svg).toContain("Vertical Position vs Time");
    expect(svg).toContain("−10.2690 m/s²");
    // Two separate data polylines (gap at frame 2) + one fit polyline = 3 polylines
    expect((svg.match(/<polyline /g) ?? []).length).toBe(3);
  });

  it("evaluates, formats, and exports generalized Linear, Quadratic, and Sinusoidal curve fits", () => {
    const vyFit: CurveFit = {
      target: "Vy",
      model: "Linear",
      count: 32,
      reference_s: 0.55,
      c0: 0.0,
      c1: -9.81,
      c2: 0,
      rms: 0.004,
      unit: "m/s",
      slope_unit: "m/s²",
      curvature_unit: "m/s³",
      degrees_of_freedom: 30,
      r_squared: 0.999998,
      slope_se: 0.0025,
      second_derivative: null,
      second_derivative_se: null,
    };
    expect(evaluateCurveFit(vyFit, 0.65)).toBeCloseTo(-0.981, 6);
    expect(formatCurveFitEquation(vyFit)).toContain("vy(t) =");
    expect(curveFitEquationParts(vyFit).some((p) => p.kind === "sub" && p.text === "y")).toBe(true);

    const shmFit: CurveFit = {
      target: "Y",
      model: "Sinusoidal",
      count: 60,
      reference_s: 0,
      offset: 0.9,
      amplitude: 0.45,
      phase_rad: 0,
      frequency_hz: 1.25,
      omega_rad_s: 2 * Math.PI * 1.25,
      period_s: 0.8,
      rms: 0.0003,
      r_squared: 0.999999,
      at_search_limit: false,
      unit: "m",
      slope_unit: "m/s",
      curvature_unit: "m/s²",
    };
    expect(evaluateCurveFit(shmFit, 0.2)).toBeCloseTo(1.35, 6);
    expect(formatCurveFitEquation(shmFit)).toContain("sin(");

    const svg = buildGraphSvg({
      experimentTitle: "Ball Toss Tutorial",
      subtitle: "Spring Mass",
      quantity: QUANTITY_MAP.y_t,
      series: [
        {
          id: "3",
          label: "Spring Mass",
          color: "#16a34a",
          samples: Array.from({ length: 10 }, (_, i) => ({
            frame: i,
            t_s: i * 0.1,
            position_m: { x: 3.8, y: evaluateCurveFit(shmFit, i * 0.1) },
            velocity_m_s: null,
            acceleration_m_s2: null,
            speed_m_s: null,
            momentum_kg_m_s: null,
            kinetic_j: null,
            angular_momentum_kg_m2_s: null,
            angle_rad: null,
            omega_rad_s: null,
            alpha_rad_s2: null,
          })),
        },
      ],
      fit: null,
      curveFit: shmFit,
      fitRange: { first: 0, last: 9 },
    });
    expect(svg).toContain("1.2500 Hz");
    expect(svg).toContain("0.8000 s");
  });

  it("defines 18 sequential tutorial chapters covering all sections", () => {
    expect(TUTORIAL_CHAPTERS.length).toBe(18);
    const ids = new Set(TUTORIAL_CHAPTERS.map((c) => c.id));
    expect(ids.size).toBe(18);
    TUTORIAL_CHAPTERS.forEach((ch, idx) => {
      expect(ch.number).toBe(idx + 1);
      expect(ch.tasks.length).toBeGreaterThan(0);
      expect(ch.notes.length).toBeGreaterThan(0);
    });
    // The WKWebView check walks chapters 1–14 by title: new chapters are appended after them
    expect(TUTORIAL_CHAPTERS.slice(13, 14).map((c) => c.title)).toEqual(["Save, Export, Import & Recovery"]);
    expect(TUTORIAL_CHAPTERS.slice(14).map((c) => c.title)).toEqual([
      "Track Several Objects at Once",
      "Review Lost & Converged Markers",
      "Noise, Smoothing & ±1σ",
      "When Smoothing Hides Physics",
    ]);
  });
});
