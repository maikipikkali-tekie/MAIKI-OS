// Small JSON helpers over sessionStorage that never throw (private mode, full storage, blocked site data).
export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveJson(key: string, value: unknown): void {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

export function removeKey(key: string): void {
  try { sessionStorage.removeItem(key); } catch { /* ignore */ }
}
