// Read only QuickTime timing tables. Video and audio samples stay in the File.
// Unknown edits, missing tags or malformed tables must never imply slow motion.
type Box = { type: string; id: number; data: DataView };
const text = (v: DataView, start = 0, size = v.byteLength - start) =>
  new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset + start, size));

function* boxes(v: DataView, start = 0): Generator<Box> {
  let count = 0;
  for (let p = start; p + 8 <= v.byteLength;) {
    const n = v.getUint32(p);
    if (n < 8 || n > v.byteLength - p || ++count > 4096) throw new Error("Invalid atom");
    yield { type: text(v, p + 4, 4), id: v.getUint32(p + 4), data: new DataView(v.buffer, v.byteOffset + p + 8, n - 8) };
    p += n;
  }
}
function child(v: DataView, name: string) {
  for (const box of boxes(v)) if (box.type === name) return box.data;
  throw new Error("Missing atom");
}
function scale(v: DataView) {
  const rate = v.getUint32(12);
  if (v.getUint8(0) !== 0 || !rate) throw new Error("Unknown clock");
  return rate;
}
function edit(track: DataView, timescale: number) {
  const list = child(child(track, "edts"), "elst");
  if (list.getUint8(0) !== 0 || list.getUint32(4) !== 1 || list.getInt32(12) < 0 || list.getUint32(16) !== 65536)
    throw new Error("Complex timeline");
  return { duration: list.getUint32(8) / timescale, start: list.getUint32(12) };
}
function renderedPhone(meta: DataView) {
  const keys = child(meta, "keys");
  const values = [...boxes(child(meta, "ilst"))];
  let phone = false, rendered = false, index = 0;
  for (const key of boxes(keys, 8)) {
    index++;
    if (key.type !== "mdta" || key.data.byteLength > 128) continue;
    const name = text(key.data);
    if (!["com.apple.quicktime.model","com.apple.quicktime.full-frame-rate-playback-intent"].includes(name)) continue;
    const item = values.find(v => v.id === index);
    if (!item) return false;
    const data = child(item.data, "data");
    if (name.endsWith(".model")) phone = data.byteLength >= 14 && text(data, 8, 6) === "iPhone";
    else rendered = data.getUint32(0) === 21 && [9,10,12,16].includes(data.byteLength)
      && new Uint8Array(data.buffer, data.byteOffset + 8, data.byteLength - 8).every(x => x === 0);
  }
  return phone && rendered;
}

export function timingFromMoov(moov: DataView) {
  const rate = scale(child(moov, "mvhd"));
  const tracks = [...boxes(moov)].filter(b => b.type === "trak").map(b => b.data);
  const kind = (track: DataView) => text(child(child(track, "mdia"), "hdlr"), 8, 4);
  const video = tracks.filter(t => kind(t) === "vide");
  if (video.length !== 1) throw new Error("Ambiguous video edit");
  const { duration } = edit(video[0]!, rate);
  const clock: number[] = [];
  // Only the scene-illuminance sample clock carries the original capture cadence.
  try {
    if (renderedPhone(child(moov, "meta"))) {
      for (const track of tracks) {
        if (kind(track) !== "meta") continue;
        const media = child(track, "mdia");
        const table = child(child(media, "minf"), "stbl");
        const desc = child(table, "stsd");
        if (desc.getUint32(4) !== 1 || desc.byteLength > 4096 || text(desc, 12, 4) !== "mebx" ||
            !text(desc).includes("mdtacom.apple.quicktime.scene-illuminance")) continue;
        const segment = edit(track, rate);
        const hz = scale(child(media, "mdhd"));
        const times = child(table, "stts");
        const runs = times.getUint32(4);
        if (times.byteLength !== 8 + 8 * runs || runs > 200000 || clock.length) throw new Error("Invalid sample clock");
        let ticks = 0 - segment.start;
        let count = 0;
        for (let i = 0; i < runs; i++) {
          const n = times.getUint32(8 + 8 * i);
          const delta = times.getUint32(12 + 8 * i);
          count += n;
          if (count > 200000 || !delta) throw new Error("Invalid samples");
          for (let j = 0; j < n; j++, ticks += delta) {
            if (ticks >= 0 && ticks / hz < segment.duration) clock.push(ticks / hz);
          }
        }
      }
    }
  } catch { clock.length = 0; }
  return { duration, clock };
}

export async function quickTime(file: Blob) {
  try {
    for (let p = 0, i = 0; i < 128 && p + 8 <= file.size; i++) {
      const header = new DataView(await file.slice(p, p + 16).arrayBuffer());
      const extended = header.getUint32(0) === 1;
      const n = extended ? Number(header.getBigUint64(8)) : header.getUint32(0);
      const offset = extended ? 16 : 8;
      if (n < offset || n > file.size - p) break;
      if (text(header, 4, 4) === "moov") {
        if (n > 16 * 1024 * 1024) break;
        return timingFromMoov(new DataView(await file.slice(p + offset, p + n).arrayBuffer()));
      }
      p += n;
    }
  } catch { /* Fall back to packet timestamps. */ }
  return { duration: Infinity, clock: [] as number[] };
}
