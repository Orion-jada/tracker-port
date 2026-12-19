import { describe, expect, it } from "vitest";
import { quickTime } from "./quicktime";

const ascii = (s: string) => [...new TextEncoder().encode(s)];
const word = (n: number) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const words = (...nums: number[]) => nums.flatMap(word);
function atom(type: string | number, ...parts: number[][]) {
  const payload = parts.flat();
  return [...word(payload.length + 8), ...(typeof type === "string" ? ascii(type) : word(type)), ...payload];
}

function movie(intent = 0, count = 3) {
  const header = (scale: number) => words(0, 0, 0, scale);
  const edit = atom("edts", atom("elst", words(0, 1, 1500, 0, 65536)));
  const handler = (kind: string) => atom("hdlr", words(0, 0), ascii(kind));
  const keys = atom("keys", words(0, 2), atom("mdta", ascii("com.apple.quicktime.model")),
    atom("mdta", ascii("com.apple.quicktime.full-frame-rate-playback-intent")));
  const values = atom("ilst", atom(1, atom("data", words(1, 0), ascii("iPhone"))),
    atom(2, atom("data", words(21, 0, intent))));
  const description = atom("stsd", words(0, 1), atom("mebx", ascii("mdtacom.apple.quicktime.scene-illuminance")));
  const table = atom("stbl", description, atom("stts", words(0, 1, count, 20)));
  const moov = atom("moov", atom("mvhd", header(600)), atom("meta", keys, values),
    atom("trak", edit, atom("mdia", handler("vide"))),
    atom("trak", edit, atom("mdia", handler("meta"), atom("mdhd", header(2400)), atom("minf", table))));
  return new Blob([new Uint8Array([...atom("mdat", words(1,2)), ...moov])]);
}

describe("QuickTime movie timeline", () => {
  it("separates the visible edit duration from sensor sample times", async () => {
    expect(await quickTime(movie())).toEqual({ duration: 2.5, clock: [0, 1 / 120, 2 / 120] });
  });
  it("ignores a full-rate playback intent and oversized sample tables", async () => {
    expect((await quickTime(movie(1))).clock).toEqual([]);
    expect((await quickTime(movie(0, 0xffffffff))).clock).toEqual([]);
  });
  it("leaves non-QuickTime files and broken atom sizes alone", async () => {
    const bytes = new Uint8Array([...word(300), ...ascii("moov")]);
    expect(await quickTime(new Blob([bytes]))).toEqual({ duration: Infinity, clock: [] });
  });
});
