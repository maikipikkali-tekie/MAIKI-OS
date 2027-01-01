// "Watch your own apps": the guest casts Netflix, YouTube, Showmax or Prime Video from their own phone to the room TV.
// The room has its own Wi-Fi key for the stay (server/lib/roomwifi.js), so the phone sees only this room's TV.
// Shared by the guest page (the key with a Copy button) and the TV (a QR code that joins the Wi-Fi).

/** The text a phone camera reads to join a Wi-Fi network (the "WIFI:" format Android and iPhone both understand). */
export function wifiQrText(ssid: string, password: string): string {
  const esc = (s: string) => s.replace(/([\\;,:"])/g, "\\$1");
  return `WIFI:T:WPA;S:${esc(ssid)};P:${esc(password)};;`;
}

/** The apps most guests bring. Casting works with any app that shows the Cast icon. */
export const CAST_APPS = "Netflix, YouTube, Showmax, Prime Video";
