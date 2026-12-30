// Cameras the portal connects (make + IP + channel + viewer account) and the site relay, kept in step.
//
//   on save     the camera becomes the relay stream "maiki/<camera id>": the relay pulls its RTSP address (built by
//               lib/camprofiles.js, sign-in included), records it when recording is on, and deletes recordings after
//               the camera's "keep recordings" days. On removal the stream is taken off the relay.
//   every tick  the relay keeps these streams in memory, so after a relay restart (or a change made while it was
//               off) Maiki puts back what is missing, corrects what differs and removes streams of removed cameras
//               (reconcile, called from lib/vision.js relayHealth). The relay hides sign-ins when it shows its
//               settings, so a password change is pushed when it is saved.
//   test        probe() asks the camera itself (lib/rtsp.js: exact reasons, the first of the make's addresses that
//               answers) and then has the relay open the stream for a few seconds (codec and picture size), on a
//               temporary stream that is always removed.
const crypto = require("crypto");
const db = require("../db/connection");
const secrets = require("./secrets");
const relay = require("./relay");
const rtsp = require("./rtsp");
const P = require("./camprofiles");

const nowIso = () => new Date().toISOString();
const open = (v) => { if (!v) return ""; try { return secrets.open(v); } catch { return ""; } };
const managed = (cam) => !!cam.brand && relay.isManaged(cam.stream_path || "");
const streamName = (camId) => `maiki/${camId}`;

/** A saved camera's connection, sign-in included (server only). */
function connOf(cam) {
  return {
    brand: cam.brand, device: cam.device || "camera", channel: Number(cam.channel || 1), stream: cam.stream || "main",
    ip: cam.rtsp_host || "", rtspPort: Number(cam.rtsp_port || 554), path: open(cam.rtsp_path_sealed), transport: cam.transport || "tcp",
    user: open(cam.user_sealed), pass: open(cam.pass_sealed),
  };
}
/** What the relay is told for a camera (its path settings). */
function confOf(cam, c = connOf(cam)) {
  return {
    source: P.rtspUrl({ ip: c.ip, rtspPort: c.rtspPort, path: c.path, user: c.user, pass: c.pass }),
    rtspTransport: c.transport, sourceOnDemand: false,
    record: cam.recording !== "off", recordDeleteAfter: `${Math.max(1, Number(cam.retention_days || 30)) * 24}h`,
  };
}
// The relay writes durations its own way ("336h" comes back as "14d", "24h" as "1d"): compare them as seconds.
function seconds(d) {
  const s = String(d || "").trim();
  if (!/^(\d+(\.\d+)?(ms|d|h|m|s))+$/.test(s)) return NaN;
  const unit = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };
  let total = 0;
  s.replace(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g, (_, n, u) => { total += Number(n) * unit[u]; return ""; });
  return Math.round(total);
}
const noCreds = (s) => String(s || "").replace(/^(rtsps?:\/\/)[^@/]*@/i, "$1");
/** Does the relay's copy (sign-in hidden) match what Maiki wants? */
function same(have, want) {
  if (!have) return false;
  return noCreds(have.source) === noCreds(want.source) && String(have.rtspTransport) === want.rtspTransport
    && !!have.record === want.record && seconds(have.recordDeleteAfter) === seconds(want.recordDeleteAfter) && !have.sourceOnDemand;
}
async function note(camId, state, error = "") {
  await db.run("UPDATE cameras SET relay_state = ?, relay_error = ? WHERE id = ?", [state, String(error).slice(0, 200), camId]);
}

/** Put one camera on the property's relay now (after a save). Never throws: the state is noted on the camera. */
async function push(cam) {
  if (!managed(cam)) return;
  let t;
  try { t = await relay.target(cam.property_id); } catch (e) { return note(cam.id, "error", `site relay: ${e.message}`); }
  if (!t) return note(cam.id, "pending", "");
  try { await relay.putPath(t, cam.stream_path, confOf(cam)); await note(cam.id, "synced"); }
  catch (e) { await note(cam.id, "error", e.message); }
}
/** Take a camera's stream off the relay (after removal, or when it stops being set up by Maiki). */
async function drop(pid, name) {
  if (!relay.isManaged(name)) return;
  try { const t = await relay.target(pid); if (t) await relay.dropPath(t, name); } catch { /* the next reconcile removes it */ }
}
/** Bring the relay in line with the property's cameras. t: a ready relay target. Returns { added, fixed, removed }. */
async function reconcile(pid, t) {
  const out = { added: 0, fixed: 0, removed: 0 };
  const have = await relay.configured(t);
  const cams = (await db.all("SELECT * FROM cameras WHERE property_id = ? AND removed_at IS NULL AND brand <> '' AND stream_path LIKE 'maiki/%'", [pid])).filter(managed);
  const wanted = new Set();
  for (const cam of cams) {
    wanted.add(cam.stream_path);
    const want = confOf(cam), cur = have.get(cam.stream_path);
    if (cur && same(cur, want)) { if (cam.relay_state !== "synced") await note(cam.id, "synced"); continue; }
    try { await relay.putPath(t, cam.stream_path, want); out[cur ? "fixed" : "added"]++; await note(cam.id, "synced"); }
    catch (e) { await note(cam.id, "error", e.message); }
  }
  for (const name of have.keys()) {
    if (relay.isManaged(name) && !wanted.has(name)) { try { await relay.dropPath(t, name); out.removed++; } catch { /* next time */ } }
    // a test stream left by a test that was cut short
    else if (/^maiki-test\//.test(name)) { try { await relay.dropPath(t, name); } catch { /* next time */ } }
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WARN = {
  H265: "The camera sends H.265: Safari and recent Chrome and Edge on most computers play it, but some phones and older browsers do not. For pictures everywhere set this stream's encoding to H.264 in the camera.",
  MJPEG: "The camera sends Motion JPEG, which cannot be recorded or played as web video: set this stream's encoding to H.264 in the camera.",
};
/**
 * Test a connection before (or after) saving. c: { brand, device, channel, stream, ip, rtspPort, path?, transport, user, pass }.
 * Returns { ok, path, shown, camera: {…}, relay: {…} | null, warnings: [], reason }.
 */
async function probe(pid, c, { relayWaitMs = Number(process.env.MAIKI_RELAY_PROBE_MS || 9000) } = {}) {
  const paths = c.path && (P.PROFILES[c.brand]?.custom || P.PROFILES[c.brand]?.pasted) ? [c.path] : P.candidates(c);
  const pref = c.path && paths.includes(c.path) ? [c.path, ...paths.filter((p) => p !== c.path)] : paths;
  const direct = await rtsp.find({ ip: c.ip, port: c.rtspPort, paths: pref, user: c.user, pass: c.pass });
  const path = direct.ok ? direct.path : pref[0] || "";
  const out = { ok: false, path, camera: direct, relay: null, warnings: [], reason: "" };
  let t = null;
  try { t = await relay.target(pid); } catch (e) { out.relay = { ok: false, reason: `site relay: ${e.message}` }; }
  // a refused sign-in or a bad address will not work from the relay either (and must not lock the account)
  if (t && path && !["auth", "address"].includes(direct.code)) {
    const name = `maiki-test/${crypto.randomBytes(6).toString("hex")}`;
    try {
      await relay.putPath(t, name, { source: P.rtspUrl({ ip: c.ip, rtspPort: c.rtspPort, path, user: c.user, pass: c.pass }), rtspTransport: c.transport || "tcp", sourceOnDemand: false, record: false });
      let st = null;
      for (let waited = 0; waited <= relayWaitMs; waited += 500) {
        st = await relay.pathStatus(t, name);
        if (st && st.ready && st.codec) break;
        await sleep(500);
      }
      out.relay = st && st.ready
        ? { ok: true, codec: st.codec, width: st.width, height: st.height }
        : { ok: false, reason: direct.ok ? "the camera answers the Maiki server, but the site relay could not open its stream: check the relay box is on the cameras' network" : "the site relay could not open the stream" };
    } catch (e) { out.relay = { ok: false, reason: e.message }; }
    finally { try { await relay.dropPath(t, name); } catch { /* reconcile removes it */ } }
  }
  out.relaySet = !!t || !!out.relay;
  const codec = (out.relay && out.relay.codec) || (direct.ok ? direct.codec : "");
  if (WARN[codec]) out.warnings.push(WARN[codec]);
  out.codec = codec;
  if (out.relay) out.ok = out.relay.ok && codec !== "MJPEG";
  else out.ok = direct.ok && codec !== "MJPEG";
  if (!out.ok && codec === "MJPEG") out.reason = "the camera sends Motion JPEG on this stream: set its encoding to H.264";
  else if (!out.ok) out.reason = (!direct.ok && direct.code !== "unreachable" ? direct.reason : "") || (out.relay && out.relay.reason) || direct.reason || "no stream";
  // what was tried, without the sign-in (a UniFi share code is a secret too: only its start is shown)
  out.shown = path ? P.rtspShown({ ip: c.ip, rtspPort: c.rtspPort, path: c.brand === "unifi" ? `${path.slice(0, 5)}…` : path, user: c.user }) : "";
  return out;
}

module.exports = { managed, streamName, connOf, confOf, same, seconds, push, drop, reconcile, probe };
