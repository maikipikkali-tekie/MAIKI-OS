// Work kept on the device while there is no signal: queued actions (photos as Blobs, not text) and copies of the
// pages a person needs offline (their job list, job sheets, a property's rooms). IndexedDB, no extra library.
//
//   outbox  one row per queued action, per account; sent in order when the signal is back (lib/outbox.ts)
//   cache   one row per page copy, per account; wiped when that account is signed out, and after 3 days
//
// If IndexedDB is not available (some private windows), everything is kept in memory for this tab only and
// `persistent` is false, so the app can say "keep this tab open".

export interface StoredAction {
  id: string;               // also the Idempotency-Key the server uses to answer a repeat instead of doing it twice
  owner: string;
  label: string;
  method: "POST";
  path: string;
  body: unknown;            // without the photo, if there is one
  photo?: Blob;             // a photo's bytes, put back into body.image as a data URL when sent
  at: number;
  sendingSince?: number;    // set just before sending: if the browser closes mid-way, we know it may have arrived
  problem?: string;         // the server refused it: the person decides (retry or discard)
}

const DB = "maiki-offline";
const CACHE_MAX_AGE = 3 * 86400000;
let opening: Promise<IDBDatabase | null> | null = null;
const memory = { outbox: new Map<string, StoredAction>(), cache: new Map<string, { at: number; value: unknown }>() };

function open(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "id" }).createIndex("owner", "owner");
        if (!d.objectStoreNames.contains("cache")) d.createObjectStore("cache", { keyPath: ["owner", "key"] }).createIndex("owner", "owner");
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return opening;
}

const done = <T,>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
async function store(name: "outbox" | "cache", mode: IDBTransactionMode) {
  const d = await open();
  return d ? d.transaction(name, mode).objectStore(name) : null;
}

/** Is this device keeping work across a reload and a restart? */
export async function persistent(): Promise<boolean> { return (await open()) !== null; }

// ---- outbox
export async function listActions(owner: string): Promise<StoredAction[]> {
  const s = await store("outbox", "readonly");
  const rows = s ? await done(s.index("owner").getAll(owner)) as StoredAction[] : [...memory.outbox.values()].filter((x) => x.owner === owner);
  return rows.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}
export async function putAction(a: StoredAction): Promise<void> {
  const s = await store("outbox", "readwrite");
  if (s) await done(s.put(a)); else memory.outbox.set(a.id, a);
}
export async function deleteAction(id: string): Promise<void> {
  const s = await store("outbox", "readwrite");
  if (s) await done(s.delete(id)); else memory.outbox.delete(id);
}

// ---- page copies
export async function getCopy<T>(owner: string, key: string): Promise<T | undefined> {
  const s = await store("cache", "readonly");
  const row = s ? await done(s.get([owner, key])) as { at: number; value: T } | undefined : memory.cache.get(owner + "\n" + key) as { at: number; value: T } | undefined;
  return row && Date.now() - row.at < CACHE_MAX_AGE ? row.value : undefined;
}
export async function putCopy(owner: string, key: string, value: unknown): Promise<void> {
  const s = await store("cache", "readwrite");
  if (s) await done(s.put({ owner, key, at: Date.now(), value })); else memory.cache.set(owner + "\n" + key, { at: Date.now(), value });
}
/** Forget every page copy of this account (signed out), and copies of anyone older than 3 days. */
export async function wipeCopies(owner: string): Promise<void> {
  const s = await store("cache", "readwrite");
  if (!s) { for (const k of [...memory.cache.keys()]) if (k.startsWith(owner + "\n")) memory.cache.delete(k); return; }
  await new Promise<void>((resolve, reject) => {
    const r = s.openCursor();
    r.onsuccess = () => {
      const c = r.result;
      if (!c) return resolve();
      const row = c.value as { owner: string; at: number };
      if (row.owner === owner || Date.now() - row.at > CACHE_MAX_AGE) c.delete();
      c.continue();
    };
    r.onerror = () => reject(r.error);
  });
}

// ---- photos: data URL <-> Blob without fetch (the site's security policy allows no data: requests)
export function dataUrlToBlob(url: string): Blob | null {
  const m = /^data:([\w/+.-]+);base64,(.*)$/s.exec(url);
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}
export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(b); });
}

/** Ask the browser not to clear this site's storage when space runs low, and say how much is used. */
export async function keepAndMeasure(): Promise<{ persisted: boolean; usedBytes: number | null }> {
  let persisted = false, usedBytes: number | null = null;
  try {
    if (navigator.storage?.persisted) persisted = await navigator.storage.persisted();
    if (!persisted && navigator.storage?.persist) persisted = await navigator.storage.persist();
    if (navigator.storage?.estimate) usedBytes = (await navigator.storage.estimate()).usage ?? null;
  } catch { /* not supported: still works, the browser may clear it under pressure */ }
  return { persisted, usedBytes };
}
