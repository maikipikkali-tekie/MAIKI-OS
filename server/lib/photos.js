// Photos sent on tickets. The app shrinks a picture to ~1600px JPEG before sending, which also
// drops the camera's EXIF data. The server does not trust that: it checks the file really is an
// image by its first bytes (not by what the caller says), caps the size, and strips metadata
// blocks (EXIF with GPS location, XMP, IPTC, text chunks) itself before storing.

const crypto = require("crypto");
const { HttpError } = require("./errors");

const MAX_BYTES = 3 * 1024 * 1024; // 3 MB after decoding; a shrunk phone photo is ~200-600 KB
const MAX_BODY = 5 * 1024 * 1024;  // the upload request (base64 is a third bigger, plus caption)

function sniff(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

// JPEG: keep everything except APP1 (EXIF / XMP), APP13 (IPTC / Photoshop) and comments.
function stripJpeg(buf) {
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new HttpError(400, "invalid_image", "damaged JPEG");
    const marker = buf[i + 1];
    if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); } // start of scan: the rest is pixels
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(buf.subarray(i, i + 2)); i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) throw new HttpError(400, "invalid_image", "damaged JPEG");
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!drop) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  throw new HttpError(400, "invalid_image", "damaged JPEG");
}

// PNG: drop text and EXIF chunks; check the chunk structure is sound.
function stripPng(buf) {
  const out = [buf.subarray(0, 8)];
  let i = 8, sawEnd = false;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString("latin1", i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) throw new HttpError(400, "invalid_image", "damaged PNG");
    if (!["eXIf", "tEXt", "iTXt", "zTXt", "tIME"].includes(type)) out.push(buf.subarray(i, end));
    i = end;
    if (type === "IEND") { sawEnd = true; break; }
  }
  if (!sawEnd) throw new HttpError(400, "invalid_image", "damaged PNG");
  return Buffer.concat(out);
}

// WebP: keep the RIFF container but drop EXIF / XMP chunks.
function stripWebp(buf) {
  const chunks = [];
  let i = 12;
  while (i + 8 <= buf.length) {
    const type = buf.toString("latin1", i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len % 2);
    if (i + 8 + len > buf.length) throw new HttpError(400, "invalid_image", "damaged WebP");
    if (type !== "EXIF" && type !== "XMP ") chunks.push(buf.subarray(i, Math.min(end, buf.length)));
    i = end;
  }
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1"); head.writeUInt32LE(body.length + 4, 4); head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, body]);
}

/** Takes "data:image/jpeg;base64,..." or bare base64; returns { mime, data (Buffer), size, sha256 }. */
function parse(image) {
  if (typeof image !== "string" || !image) throw new HttpError(400, "invalid_request", "image is required");
  const b64 = image.replace(/^data:[a-z/+.-]+;base64,/i, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new HttpError(400, "invalid_image", "image must be base64");
  let buf = Buffer.from(b64, "base64");
  if (buf.length > MAX_BYTES) throw new HttpError(413, "payload_too_large", "photo is larger than 3 MB");
  if (buf.length < 64) throw new HttpError(400, "invalid_image", "that is not a photo");
  const mime = sniff(buf);
  if (!mime) throw new HttpError(415, "unsupported_image", "send a JPEG, PNG or WebP photo");
  buf = mime === "image/jpeg" ? stripJpeg(buf) : mime === "image/png" ? stripPng(buf) : stripWebp(buf);
  return { mime, data: buf, size: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
}

module.exports = { parse, sniff, MAX_BYTES, MAX_BODY };
