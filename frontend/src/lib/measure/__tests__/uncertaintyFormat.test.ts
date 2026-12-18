import { describe, expect, it } from "vitest";
import { formatSig, formatWithSigma, superscript } from "../uncertaintyFormat";

const MINUS = "\u2212";

/** "± 0", "± 0.00" … but not "± 0.012". */
const PLUS_MINUS_ZERO = /± 0(?:\.0+)?(?![\d.])/;

function text(value: number | null | undefined, sigma: number | null | undefined, sig?: number): string | null {
  return formatWithSigma(value, sigma, sig)?.text ?? null;
}

function decimalsOf(s: string): number {
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

describe("formatWithSigma: two significant figures of sigma", () => {
  it("rounds sigma to two significant figures and the value to the same place", () => {
    expect(text(-9.7890976710861, 0.011830772605528493)).toBe(`${MINUS}9.789 ± 0.012`);
    expect(text(-9.8034, 0.0152)).toBe(`${MINUS}9.803 ± 0.015`);
    expect(text(-9.81234, 0.5)).toBe(`${MINUS}9.81 ± 0.50`);
    expect(text(1.23456, 0.012)).toBe("1.235 ± 0.012");
    expect(text(3.14159, 1.5)).toBe("3.1 ± 1.5");
    expect(text(42, 2)).toBe("42.0 ± 2.0");
  });

  it("returns the parts separately for tables", () => {
    expect(formatWithSigma(-9.8034, 0.0152)).toEqual({
      value: `${MINUS}9.803`,
      sigma: "0.015",
      exponent: null,
      text: `${MINUS}9.803 ± 0.015`,
    });
  });

  it("drops a decimal when sigma rounds up to the next power of ten", () => {
    expect(text(1.23456, 0.0995)).toBe("1.23 ± 0.10");
    expect(text(1.23456, 0.0994)).toBe("1.235 ± 0.099");
    expect(text(3.14159, 0.996)).toBe("3.1 ± 1.0");
    expect(text(12.3456, 9.97)).toBe("12 ± 10");
  });

  it("rounds the value to tens, hundreds … for a large sigma", () => {
    expect(text(1234, 56)).toBe("1234 ± 56");
    expect(text(1234, 156)).toBe("1230 ± 160");
    expect(text(2078.726033192511, 651.4066878501161)).toBe("2080 ± 650");
    expect(text(-4466.591642656397, 651.4066878501161)).toBe(`${MINUS}4470 ± 650`);
    // 995 rounds to 1.0 × 10³: the value goes to hundreds, not tens
    expect(text(12345, 995)).toBe("12300 ± 1000");
  });

  it("rounds halves away from zero for both signs", () => {
    expect(text(1225, 156)).toBe("1230 ± 160");
    expect(text(-1225, 156)).toBe(`${MINUS}1230 ± 160`);
    expect(text(5, 560)).toBe("10 ± 560");
    expect(text(-5, 560)).toBe(`${MINUS}10 ± 560`);
  });

  it("keeps the same decimals for value and sigma across magnitudes", () => {
    for (let p = -5; p <= 3; p++) {
      for (const m of [1, 1.234, 4.5, 9.94]) {
        const sigma = m * Math.pow(10, p);
        for (const value of [0.37 * Math.pow(10, p + 1), -3.21 * Math.pow(10, p + 1)]) {
          const f = formatWithSigma(value, sigma)!;
          expect(f.exponent).toBeNull();
          expect(decimalsOf(f.value)).toBe(decimalsOf(f.sigma!));
          // Two significant figures stay within 5% of the original sigma
          expect(Math.abs(Number(f.sigma) - sigma) / sigma).toBeLessThan(0.05);
          expect(Math.abs(Number(f.value.replace(MINUS, "-")) - value)).toBeLessThanOrEqual(sigma);
        }
      }
    }
  });
});

describe("formatWithSigma: extreme magnitudes", () => {
  it("uses one shared power of ten", () => {
    expect(formatWithSigma(2.31e-5, 1.2e-6)).toEqual({
      value: "2.31",
      sigma: "0.12",
      exponent: -5,
      text: "(2.31 ± 0.12) × 10⁻⁵",
    });
    expect(text(123456, 789)).toBe("(1.2346 ± 0.0079) × 10⁵");
    expect(text(-123456, 789)).toBe(`(${MINUS}1.2346 ± 0.0079) × 10⁵`);
    expect(text(6.02e23, 1.2e21)).toBe("(6.020 ± 0.012) × 10²³");
  });

  it("keeps the mantissa below ten when rounding carries over", () => {
    const f = formatWithSigma(999999.6, 50000)!;
    expect(f.text).toBe("(1.000 ± 0.050) × 10⁶");
    expect(f.exponent).toBe(6);
  });

  it("uses sigma's magnitude when the value is zero or tiny", () => {
    expect(text(0, 1e-8)).toBe("(0.0 ± 1.0) × 10⁻⁸");
  });

  it("never rounds a tiny sigma to zero next to a large value", () => {
    for (const [value, sigma] of [
      [5, 1e-12],
      [1.5, 2e-9],
      [1e7, 3e-3],
      [-2.5e8, 1e-2],
    ] as const) {
      const f = formatWithSigma(value, sigma)!;
      expect(f.sigma).not.toBeNull();
      expect(f.text).not.toMatch(PLUS_MINUS_ZERO);
      expect(f.sigma).not.toMatch(/^0(?:\.0+)?$/);
    }
    expect(text(5, 1e-12)).toBe("5.000 ± 1.0 × 10⁻¹²");
  });

  it("handles magnitudes far outside any experiment without throwing", () => {
    expect(text(5, 1e-120)).toBe("5.000 ± 1.0 × 10⁻¹²⁰");
    expect(text(0, 3.3e-150)).toBe("(0.0 ± 3.3) × 10⁻¹⁵⁰");
    expect(text(1e200, 2e198)).toBe("(1.000 ± 0.020) × 10²⁰⁰");
    expect(() => formatWithSigma(0, Number.MIN_VALUE)).not.toThrow();
    expect(() => formatWithSigma(Number.MAX_VALUE, 1)).not.toThrow();
  });
});

describe("formatWithSigma: signs and zero", () => {
  it("never prints a negative zero", () => {
    expect(text(-0.0001, 0.05)).toBe("0.000 ± 0.050");
    expect(text(-0.004, 0.5)).toBe("0.00 ± 0.50");
    expect(text(-4, 560)).toBe("0 ± 560");
    expect(text(-1e-12, 2.3e-8)).toBe("(0.0 ± 2.3) × 10⁻⁸");
    expect(text(-0, 0.1)).toBe("0.00 ± 0.10");
    expect(text(-0.00001, null)).not.toMatch(/^[−-]0(?:\.0+)?$/);
  });

  it("uses the real minus sign, never a hyphen", () => {
    for (const [v, s] of [
      [-9.81, 0.12],
      [-1225, 156],
      [-2.31e-5, 1.2e-6],
      [-123456, 789],
      [-9.81, null],
      [-0.00001234, null],
    ] as const) {
      const t = text(v, s)!;
      expect(t).toContain(MINUS);
      expect(t).not.toContain("-");
    }
  });
});

describe("formatWithSigma: unavailable values", () => {
  it("shows the value alone when sigma is unavailable, never ± 0", () => {
    for (const sigma of [null, undefined, 0, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const f = formatWithSigma(-9.8, sigma)!;
      expect(f).toEqual({ value: `${MINUS}9.800`, sigma: null, exponent: null, text: `${MINUS}9.800` });
      expect(f.text).not.toContain("±");
    }
  });

  it("uses the fallback significant figures for a lone value", () => {
    expect(text(-9.81234, null, 3)).toBe(`${MINUS}9.81`);
    expect(text(61.80547916643792, null)).toBe("61.81");
  });

  it("returns null for a missing or non-finite value", () => {
    expect(formatWithSigma(null, 0.1)).toBeNull();
    expect(formatWithSigma(undefined, 0.1)).toBeNull();
    expect(formatWithSigma(Number.NaN, 0.1)).toBeNull();
    expect(formatWithSigma(Number.POSITIVE_INFINITY, 0.1)).toBeNull();
    expect(formatWithSigma(Number.NEGATIVE_INFINITY, null)).toBeNull();
  });

  it("never writes ± 0 for any positive sigma", () => {
    const values = [0, -0, 1e-9, -3.3e-4, 0.5, -9.81, 1234.5, -98765, 4.2e6, -7.7e12];
    const sigmas = [1e-14, 3.3e-9, 2e-6, 0.000049, 0.0099, 0.0995, 0.5, 9.96, 99.5, 995, 4.4e4, 7e7];
    for (const v of values) {
      for (const s of sigmas) {
        const f = formatWithSigma(v, s)!;
        expect(f.sigma).not.toBeNull();
        expect(f.text, `${v} ± ${s}`).not.toMatch(PLUS_MINUS_ZERO);
        expect(f.text).not.toContain("NaN");
        expect(f.text).not.toContain("Infinity");
        expect(f.value).not.toMatch(/^[−-]0(?:\.0+)?$/);
      }
    }
  });
});

describe("formatSig", () => {
  it("prints a fixed number of significant figures", () => {
    expect(formatSig(-9.81)).toBe(`${MINUS}9.810`);
    expect(formatSig(0.0123, 2)).toBe("0.012");
    expect(formatSig(1234.567)).toBe("1235");
    expect(formatSig(0)).toBe("0");
  });

  it("keeps the count when rounding carries to the next power of ten", () => {
    expect(formatSig(9.99996)).toBe("10.00");
    expect(formatSig(-0.099996)).toBe(`${MINUS}0.1000`);
  });

  it("switches to powers of ten for extreme magnitudes", () => {
    expect(formatSig(123456)).toBe("1.235 × 10⁵");
    expect(formatSig(-0.00001234)).toBe(`${MINUS}1.234 × 10⁻⁵`);
  });

  it("shows a dash for non-numbers", () => {
    expect(formatSig(Number.NaN)).toBe("—");
    expect(formatSig(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("superscript", () => {
  it("writes exponents with superscript digits and minus", () => {
    expect(superscript(-12)).toBe("⁻¹²");
    expect(superscript(305)).toBe("³⁰⁵");
    expect(superscript(0)).toBe("⁰");
  });
});
