// How each make of IP camera (and NVR) gives its video stream: the RTSP address and, where the maker documents one,
// its still-picture address. Staff pick the make, type the camera's IP address, channel and a viewer account, and
// Maiki builds the exact address, finds the one that answers (lib/rtsp.js) and sets it up on the site relay
// (lib/camsync.js). Nobody types a long RTSP address by hand.
//
// Sources (makers' own guides where they publish one):
//   Hikvision   /Streaming/Channels/<channel><01 main | 02 sub>; NVR channel 3 main = 301. Also HiLook and HiWatch.
//   Dahua       /cam/realmonitor?channel=<n>&subtype=<0 main | 1 sub>. Also Amcrest, Lorex, Imou and most Dahua-made.
//   Uniview     camera /media/video1 (main) and /media/video2 (sub); NVR /unicast/c<n>/s<0|1>/live.
//   Axis        /axis-media/media.amp (camera=<n> on encoders); the sub stream asks for 640x360.
//   Hanwha      /profile2/media.smp (Wisenet), multi-sensor /<n-1>/profile2/media.smp.
//   Reolink     /h264Preview_<01>_<main|sub>; older firmware /Preview_01_main; 8 MP main streams are H.265.
//   TP-Link     VIGI and Tapo /stream1 (main) and /stream2 (sub), with the camera account made in the app.
//   EZVIZ       user admin, password = the verification code on the label, RTSP switched on in the app; the path
//               depends on the model, so several are tried.
//   UniFi       Protect gives each camera a share address (rtsps://<console>:7441/<token>?enableSrtp); the relay
//               uses its plain form rtsp://<console>:7447/<token>. No user or password: the token is the secret.
//   Other       any ONVIF or RTSP camera: type the path from its manual.
// Where a maker's path depends on the model, the list holds each one in turn; the first that answers is kept.

const pad2 = (n) => String(n).padStart(2, "0");

const PROFILES = {
  hikvision: {
    label: "Hikvision (also HiLook, HiWatch)", user: "a viewer account (Configuration › System › User Management)", auth: "digest", nvr: true,
    paths: ({ channel, stream }) => [`/Streaming/Channels/${channel}0${stream === "sub" ? 2 : 1}`],
    snapshot: ({ channel, stream }) => `/ISAPI/Streaming/channels/${channel}0${stream === "sub" ? 2 : 1}/picture`,
    tips: "Turn on RTSP Digest authentication (Configuration › System › Security). Set the video encoding of the stream Maiki uses to H.264.",
  },
  dahua: {
    label: "Dahua (also Amcrest, Lorex, Imou)", user: "a viewer account (Setting › System › Account)", auth: "digest", nvr: true,
    paths: ({ channel, stream }) => [`/cam/realmonitor?channel=${channel}&subtype=${stream === "sub" ? 1 : 0}`],
    snapshot: ({ channel }) => `/cgi-bin/snapshot.cgi?channel=${channel}`,
    tips: "Imou cameras: the password is the safety code on the label. Set the stream's encoding to H.264.",
  },
  uniview: {
    label: "Uniview (UNV)", user: "a viewer account", auth: "digest", nvr: true,
    paths: ({ channel, stream, device }) => device === "nvr"
      ? [`/unicast/c${channel}/s${stream === "sub" ? 1 : 0}/live`]
      : [`/media/video${stream === "sub" ? 2 : 1}`, `/unicast/c${channel}/s${stream === "sub" ? 1 : 0}/live`],
    snapshot: null,
    tips: "Set the stream's encoding to H.264 (Setup › Video).",
  },
  axis: {
    label: "Axis", user: "a viewer account (System › Users)", auth: "digest", nvr: false,
    paths: ({ channel, stream }) => {
      const q = [...(channel > 1 ? [`camera=${channel}`] : []), ...(stream === "sub" ? ["resolution=640x360"] : [])];
      return [`/axis-media/media.amp${q.length ? `?${q.join("&")}` : ""}`];
    },
    snapshot: ({ channel }) => `/axis-cgi/jpg/image.cgi${channel > 1 ? `?camera=${channel}` : ""}`,
    tips: "",
  },
  hanwha: {
    label: "Hanwha Vision (Wisenet, Samsung)", user: "a viewer account", auth: "digest", nvr: false,
    paths: ({ channel }) => [channel > 1 ? `/${channel - 1}/profile2/media.smp` : "/profile2/media.smp"],
    snapshot: null,
    tips: "Profile 2 is the camera's H.264 stream by default; pick another profile with “Other” if you changed it.",
  },
  reolink: {
    label: "Reolink", user: "a viewer account (Settings › Network › Advanced: turn RTSP on)", auth: "digest", nvr: true,
    paths: ({ channel, stream }) => {
      const c = pad2(channel), s = stream === "sub" ? "sub" : "main";
      return [`/h264Preview_${c}_${s}`, `/Preview_${c}_${s}`, ...(s === "main" ? [`/h265Preview_${c}_main`] : [])];
    },
    snapshot: null,
    tips: "8 MP (4K) Reolink cameras send their main stream as H.265: use the sub stream if a browser shows no picture.",
  },
  tplink: {
    label: "TP-Link VIGI / Tapo", user: "the camera account made in the VIGI or Tapo app (not your TP-Link ID)", auth: "digest", nvr: false,
    paths: ({ stream }) => [`/stream${stream === "sub" ? 2 : 1}`],
    snapshot: null,
    tips: "Tapo: Camera settings › Advanced settings › Camera account.",
  },
  ezviz: {
    label: "EZVIZ", user: "admin, with the 6-letter verification code on the label as the password", auth: "digest", nvr: false,
    paths: ({ channel, stream }) => {
      const s = stream === "sub" ? "sub" : "main";
      return [`/h264/ch${channel}/${s}/av_stream`, `/ch${channel}/${s}`, `/Streaming/Channels/${channel}0${s === "sub" ? 2 : 1}`];
    },
    snapshot: null,
    tips: "Switch on RTSP in the EZVIZ app (camera settings › LAN live view › local service settings). Not every EZVIZ model has it.",
  },
  unifi: {
    label: "Ubiquiti UniFi Protect", user: "none: paste the camera's RTSP address from Protect", auth: "none", nvr: false, pasted: true,
    paths: () => [],
    snapshot: null,
    tips: "In Protect: the camera › Settings › Advanced › RTSP, switch on a quality and copy its address here.",
  },
  other: {
    label: "Other (ONVIF or any RTSP camera)", user: "a viewer account", auth: "digest", nvr: false, custom: true,
    paths: ({ path }) => (path ? [path] : []),
    snapshot: null,
    tips: "The stream path is in the camera's manual or its ONVIF settings, for example /stream1 or /live/main.",
  },
};
const BRANDS = Object.keys(PROFILES);

const PATH_RE = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,200}$/; // an RTSP path and query: no spaces, quotes or #
/** Is this a usable stream path (from the form, or a pasted UniFi token)? */
const validStreamPath = (p) => typeof p === "string" && PATH_RE.test(p) && !p.includes("..") && !/%(?![0-9A-Fa-f]{2})/.test(p);

/**
 * A UniFi Protect share address → { host, port, path } for the relay (rtsps://h:7441/T?enableSrtp → rtsp://h:7447/T).
 * Throws Error(reason).
 */
function fromUnifi(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error("paste the RTSP address Protect shows for the camera (rtsps://…:7441/…)"); }
  if (u.protocol !== "rtsps:" && u.protocol !== "rtsp:") throw new Error("a UniFi address starts with rtsps:// or rtsp://");
  const token = u.pathname.replace(/^\//, "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) throw new Error("that is not a UniFi camera address (rtsps://…:7441/<code>)");
  const port = u.protocol === "rtsps:" ? 7447 : Number(u.port || 7447);
  return { host: u.hostname.replace(/^\[|\]$/g, ""), port, path: `/${token}` };
}

/** The addresses to try for a connection, best first: [path]. */
function candidates(c) {
  const p = PROFILES[c.brand];
  if (!p) return [];
  return [...new Set(p.paths({ channel: c.channel || 1, stream: c.stream || "main", device: c.device || "camera", path: c.path || "" }))].filter(validStreamPath);
}
/** The still-picture path, when the maker documents one. */
function snapshotPath(c) {
  const p = PROFILES[c.brand];
  return p && p.snapshot ? p.snapshot({ channel: c.channel || 1, stream: c.stream || "main" }) : null;
}
const enc = (s) => encodeURIComponent(String(s));
const hostPart = (h) => (h.includes(":") ? `[${h}]` : h);
/** The full RTSP address the relay pulls (with the sign-in, which only ever goes to the relay). */
function rtspUrl({ ip, rtspPort = 554, path, user = "", pass = "" }) {
  const cred = user ? `${enc(user)}${pass ? `:${enc(pass)}` : ""}@` : "";
  return `rtsp://${cred}${hostPart(ip)}:${Number(rtspPort) || 554}${path}`;
}
/** The same address with the sign-in hidden, as the relay itself shows it back. */
function rtspShown({ ip, rtspPort = 554, path, user = "" }) {
  return `rtsp://${user ? "<redacted>:<redacted>@" : ""}${hostPart(ip)}:${Number(rtspPort) || 554}${path}`;
}

/** What the portal shows for each make: no functions. */
function catalogue() {
  return BRANDS.map((k) => {
    const p = PROFILES[k];
    const sample = candidates({ brand: k, channel: 1, stream: "main", path: "/stream1" })[0] || "";
    return { id: k, label: p.label, user: p.user, auth: p.auth, nvr: !!p.nvr, pasted: !!p.pasted, custom: !!p.custom, sample, snapshot: !!p.snapshot, tips: p.tips };
  });
}

module.exports = { PROFILES, BRANDS, candidates, snapshotPath, rtspUrl, rtspShown, validStreamPath, fromUnifi, catalogue };
