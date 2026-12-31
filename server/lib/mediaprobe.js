// Lengths and types of video and picture files, read from their headers (no ffmpeg).
// Shared by the app (lib/media.js) and the media server (deploy/media-store.js), so both read files the same way.
//
//   MP4 / MOV      the moov box, then mvhd (timescale, duration); fragmented files: mvex/mehd
//   WebM / MKV     TimecodeScale and Duration in the Segment Info near the start
//   sniff          what a file really is from its first bytes, never its name or what an uploader claimed
const fs = require("fs");

function readAt(fd, pos, len) {
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, pos);
  return b.subarray(0, n);
}
/** MP4 / MOV: walk the top-level boxes to moov, then mvhd (timescale, duration). Fragmented files: mehd. */
function mp4Duration(fd, size) {
  let pos = 0;
  for (let guard = 0; pos + 8 <= size && guard < 10000; guard++) {
    const h = readAt(fd, pos, 16);
    if (h.length < 8) return null;
    let len = h.readUInt32BE(0); const type = h.toString("latin1", 4, 8); let hdr = 8;
    if (len === 1) { len = Number(h.readBigUInt64BE(8)); hdr = 16; } else if (len === 0) len = size - pos;
    if (len < hdr) return null;
    if (type === "moov") {
      const moov = readAt(fd, pos + hdr, Math.min(len - hdr, 64 * 1024 * 1024));
      const find = (buf, name) => { // child box inside a container buffer
        for (let p = 0; p + 8 <= buf.length;) {
          const l = buf.readUInt32BE(p), t = buf.toString("latin1", p + 4, p + 8);
          if (l < 8) return null;
          if (t === name) return buf.subarray(p + 8, p + l);
          p += l;
        }
        return null;
      };
      const mvhd = find(moov, "mvhd");
      let secs = null;
      if (mvhd) {
        const v = mvhd[0];
        const scale = v === 1 ? mvhd.readUInt32BE(20) : mvhd.readUInt32BE(12);
        const dur = v === 1 ? Number(mvhd.readBigUInt64BE(24)) : mvhd.readUInt32BE(16);
        if (scale > 0 && dur > 0 && dur !== 0xffffffff) secs = dur / scale;
        if (!secs) {
          const mvex = find(moov, "mvex"), mehd = mvex && find(mvex, "mehd");
          if (mehd) { const d = mehd[0] === 1 ? Number(mehd.readBigUInt64BE(4)) : mehd.readUInt32BE(4); if (scale > 0 && d > 0) secs = d / scale; }
        }
      }
      return secs;
    }
    pos += len;
  }
  return null;
}
/** WebM / Matroska: TimecodeScale (2AD7B1) and Duration (4489, a float) in the Segment Info near the start. */
function webmDuration(fd) {
  const b = readAt(fd, 0, 512 * 1024);
  let scale = 1000000;
  const ts = b.indexOf(Buffer.from([0x2a, 0xd7, 0xb1]));
  if (ts >= 0) { const sz = b[ts + 3] & 0x7f; if (sz >= 1 && sz <= 8) { let v = 0; for (let i = 0; i < sz; i++) v = v * 256 + b[ts + 4 + i]; if (v > 0) scale = v; } }
  for (let p = b.indexOf(Buffer.from([0x44, 0x89])); p >= 0; p = b.indexOf(Buffer.from([0x44, 0x89]), p + 1)) {
    const sz = b[p + 2];
    if (sz === 0x88 && p + 11 <= b.length) { const d = b.readDoubleBE(p + 3); if (d > 0 && Number.isFinite(d)) return (d * scale) / 1e9; }
    if (sz === 0x84 && p + 7 <= b.length) { const d = b.readFloatBE(p + 3); if (d > 0 && Number.isFinite(d)) return (d * scale) / 1e9; }
  }
  return null;
}
function durationOf(file, mime) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (mime === "video/mp4" || mime === "video/quicktime") return mp4Duration(fd, size);
    if (mime === "video/webm" || mime === "video/x-matroska") return webmDuration(fd);
    return null;
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
/** What a file really is, from its first bytes (never the name or what an uploader claimed). */
function sniff(head) {
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") {
    const brand = head.toString("latin1", 8, 12);
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return head.includes(Buffer.from("webm")) ? "video/webm" : "video/x-matroska";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

module.exports = { readAt, mp4Duration, webmDuration, durationOf, sniff };
