// A short, human name for the machine behind a request, from its User-Agent:
// "Chrome on Windows (computer)", "Safari on iPhone (phone)", "Maiki server" …
function describeDevice(ua) {
  if (!ua) return "Unknown device";
  const s = String(ua);
  if (/^(node|undici|curl|wget|python|go-http|okhttp|postman)/i.test(s)) return "Script / API client";

  let browser = "Browser";
  if (/Edg(e|A|iOS)?\//.test(s)) browser = "Edge";
  else if (/OPR\/|Opera/.test(s)) browser = "Opera";
  else if (/SamsungBrowser\//.test(s)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS\//.test(s)) browser = "Firefox";
  else if (/HeadlessChrome\//.test(s)) browser = "Headless Chrome";
  else if (/Chrome\/|CriOS\//.test(s)) browser = "Chrome";
  else if (/Safari\//.test(s) && /Version\//.test(s)) browser = "Safari";

  let os = "", kind = "computer";
  if (/iPhone/.test(s)) { os = "iPhone"; kind = "phone"; }
  else if (/iPad/.test(s)) { os = "iPad"; kind = "tablet"; }
  else if (/Android/.test(s)) { os = "Android"; kind = /Mobile/.test(s) ? "phone" : "tablet"; }
  else if (/CrOS/.test(s)) os = "ChromeOS";
  else if (/Windows/.test(s)) os = "Windows";
  else if (/Mac OS X|Macintosh/.test(s)) os = "macOS";
  else if (/Linux/.test(s)) os = "Linux";

  return os ? `${browser} on ${os} (${kind})` : browser;
}

module.exports = { describeDevice };
