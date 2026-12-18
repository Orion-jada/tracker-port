/**
 * Display formatting for a value with its one-sigma uncertainty, e.g. "−9.81 ± 0.12".
 * Pure presentation: the uncertainty is rounded to two significant figures and the
 * value to the same decimal place. Nothing is computed beyond rounding.
 */

const SUPERSCRIPT: Record<string, string> = {
  "-": "⁻",
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
};

export function superscript(n: number): string {
  return String(n)
    .split("")
    .map((c) => SUPERSCRIPT[c] ?? c)
    .join("");
}

/** Real minus sign; never "−0". */
function minus(s: string): string {
  if (/^-0(\.0+)?$/.test(s)) return s.slice(1);
  return s.startsWith("-") ? `−${s.slice(1)}` : s;
}

/**
 * Decimal places that keep two significant figures of a positive number. Negative
 * values mean rounding to tens, hundreds, … (560 → −1).
 */
function decimalsFor2Sig(sigma: number): number {
  const e = Math.floor(Math.log10(sigma));
  // 0.0995 rounds up to 0.10 (and 995 to 1000): one place fewer keeps two significant figures.
  const d = 1 - e;
  // Beyond toFixed's range (100 places); such values are only ever shown with an exponent.
  if (d > 100) return d;
  return Number(fixed(sigma, d)) >= Math.pow(10, e + 1) ? d - 1 : d;
}

/** Rounds to `decimals` places (negative = tens, hundreds, …) and prints without exponent. */
function fixed(x: number, decimals: number): string {
  if (decimals >= 0) return x.toFixed(decimals);
  const step = Math.pow(10, -decimals);
  // Halves round away from zero, as toFixed does, so −1225 and 1225 round alike.
  return (Math.sign(x) * Math.round(Math.abs(x) / step) * step).toFixed(0);
}

/** Fixed notation with a sensible number of significant figures and a real minus sign. */
export function formatSig(value: number, sig = 4): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e5 || abs < 1e-4) {
    const [m, e] = value.toExponential(Math.max(0, sig - 1)).split("e");
    return `${minus(m!)} × 10${superscript(Number(e))}`;
  }
  const e = Math.floor(Math.log10(abs));
  let decimals = Math.max(0, Math.min(8, sig - 1 - e));
  // 9.99996 rounds up to 10.000: one place fewer keeps `sig` significant figures.
  if (decimals > 0 && Math.abs(Number(value.toFixed(decimals))) >= Math.pow(10, e + 1)) decimals -= 1;
  return minus(value.toFixed(decimals));
}

export interface ValueWithSigma {
  /** Rounded value, e.g. "−9.81". */
  value: string;
  /** Rounded uncertainty without the ±, e.g. "0.12"; null when unavailable. */
  sigma: string | null;
  /** Shared power of ten for scientific notation, else null. */
  exponent: number | null;
  /** Full text, e.g. "−9.81 ± 0.12" or "(2.31 ± 0.12) × 10⁻⁵". */
  text: string;
}

/**
 * Formats `value ± sigma`. A missing or non-positive sigma is never shown as ± 0: the
 * value is formatted on its own and `sigma` is null.
 */
export function formatWithSigma(
  value: number | null | undefined,
  sigma: number | null | undefined,
  fallbackSig = 4
): ValueWithSigma | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const hasSigma = sigma !== null && sigma !== undefined && Number.isFinite(sigma) && sigma > 0;
  if (!hasSigma) {
    const text = formatSig(value, fallbackSig);
    return { value: text, sigma: null, exponent: null, text };
  }

  const s = sigma as number;
  const decimals = decimalsFor2Sig(s);
  const big = Math.max(Math.abs(value), s);
  if (big >= 1e5 || decimals > 6) {
    // Shared exponent from the larger magnitude keeps both numbers readable.
    let p = Math.floor(Math.log10(big));
    let shared = sharedMantissas(value, s, p);
    // 9.99996 × 10⁵ can round to 10.00: move to the next power so the mantissa stays below 10.
    if (shared && Math.abs(Number(shared.value)) >= 10) {
      p += 1;
      shared = sharedMantissas(value, s, p);
    }
    if (shared) {
      return {
        value: shared.value,
        sigma: shared.sigma,
        exponent: p,
        text: `(${shared.value} ± ${shared.sigma}) × 10${superscript(p)}`,
      };
    }
    // Sigma is too small next to the value for one shared mantissa: write each on its own
    // rather than letting the uncertainty round to zero.
    const vText = formatSig(value, fallbackSig);
    const sText = formatSig(s, 2);
    return { value: vText, sigma: sText, exponent: null, text: `${vText} ± ${sText}` };
  }

  const vText = minus(fixed(value, decimals));
  const sText = fixed(s, decimals);
  return { value: vText, sigma: sText, exponent: null, text: `${vText} ± ${sText}` };
}

/**
 * Value and sigma divided by 10^p, sigma to two significant figures. Null when that
 * needs more than eight decimals (sigma negligible next to the value), which would
 * otherwise print the uncertainty as zero.
 */
function sharedMantissas(value: number, sigma: number, p: number): { value: string; sigma: string } | null {
  const scale = Math.pow(10, p);
  const sm = sigma / scale;
  if (!(sm > 0) || !Number.isFinite(sm)) return null;
  const d = Math.max(0, decimalsFor2Sig(sm));
  if (d > 8) return null;
  return { value: minus((value / scale).toFixed(d)), sigma: sm.toFixed(d) };
}
