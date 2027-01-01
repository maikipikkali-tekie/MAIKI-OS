// Browser design checks: screens read and work on a phone and a laptop (nothing cut off, fingers-sized controls,
// errors shown on the field they belong to). Grows with the Modern Maiki redesign.
// Usage: node --no-warnings test/test_design.js (needs the built client and Playwright + Chromium). Ports 4830-4832.
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
if (!fs.existsSync(path.join(ROOT, "..", "client", "dist", "index.html")) && !process.env.MAIKI_CLIENT_DIST) {
  console.error("Build the web apps first (npm run build in client/)."); process.exit(1);
}
const PORT = 4830, POS_PORT = 4831, STORE_PORT = 4832;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "maiki-design-store-"));
const STORE_PASSWORD = "store-password-" + crypto.randomBytes(12).toString("hex");
const ENV = { ...process.env, ...TD.fresh("test_design"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_MFA_ROLES: "nobody", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000",
  MAIKI_PAYMENT_SIMULATOR: "0", MAIKI_MODULES_OFF: "vision,energy", MAIKI_ROOM_SITES: "{}", MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_CHECKOUT_INTERVAL_MS: "3600000", MAIKI_PUSH: "off",
  MAIKI_CAMERA_ALLOW_LOOPBACK: "1" }; // the stand-in media server listens on 127.0.0.1
if (!TD.PG) ENV.SQLITE_PATH = ":memory:";
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const BASE = `http://localhost:${PORT}`;
const call = (method, p, body, token) => new Promise((resolve, reject) => {
  const d = body ? JSON.stringify(body) : null;
  const r = http.request({ host: "localhost", port: PORT, path: p, method, headers: { ...(d ? { "content-type": "application/json" } : {}), ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j }); }); });
  r.on("error", reject); if (d) r.write(d); r.end();
});

// ---- a stand-in Maiki POS (signed like api/oslink.ts), with a menu that has a long name and a required choice
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sign = (s, m, t, time, n, raw) => crypto.createHmac("sha256", s).update([m, t, time, n, sha(raw || "")].join("\n")).digest("hex");
const replySig = (s, n, raw) => crypto.createHmac("sha256", s).update("reply\n" + n + "\n" + sha(raw)).digest("hex");
const pos = { secret: null, orders: 0 };
const nairobiNow = (msAgo) => new Date(Date.now() - msAgo).toLocaleString("sv-SE", { timeZone: "Africa/Nairobi", hour12: false });
const ITEMS = [
  { id: 1, name: "Slow-cooked chicken stew with chapati", price: 1650, category: "Food", placeName: "Kitchen", image: null, inStock: true,
    choices: [{ id: 1, name: "Side", name_sw: "Kando", required: true, max: 1, options: [{ id: 11, label: "Chapati" }, { id: 12, label: "Rice" }] }] },
  { id: 2, name: "Beef samosas (3)", price: 300, category: "Food", placeName: "Kitchen", image: null, inStock: true, choices: [] },
  { id: 4, name: "Tusker lager", price: 350, category: "Drinks", placeName: "Bar", image: null, inStock: true, choices: [] },
];
const posServer = http.createServer((req, res) => {
  const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", () => {
    const raw = Buffer.concat(parts).toString(), h = (n) => String(req.headers[n] || "");
    const answer = (st, obj) => { const buf = Buffer.from(JSON.stringify(obj)); res.writeHead(st, { "content-type": "application/json", "x-maiki-reply": replySig(pos.secret || "x", h("x-maiki-nonce"), buf) }); res.end(buf); };
    if (!(pos.secret && h("x-maiki-signature") === sign(pos.secret, req.method, req.url, h("x-maiki-time"), h("x-maiki-nonce"), raw))) { res.writeHead(401); return res.end("{}"); }
    const u = new URL(req.url, "http://pos");
    if (u.pathname === "/api/v1/link/hello") return answer(200, { ok: true, property: "Test Hotel", app: "Maiki POS", rooms: 40, guestMenu: true });
    if (u.pathname === "/api/v1/link/ping") return answer(200, { ok: true });
    if (u.pathname === "/api/v1/link/menu") return answer(200, { open: true, paused: false, opens: "06:00", closes: "23:00", currency: "KES", pay: ["mpesa"], items: ITEMS });
    // one order in Maiki POS's own time format (Nairobi, no zone) and one with an ISO time: both must read as minutes ago
    if (u.pathname === "/api/v1/link/orders") return answer(200, { orders: [
      { id: 1, at: nairobiNow(15 * 60000), pay: "mpesa", total: 350, status: "paid", parts: [{ place: "Bar", total: 350, status: "ready", lines: [{ name: "Tusker lager", qty: 1 }] }] },
      { id: 2, at: new Date(Date.now() - 5 * 60000).toISOString(), pay: "mpesa", total: 300, status: "paid", parts: [{ place: "Kitchen", total: 300, status: "preparing", lines: [{ name: "Beef samosas (3)", qty: 1 }] }] }] });
    if (u.pathname === "/api/v1/link/order") { pos.orders++; return answer(201, { order: { id: 9, at: nairobiNow(0), pay: "mpesa", total: 0, status: "waiting", parts: [] } }); }
    answer(404, { error: "not_found" });
  });
});

const box = (page, sel) => page.locator(sel).first().boundingBox();
(async () => {
  const kids = [];
  let browser;
  try {
    await new Promise((r) => posServer.listen(POS_PORT, "127.0.0.1", r));
    kids.push(spawn("node", ["--no-warnings", "media-store.js"], { cwd: ROOT, stdio: "ignore", env: { ...process.env, MAIKI_STORE_PORT: String(STORE_PORT), MAIKI_STORE_HOST: "127.0.0.1", MAIKI_STORE_DIR: STORE_DIR, MAIKI_STORE_PASSWORD: STORE_PASSWORD, MAIKI_DISK_RESERVE_MB: "0" } }));
    const srv = spawn("node", ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
    kids.push(srv);
    await TD.waitReady(PORT, 90000);
    const tok = async (u) => (await call("POST", "/v1/auth/login", { userId: u })).j.token;
    const admin = await tok("u_admin"), front = await tok("u_frontdesk");
    const P = "/v1/properties/prop_kilimani";
    const link = await call("POST", P + "/pos-link", { posUrl: `http://127.0.0.1:${POS_PORT}` }, admin);
    pos.secret = link.j.secret;
    await call("POST", P + "/rooms/109/action", { action: "check_in", walkIn: true, resident: "Design Guest", departureAt: new Date(Date.now() + 2 * 86400000).toISOString() }, front);
    const code = (await call("POST", P + "/rooms/109/access-code", { hours: 24 }, front)).j.code;
    browser = await chromium.launch();

    // ================= Modern Maiki: the design system and the portal shell
    const signedIn = async (opts) => {
      const pg = await browser.newPage(opts);
      await pg.goto(BASE + "/"); await pg.evaluate((t) => sessionStorage.setItem("maiki.token", t), admin);
      await pg.reload(); await pg.waitForSelector("main h1", { timeout: 20000 });
      return pg;
    };
    const d = await signedIn({ viewport: { width: 1440, height: 900 } });
    // every text colour on every surface it sits on, and white on the filled buttons: 4.5:1 or better, both themes
    for (const theme of ["dark", "light"]) {
      const low = await d.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        const css = getComputedStyle(document.documentElement);
        const hex = (n) => { const v = css.getPropertyValue("--color-" + n).trim(); return /^#[0-9a-f]{3}$/i.test(v) ? "#" + [...v.slice(1)].map((c) => c + c).join("") : v; };
        const lum = (h) => { const v = h.replace("#", ""); const c = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
        const pairs = [];
        // every text colour on the page and on cards; the main text colours also on hover/selected rows and in fields
        for (const text of ["fg", "mute", "aqua", "gold", "red-soft", "amber-soft", "teal-soft", "green"]) for (const bg of ["panel", "deep"]) pairs.push([text, bg]);
        for (const text of ["fg", "mute"]) for (const bg of ["raised", "field"]) pairs.push([text, bg]);
        pairs.push(["#ffffff", "primary"], ["#ffffff", "primary-hover"], ["#ffffff", "danger"], ["#ffffff", "violet-strong"], ["ink", "gold"]);
        const out = pairs.map(([t, b]) => { const tc = t.startsWith("#") ? t : hex(t), bc = hex(b); return { pair: `${t} on ${b}`, tc, bc, r: Math.round(ratio(tc, bc) * 100) / 100, ok: /^#[0-9a-f]{6}$/i.test(tc) && /^#[0-9a-f]{6}$/i.test(bc) }; });
        delete document.documentElement.dataset.theme;
        // a colour the build left out is used nowhere (Tailwind keeps only the colours in use): nothing to read
        return out.filter((x) => (x.ok && x.r < 4.5) || (!x.ok && x.tc && x.bc)); // too faint, or a value that is not a plain colour
      }, theme);
      T(`every text colour reads at 4.5:1 or better on every surface (${theme} theme)`, low.length === 0, JSON.stringify(low));
    }
    const face = await d.evaluate(async () => { const h = document.querySelector("main h1"); await document.fonts.ready; return { family: getComputedStyle(h).fontFamily, loaded: [...document.fonts].some((f) => /Plus Jakarta Sans/.test(f.family) && f.status === "loaded") }; });
    T("page titles use the Modern Maiki display face, bundled with the app", /Plus Jakarta Sans/.test(face.family) && face.loaded, JSON.stringify(face));
    const groups = await d.locator(".nav > div > div:first-child").allInnerTexts();
    T("the sidebar is grouped: Operations, Property systems, Insight, Account", JSON.stringify(groups.map((s) => s.trim()).filter(Boolean)) === JSON.stringify(["Operations", "Property systems", "Insight", "Account"]), JSON.stringify(groups));
    T("the water stays calm on work screens: no light rays or bubbles in the portal", (await d.locator(".uw-ray, .uw-bubble").count()) === 0);
    T("...while the waves still move", /wave-drift/.test(await d.evaluate(() => getComputedStyle(document.querySelector(".surface-layer svg")).animationName)));
    await d.keyboard.press("Tab");
    const ring = await d.evaluate(() => { const s = getComputedStyle(document.activeElement); return { tag: document.activeElement.tagName, style: s.outlineStyle, width: parseFloat(s.outlineWidth), shadow: s.boxShadow, dur: s.transitionDuration }; });
    // an outline, or for fields the focus ring drawn as a shadow
    T("the keyboard focus shows a clear ring", ring.tag !== "BODY" && ((ring.style !== "none" && ring.width >= 2) || /rgb/.test(ring.shadow || "")), JSON.stringify(ring));
    const wide = [];
    for (const w of [1920, 1440, 1024, 768, 390, 360]) {
      await d.setViewportSize({ width: w, height: 900 });
      for (const h of ["#/overview", "#/support", "#/rooms", "#/media", "#/settings"]) {
        await d.evaluate((x) => { location.hash = x; }, h); await d.waitForTimeout(700);
        if (await d.evaluate(() => document.documentElement.scrollWidth > innerWidth)) wide.push(`${h} at ${w}`);
      }
    }
    T("no sideways scrolling on the main portal pages from 360 to 1920 px", wide.length === 0, wide.join(", "));
    // every portal page: labels in sentence case (no shouting capitals), one layer of cards, big figures in the display face
    await d.setViewportSize({ width: 1440, height: 900 });
    const caps = [], nested = [], figures = [];
    for (const h of ["#/overview", "#/support", "#/rooms", "#/cleaning", "#/facilities", "#/network", "#/energy", "#/media", "#/reports", "#/integrations", "#/settings", "#/admin", "#/setup", "#/audit", "#/access"]) {
      await d.evaluate((x) => { location.hash = x; }, h); await d.waitForTimeout(1200);
      const r = await d.evaluate(() => {
        const seen = [...document.querySelectorAll("main *")].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.getClientRects().length);
        const shout = seen.filter((e) => getComputedStyle(e).textTransform === "uppercase" && !e.closest(".priority-badge")).map((e) => e.tagName.toLowerCase() + "." + String(e.className).split(" ").slice(0, 3).join(".") + " \"" + e.textContent.trim().slice(0, 24) + "\"");
        const inner = [...document.querySelectorAll("main :is(.glass, .card) :is(.glass, .card)")].filter((e) => e.getClientRects().length && getComputedStyle(e).boxShadow !== "none" && !e.matches("[role=dialog], .fixed, .absolute")).map((e) => e.className.slice(0, 40));
        const big = seen.filter((e) => parseFloat(getComputedStyle(e).fontSize) >= 26 && /^[\d.,%\s]+$/.test(e.textContent.trim()) && !/Plus Jakarta/.test(getComputedStyle(e).fontFamily)).map((e) => e.textContent.trim());
        return { shout, inner, big };
      });
      if (r.shout.length) caps.push(`${h}: ${r.shout.slice(0, 3).join(" | ")}`);
      if (r.inner.length) nested.push(`${h}: ${r.inner.slice(0, 2).join(" | ")}`);
      if (r.big.length) figures.push(`${h}: ${r.big.slice(0, 3).join(" | ")}`);
    }
    T("portal labels are in sentence case, never spaced capitals", caps.length === 0, caps.join(" ; "));
    T("no card sits inside another card with its own shadow", nested.length === 0, nested.join(" ; "));
    T("big figures use the display face", figures.length === 0, figures.join(" ; "));
    await d.close();
    const still = await signedIn({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    T("with reduced motion asked for, the water stands still", await still.evaluate(() => getComputedStyle(document.querySelector(".surface-layer svg")).animationName === "none" && getComputedStyle(document.querySelector(".uw-caustics")).animationName === "none"));
    await still.close();
    const ph = await signedIn({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const tabs = await ph.locator(".tabbar a, .tabbar button").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    T("the phone tab bar's buttons are at least 44 px tall", tabs.length >= 2 && tabs.every((h) => h >= 44), JSON.stringify(tabs));
    const btns = await ph.locator("main .btn:visible").evaluateAll((els) => els.filter((e) => !/\bmin-h-8\b/.test(e.className)).map((e) => ({ t: e.textContent.trim().slice(0, 20), h: Math.round(e.getBoundingClientRect().height) })));
    T("standard buttons are at least 44 px tall on a touch screen", btns.length >= 1 && btns.every((b) => b.h >= 44), JSON.stringify(btns));
    await ph.close();

    // ================= the guest Order tab on a phone (390 px)
    const g = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await g.goto(BASE + "/guest?r=109"); await g.fill("input[placeholder='XXXX-XXXX']", code); await g.click("button:has-text('Open my room')");
    await g.locator("button:has-text('Order')").first().click({ timeout: 20000 });
    await g.waitForSelector("[data-item='2']", { timeout: 20000 });
    const chip = await box(g, ".chips button");
    T("category buttons are at least 44 px tall on a phone", chip && chip.height >= 44, JSON.stringify(chip));
    const plus = await box(g, "[data-item='2'] button");
    T("the menu's add buttons are at least 44 px", plus && plus.width >= 44 && plus.height >= 44, JSON.stringify(plus));
    await g.click("[data-item='2'] button");
    await g.click("[data-item='1'] button");
    await g.waitForSelector("#o-pick");
    const opt = await box(g, "#o-pick [data-choice] button");
    T("choice buttons are at least 44 px tall", opt && opt.height >= 44, JSON.stringify(opt));
    await g.click("#o-pick button:has-text('Add to my order')");
    T("adding before the required choice says what to choose, instead of a greyed-out button", await g.locator("[data-choice-needed]").isVisible() && /choose your side first/i.test(await g.locator("[data-choice-needed]").innerText()));
    T("...and marks that choice", (await g.locator("#o-pick [data-choice][data-missing]").count()) === 1);
    T("...and adds nothing yet", (await g.locator("#o-basket li").count()) === 1);
    await g.click("#o-pick button:has-text('Rice')");
    T("choosing clears the message", !(await g.locator("[data-choice-needed]").isVisible()));
    await g.click("#o-pick button:has-text('Add to my order')");
    await g.waitForFunction(() => document.querySelectorAll("#o-basket li").length === 2);
    const fit = await g.evaluate(() => {
      const card = document.querySelector("#o-basket .sheet").getBoundingClientRect();
      return [...document.querySelectorAll("#o-basket li")].map((li) => { const p = li.lastElementChild.getBoundingClientRect(); return { right: Math.round(p.right), card: Math.round(card.right), screen: innerWidth, text: li.lastElementChild.textContent }; });
    });
    T("every basket price stays inside its card on a 390 px phone, long names included", fit.every((x) => x.right <= x.card && x.right <= x.screen && /KES/.test(x.text)), JSON.stringify(fit));
    const less = await box(g, "#o-basket [aria-label='One less']");
    T("the basket's − and + buttons are at least 44 px", less && less.width >= 44 && less.height >= 44, JSON.stringify(less));
    T("no sideways scrolling on the Order tab", await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth + 1));
    await g.fill("#o-phone", "0712");
    await g.click("#o-basket button:has-text('Pay')");
    T("a short M-PESA number is marked on the field, with the reason under it", (await g.getAttribute("#o-phone", "aria-invalid")) === "true" && /M-PESA phone number/.test(await g.locator("#o-phone-err").innerText()));
    T("...the field gets the focus", await g.evaluate(() => document.activeElement && document.activeElement.id === "o-phone"));
    T("...and nothing is sent to Maiki POS", pos.orders === 0);
    await g.fill("#o-phone", "0712345678");
    T("typing clears the field's error", (await g.getAttribute("#o-phone", "aria-invalid")) === null && (await g.locator("#o-phone-err").count()) === 0);
    const times = await g.locator("text=/M-PESA · /").allInnerTexts();
    T("order times read in minutes, whether Maiki POS sends its own format or an ISO time", times.length === 2 && times.every((x) => /min ago/.test(x) && !/NaN/.test(x)), JSON.stringify(times));
    await g.close();

    // ================= the film converter card on a phone
    const saved = await call("POST", P + "/media/store", { url: `http://127.0.0.1:${STORE_PORT}`, password: STORE_PASSWORD }, admin);
    T("(setup) the media server is saved for the property", saved.s === 200, JSON.stringify(saved.j).slice(0, 120));
    const CV = path.join(STORE_DIR, "library", ".convert"); fs.mkdirSync(CV, { recursive: true }); fs.writeFileSync(path.join(CV, "checked"), "");
    const at = new Date().toISOString(), F = (f, state) => ({ file: "prop_kilimani/" + f, state });
    fs.writeFileSync(path.join(CV, "status.json"), JSON.stringify({ version: 1, updatedAt: at, state: "converting", everyMin: 10, keepOriginals: false,
      current: { file: "prop_kilimani/Sinners.2025.1080p.WEBRip.x265.10bit.AAC5.1-[YTS.MX].mkv", how: "picture hevc yuv420p10le to H.264, sound copied", startedAt: at, elapsedS: 4380, lengthS: 8220, doneS: 3040, pct: 36, etaS: 7800, speed: "0.69x" },
      files: [F("Avatar (2022).mp4", "ready"), F("Sinners (2025).mkv", "converting")],
      recent: [{ at, tookS: 151, lengthS: 11558, how: "picture copied, sound copied", file: "prop_kilimani/Avatar.The.Way.Of.Water.2022.1080p.WEBRip.x264.AAC5.1-[YTS.MX].mp4" }], flagged: [] }));
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await p.goto(BASE + "/"); await p.evaluate((t) => sessionStorage.setItem("maiki.token", t), admin);
    await p.reload(); await p.waitForSelector(".nav", { timeout: 20000 });
    await p.click(".nav a:has-text('Media')");
    await p.locator("button:has-text('Library'), [role=tab]:has-text('Library')").first().click({ timeout: 20000 });
    await p.waitForSelector(".media-converter .converter-current", { timeout: 20000 });
    await p.setViewportSize({ width: 390, height: 900 });
    T("the film being converted shows its name, not the downloaded file name", (await p.locator(".converter-title").innerText()).trim() === "Sinners (2025)");
    T("...with the time left as the main line", /^About 2 h 10 min left$/.test((await p.locator(".converter-left").innerText()).trim()), await p.locator(".converter-left").innerText());
    const detail = p.locator(".converter-detail");
    T("...and the technical detail folded away until asked for", !(await detail.locator("li").first().isVisible()) && /hevc/.test(await detail.evaluate((d) => d.textContent)));
    await p.locator(".converter-recent summary").click();
    T("films converted recently show their names too", (await p.locator(".converter-recent li .font-medium").first().innerText()).trim() === "Avatar The Way Of Water (2022)");
    const bars = await p.locator(".media-converter [role=progressbar]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    T("both progress bars are named for screen readers", bars.length === 2 && bars[0] === "Films ready" && /^Converting Sinners \(2025\)$/.test(bars[1]), JSON.stringify(bars));
    T("no sideways scrolling with the converter card on a phone", await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.close();
  } catch (e) {
    T("the design checks ran to the end", false, e.stack);
  } finally {
    try { await browser?.close(); } catch {}
    for (const k of kids) try { k.kill(); } catch {}
    posServer.close();
    try { fs.rmSync(STORE_DIR, { recursive: true, force: true }); } catch {}
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
