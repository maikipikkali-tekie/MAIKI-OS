// Phone alerts (Web Push) on this device: ask once, subscribe with the server's key, tell the server.
// The service worker (public/sw.js) shows the alert and opens the right page when it is tapped.
import { get, post } from "../api/client";

export type PushState = "unsupported" | "blocked" | "off" | "on";

export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.isSecureContext;

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js");
  return navigator.serviceWorker.ready;
}

/** Where this device stands right now. */
export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return sub && Notification.permission === "granted" ? "on" : "off";
}

const keyBytes = (b64u: string) => {
  const s = atob(b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

/** Ask permission (only ever from a tap), subscribe, and register this phone with the server. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "blocked" : "off";
  const { publicKey } = await get<{ publicKey: string }>("/v1/me/push");
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key cannot be used: replace it.
  const want = keyBytes(publicKey);
  const have = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && (!have || have.length !== want.length || have.some((b, i) => b !== want[i]))) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  await post("/v1/me/push", sub.toJSON());
  return "on";
}

/** Stop alerts on this device. */
export async function disablePush(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    await post("/v1/me/push/delete", { endpoint: sub.endpoint }).catch(() => { /* forgotten by the server on its next failed send */ });
    await sub.unsubscribe();
  }
  return "off";
}

/**
 * On start: if this device already allows alerts, tell the server again (it forgets phones when someone is
 * signed out everywhere or changes password, and the same phone may now be used by someone else). Silent.
 */
export async function resyncPush(): Promise<void> {
  try {
    if (!pushSupported() || Notification.permission !== "granted") return;
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await post("/v1/me/push", sub.toJSON());
  } catch { /* alerts are optional */ }
}
