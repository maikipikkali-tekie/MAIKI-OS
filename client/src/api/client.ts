// The one way the apps talk to the Maiki API: JSON in, JSON out, Bearer token from sessionStorage.
// sessionStorage is cleared when the tab closes, so a shared tablet does not stay signed in.

const TOKEN_KEY = "maiki.token";
export const SIGNED_OUT_EVENT = "maiki:signedout";

export function getToken(): string | null {
  try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(token: string | null | undefined): void {
  try { if (token) sessionStorage.setItem(TOKEN_KEY, token); else sessionStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked */ }
}

// A random ID for this browser, sent with every call so the audit trail can tell machines apart
// (two staff on one shared tablet show the same device). Not a secret and not proof of identity.
const DEVICE_KEY = "maiki.device";
let deviceId: string | null = null;
function getDeviceId(): string | null {
  if (deviceId) return deviceId;
  try {
    deviceId = localStorage.getItem(DEVICE_KEY);
    if (!deviceId || !/^[A-Za-z0-9_-]{8,40}$/.test(deviceId)) {
      const b = crypto.getRandomValues(new Uint8Array(9));
      deviceId = "d" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(DEVICE_KEY, deviceId);
    }
  } catch { deviceId = null; } // storage blocked: no device ID, the address and browser are still recorded
  return deviceId;
}

// 401s that mean "what you typed is wrong", not "you are signed out". The screen that asked shows them; signing the
// person out instead would look as if, say, a password change had worked.
const WRONG_ANSWER = new Set(["invalid_credentials", "wrong_current_password", "invalid_recovery", "signin_expired", "temp_password_expired"]);

interface ErrorBody { error?: string; detail?: string }

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly offline: boolean;
  constructor(status: number, body: ErrorBody | null, offline = false) {
    super(body?.detail || body?.error || "request failed");
    this.status = status;
    this.code = body?.error;
    this.offline = offline;
  }
}

// Step-up: the server answers 428 step_up_required for the most dangerous admin actions when the
// password was not checked in the last few minutes. The portal registers a handler that asks for it
// (components/stepup.tsx); on success the call is retried once with the fresh token.
type StepUpHandler = (reason?: string) => Promise<boolean>; // reason: the server's detail, shown in the dialog
let stepUpHandler: StepUpHandler | null = null;
export function setStepUpHandler(h: StepUpHandler | null): void { stepUpHandler = h; }

export interface ApiOptions {
  /** Sent as Idempotency-Key: a repeat with the same key is answered with the first answer, not done again. */
  idempotencyKey?: string;
  retried?: boolean; // internal: the call was already repeated after a step-up
}

export async function api<T>(method: "GET" | "POST", path: string, body?: unknown, opts: ApiOptions = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(getDeviceId() ? { "x-maiki-device": getDeviceId()! } : {}),
        ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, { error: "network", detail: "no connection" }, true);
  }
  let json: unknown = {};
  try { json = await res.json(); } catch { /* empty body */ }
  if (res.status === 428 && (json as ErrorBody)?.error === "step_up_required" && stepUpHandler && !opts.retried) {
    if (await stepUpHandler((json as ErrorBody)?.detail)) return api<T>(method, path, body, { ...opts, retried: true });
  }
  if (res.status === 401 && token && !WRONG_ANSWER.has((json as ErrorBody)?.error || "")) {
    setToken(null);
    document.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  }
  if (!res.ok) throw new ApiError(res.status, json as ErrorBody);
  return json as T;
}

/** Fetches a protected file (a ticket photo) with the sign-in and returns it as a Blob. */
export async function getBlob(path: string): Promise<Blob> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(path, { headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(getDeviceId() ? { "x-maiki-device": getDeviceId()! } : {}) } });
  } catch {
    throw new ApiError(0, { error: "network", detail: "no connection" }, true);
  }
  if (!res.ok) throw new ApiError(res.status, null);
  return res.blob();
}

/** Sends raw bytes (one chunk of a media upload). JSON comes back like any other call. */
export async function postBytes<T>(path: string, bytes: Blob): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", body: bytes, headers: { "content-type": "application/octet-stream", ...(token ? { authorization: "Bearer " + token } : {}), ...(getDeviceId() ? { "x-maiki-device": getDeviceId()! } : {}) } });
  } catch {
    throw new ApiError(0, { error: "network", detail: "no connection" }, true);
  }
  let json: unknown = {};
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, json as ErrorBody);
  return json as T;
}

export const get = <T>(path: string) => api<T>("GET", path);
export const post = <T = unknown>(path: string, body?: unknown) => api<T>("POST", path, body ?? {});

export function errText(e: unknown): string {
  // The server gives the end of a lock in UTC; show it on this person's clock.
  if (e instanceof ApiError && e.code === "account_locked") {
    const at = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(e.message);
    return "Too many failed attempts. " + (at ? `Try again after ${new Date(at[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "Try again in a few minutes.");
  }
  if (e instanceof ApiError && e.code === "ip_blocked") {
    const at = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(e.message);
    return at ? `Too many failed sign-ins from this network. Try again after ${new Date(at[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, or ask whoever runs the server to lift the block.`
      : "This network is blocked. Ask whoever runs the server to lift the block.";
  }
  return e instanceof Error && e.message ? e.message : "Something went wrong";
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}
