#!/usr/bin/env node
// Maiki OS site relay reporter: runs on the property's video box next to MediaMTX (deploy/mediamtx.yml).
//
// It tells the Maiki server two things, signed with the relay password so nobody else can:
//   - how full the recordings disk is (every 5 minutes): Maiki warns at 85% and raises a ticket at 95%;
//   - what the cameras saw: anything on this box (the cameras' own motion/line/tamper alarms forwarded by the NVR,
//     a detector such as Frigate, a script) posts it here locally and the reporter passes it on in batches.
//
// Local events: POST http://127.0.0.1:9990/event   (this box only; nothing outside can reach it)
//   { "camera": "cam-gate", "kind": "motion" | "person" | "vehicle" | "line" | "tamper", "at": "2026-12-25T18:04:00Z", "detail": "optional text" }
//   "camera" is the camera's path in mediamtx.yml. "id" is optional: give your own to make repeats harmless.
//
// Settings (environment):
//   MAIKI_URL          the Maiki server, e.g. https://maiki.example.com
//   MAIKI_PROPERTY     the property's id in Maiki, e.g. prop_kilimani
//   RELAY_PASSWORD     the same password as in mediamtx.yml and the portal (keep it out of shell history: use a file)
//   RECORDINGS_DIR     where MediaMTX records (default /recordings)
//
// Run: node relay-reporter.js   (Node 18 or newer, no packages needed)
"use strict";
const http = require("http");
const fs = require("fs");
const crypto = require("crypto");

const URL_ = String(process.env.MAIKI_URL || "").replace(/\/+$/, "");
const PROPERTY = String(process.env.MAIKI_PROPERTY || "");
const PASSWORD = String(process.env.RELAY_PASSWORD || "");
const DIR = process.env.RECORDINGS_DIR || "/recordings";
if (!/^https?:\/\//.test(URL_) || !/^[A-Za-z0-9_-]+$/.test(PROPERTY) || PASSWORD.length < 16) {
  console.error("Set MAIKI_URL, MAIKI_PROPERTY and RELAY_PASSWORD (16+ characters). See the top of this file.");
  process.exit(1);
}
const KINDS = new Set(["motion", "person", "vehicle", "line", "tamper"]);
let queue = [];

async function send(body) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", PASSWORD).update(`${ts}.${raw}`).digest("hex");
  const res = await fetch(`${URL_}/v1/vision/relay/${PROPERTY}/report`, {
    method: "POST", headers: { "content-type": "application/json", "x-maiki-timestamp": ts, "x-maiki-signature": sig }, body: raw,
  });
  if (!res.ok) throw new Error(`Maiki answered ${res.status}`);
  return res.json();
}
function diskPct() {
  try { const s = fs.statfsSync(DIR); return Math.round(100 - (s.bavail / s.blocks) * 100); } catch { return undefined; }
}
async function flush(withDisk = false) {
  const events = queue.splice(0, 200);
  const body = { events, ...(withDisk && diskPct() !== undefined ? { diskPct: diskPct() } : {}) };
  if (!events.length && body.diskPct === undefined) return;
  try { const r = await send(body); if (events.length) console.log(`sent ${events.length} event(s): ${JSON.stringify(r)}`); }
  catch (e) { console.error(`[report] ${e.message}: will retry`); queue = [...events, ...queue].slice(0, 2000); }
}
setInterval(() => flush(false), 5000);
setInterval(() => flush(true), 5 * 60000);
flush(true);

http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/event") { res.writeHead(404); return res.end(); }
  let raw = "";
  req.on("data", (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
  req.on("end", () => {
    let e; try { e = JSON.parse(raw); } catch { res.writeHead(400); return res.end("not JSON"); }
    if (!e || typeof e.camera !== "string" || !KINDS.has(e.kind)) { res.writeHead(400); return res.end("need camera and kind"); }
    const at = e.at ? new Date(e.at) : new Date();
    if (Number.isNaN(at.getTime())) { res.writeHead(400); return res.end("bad time"); }
    const id = (typeof e.id === "string" && e.id ? e.id : `${e.camera}:${e.kind}:${at.getTime()}`).replace(/[^A-Za-z0-9_.:-]/g, "-").slice(0, 80);
    queue.push({ id, camera: e.camera, kind: e.kind, at: at.toISOString(), ...(e.detail ? { detail: String(e.detail).slice(0, 120) } : {}) });
    res.writeHead(202); res.end("ok");
  });
}).listen(9990, "127.0.0.1", () => console.log(`Maiki relay reporter: property ${PROPERTY}, events on 127.0.0.1:9990, disk ${DIR}`));
