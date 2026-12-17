// Keeps the technician app OPENABLE with no signal. It caches only the app's own files
// (pages, scripts, styles, icons). It never caches API responses, so no ticket data is stored here.
// Built files have content hashes in their names, so the cache is filled as they are fetched
// (network first, cache when offline) instead of from a fixed list.
const CACHE = "maiki-shell-v3";
const PRECACHE = ["/tech", "/icon.svg", "/manifest.webmanifest"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/v1/")) return;
  const shell = u.pathname === "/tech" || u.pathname.startsWith("/assets/") || PRECACHE.includes(u.pathname);
  if (!shell) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request)));
});

// ---- phone alerts (Web Push). A message carries only a short line and a path on this site; the app opens
// to show the rest through the normal signed-in API.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = {}; }
  const url = typeof d.url === "string" && /^\/(?!\/)/.test(d.url) ? d.url : "/";
  e.waitUntil(self.registration.showNotification(String(d.title || "Maiki").slice(0, 80), {
    body: String(d.body || "").slice(0, 160), icon: "/icon.svg", badge: "/icon.svg", tag: d.tag || undefined, renotify: !!d.tag, data: { url },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const raw = (e.notification.data && e.notification.data.url) || "/";
  const target = new URL(/^\/(?!\/)/.test(raw) ? raw : "/", location.origin);
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Reuse an open window of the same app (portal or technician app) if there is one.
    const app = (p) => (p.startsWith("/tech") ? "tech" : "portal");
    const same = wins.find((w) => { try { const u = new URL(w.url); return u.origin === target.origin && app(u.pathname) === app(target.pathname); } catch { return false; } });
    if (same) { await same.focus(); try { await same.navigate(target.href); } catch { /* not controlled: focus is enough */ } return; }
    await self.clients.openWindow(target.href);
  })());
});
