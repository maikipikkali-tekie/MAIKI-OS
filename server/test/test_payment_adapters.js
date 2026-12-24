// Mobile money through the adapters, against stand-ins for the M-Pesa Daraja and Airtel Africa sandboxes in this
// process: the payment prompt, callbacks that are only believed after our own status query, the background checks,
// time-outs, refusals, a payment taken twice, and the daily reconciliation with its Finance view.
// Each sandbox test phone plays one story (see PHONES). Usage: node --no-warnings test/test_payment_adapters.js
const http = require("http");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const TD = require("../lib/testdb");
const ROOT = path.join(__dirname, "..");
process.chdir(ROOT);
const PORT = 4490, DARAJA = 4491, AIRTEL = 4492, BASE = `http://localhost:${PORT}`;
const KEYS = { shortcode: "174379", passkey: "pk-" + Math.random().toString(36).slice(2), consumerKey: "ck-test", consumerSecret: "cs-" + Math.random().toString(36).slice(2), clientId: "ai-test", clientSecret: "as-" + Math.random().toString(36).slice(2) };
const SITES = { prop_kilimani: {
  mpesa: { adapter: "daraja", base: `http://127.0.0.1:${DARAJA}`, shortcode: KEYS.shortcode, passkey: KEYS.passkey, consumerKey: KEYS.consumerKey, consumerSecret: KEYS.consumerSecret },
  airtel: { adapter: "airtel", base: `http://127.0.0.1:${AIRTEL}`, clientId: KEYS.clientId, clientSecret: KEYS.clientSecret } } };
const ENV = { ...process.env, ...TD.fresh("test_payment_adapters"), PORT: String(PORT), MAIKI_DEV_LOGIN: "1", MAIKI_API_RATE: "20000", MAIKI_LOGIN_RATE: "5000", MAIKI_PUSH: "off",
  MAIKI_NOTIFY_INTERVAL_MS: "3600000", MAIKI_APP_URL: BASE, MAIKI_PAYMENT_SITES: JSON.stringify(SITES),
  MAIKI_PAYMENT_CHECK_MS: "200", MAIKI_PAYMENT_CHECK_SCALE: "0.01", MAIKI_PAYMENT_TIMEOUT_MIN: "0.05" };
let pass = 0, fail = 0;
const T = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x && !c ? "  " + x : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(150); } };
const api = (method, p, body, token, base = BASE) => new Promise((resolve, reject) => {
  const d = body === undefined ? null : JSON.stringify(body), u = new URL(p, base);
  const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } },
    (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => { let j = {}; try { j = JSON.parse(b || "{}"); } catch {} resolve({ s: res.statusCode, j, raw: b }); }); });
  r.on("error", reject); if (d) r.write(d); r.end();
});
function sql(q, params = []) {
  const out = execFileSync(process.execPath, ["--no-warnings", "-e", `const db=require('./db/connection');(async()=>{const q=process.env.Q,p=JSON.parse(process.env.P);
    const rows=/^\\s*select/i.test(q)?await db.all(q,p):(await db.run(q,p),[]);console.log('@@'+JSON.stringify({rows}))})().catch(e=>console.log('@@'+JSON.stringify({error:e.message})))`],
    { env: { ...ENV, Q: q, P: JSON.stringify(params) }, cwd: ROOT }).toString();
  const r = JSON.parse(out.split("\n").find((l) => l.startsWith("@@")).slice(2));
  if (r.error) throw new Error(r.error);
  return r.rows;
}
const body = (req) => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b || "{}")); } catch { ok(null); } }); });
const send = (res, status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };

// ---------------------------------------------------------------- the Daraja stand-in
// The payer's phone decides what happens: 2547000000NN.
const PHONES = { pays: "0700000001", cancels: "0700000002", quiet: "0700000003", never: "0700000004", liar: "0700000005", refused: "0700000009" };
const daraja = { pushes: [], queries: 0, tokens: 0, expireOnce: false, state: new Map() };
const darajaServer = http.createServer(async (req, res) => {
  const b = req.method === "POST" ? await body(req) : null;
  if (req.url.startsWith("/oauth/v1/generate")) {
    const ok = req.headers.authorization === "Basic " + Buffer.from(`${KEYS.consumerKey}:${KEYS.consumerSecret}`).toString("base64");
    daraja.tokens++;
    return ok ? send(res, 200, { access_token: "dt-" + daraja.tokens, expires_in: "3599" }) : send(res, 400, { errorCode: "400.008.01" });
  }
  if (!/^Bearer dt-\d+$/.test(req.headers.authorization || "")) return send(res, 401, { errorCode: "404.001.03", errorMessage: "Invalid Access Token" });
  if (daraja.expireOnce) { daraja.expireOnce = false; return send(res, 401, { errorCode: "404.001.03", errorMessage: "Invalid Access Token" }); }
  const goodPassword = b && b.Password === Buffer.from(`${KEYS.shortcode}${KEYS.passkey}${b.Timestamp}`).toString("base64") && /^\d{14}$/.test(b.Timestamp);
  if (req.url === "/mpesa/stkpush/v1/processrequest") {
    daraja.pushes.push(b);
    if (!goodPassword) return send(res, 400, { errorCode: "400.002.02", errorMessage: "Invalid password" });
    if (b.PartyA === "254700000009") return send(res, 500, { errorCode: "500.001.1001", errorMessage: "Unable to lock subscriber" });
    const id = "ws_CO_" + daraja.pushes.length;
    const story = Object.keys(PHONES).find((k) => "254" + PHONES[k].slice(1) === b.PartyA);
    daraja.state.set(id, { story, amount: b.Amount, url: b.CallBackURL });
    send(res, 200, { MerchantRequestID: "m-" + id, CheckoutRequestID: id, ResponseCode: "0", ResponseDescription: "Success. Request accepted for processing", CustomerMessage: "Success" });
    const st = daraja.state.get(id);
    if (story === "pays") setTimeout(() => callBack(id, 0, { Amount: b.Amount, MpesaReceiptNumber: "RCP" + daraja.pushes.length }), 150);
    if (story === "cancels") setTimeout(() => callBack(id, 1032), 150);
    st.queries = 0;
    return;
  }
  if (req.url === "/mpesa/stkpushquery/v1/query") {
    daraja.queries++;
    const st = daraja.state.get(b && b.CheckoutRequestID);
    if (!goodPassword || !st) return send(res, 400, { errorCode: "400.002.02", errorMessage: "Invalid CheckoutRequestID" });
    st.queries++;
    const processing = () => send(res, 500, { requestId: "r", errorCode: "500.001.1001", errorMessage: "The transaction is being processed" });
    if (st.story === "never" || st.story === "liar") return processing();
    if (st.story === "quiet" && st.queries < 2) return processing();
    const code = st.story === "cancels" ? "1032" : "0";
    return send(res, 200, { ResponseCode: "0", MerchantRequestID: "m-" + b.CheckoutRequestID, CheckoutRequestID: b.CheckoutRequestID, ResultCode: code, ResultDesc: code === "0" ? "The service request is processed successfully." : "Request cancelled by user" });
  }
  send(res, 404, {});
});
function callBack(id, code, items) {
  const st = daraja.state.get(id);
  const cb = { Body: { stkCallback: { MerchantRequestID: "m-" + id, CheckoutRequestID: id, ResultCode: code, ResultDesc: code ? "Request cancelled by user" : "The service request is processed successfully.",
    ...(items ? { CallbackMetadata: { Item: Object.entries(items).map(([Name, Value]) => ({ Name, Value })) } } : {}) } } };
  return api("POST", st.url, cb);
}

// ---------------------------------------------------------------- the Airtel stand-in
const airtel = { payments: [], enquiries: 0, state: new Map() };
const airtelServer = http.createServer(async (req, res) => {
  const b = req.method === "POST" ? await body(req) : null;
  if (req.url === "/auth/oauth2/token") return b && b.client_id === KEYS.clientId && b.client_secret === KEYS.clientSecret && b.grant_type === "client_credentials"
    ? send(res, 200, { access_token: "at-1", expires_in: "180", token_type: "bearer" }) : send(res, 401, {});
  if (req.headers.authorization !== "Bearer at-1" || req.headers["x-country"] !== "KE" || req.headers["x-currency"] !== "KES") return send(res, 401, {});
  if (req.url === "/merchant/v1/payments/" && req.method === "POST") {
    airtel.payments.push(b);
    airtel.state.set(b.transaction.id, { msisdn: b.subscriber.msisdn, amount: b.transaction.amount, n: 0 });
    return send(res, 200, { data: { transaction: { id: b.transaction.id, status: "Success." } }, status: { code: "200", message: "Success.", result_code: "ESB000010", success: true } });
  }
  const m = /^\/standard\/v1\/payments\/(.+)$/.exec(req.url);
  if (m && req.method === "GET") {
    airtel.enquiries++;
    const st = airtel.state.get(decodeURIComponent(m[1]));
    if (!st) return send(res, 404, { status: { success: false } });
    st.n++;
    const status = st.msisdn === "733000002" ? "TF" : st.n < 2 ? "TIP" : "TS";
    return send(res, 200, { data: { transaction: { id: decodeURIComponent(m[1]), status, message: status, airtel_money_id: status === "TS" ? "MP" + st.amount + "X" : "" } }, status: { code: "200", success: true } });
  }
  send(res, 404, {});
});

(async () => {
  // ---------------------------------------------------------------- the settings, on their own
  const config = require("../lib/payments/config");
  const refused = (s) => { try { config.parse(JSON.stringify(s)); return null; } catch (e) { return e.message; } };
  let msg = refused({ p: { mpesa: { ...SITES.prop_kilimani.mpesa, base: "https://api.safaricom.co.ke" } } });
  T("a live M-Pesa address is refused: sandbox only in this version", /live address/.test(msg || ""), msg);
  msg = refused({ p: { airtel: { ...SITES.prop_kilimani.airtel, base: "https://openapi.airtel.africa" } } });
  T("so is a live Airtel address", /live address/.test(msg || ""), msg);
  msg = refused({ p: { mpesa: { adapter: "daraja", shortcode: "1", consumerKey: "k", consumerSecret: KEYS.consumerSecret } } });
  T("missing keys are named, and no key is repeated in the message", /missing passkey/.test(msg || "") && !msg.includes(KEYS.consumerSecret), msg);
  T("a provider given the wrong adapter is refused", /needs "adapter": "airtel"/.test(refused({ p: { airtel: { ...SITES.prop_kilimani.mpesa } } }) || ""));
  T("broken settings never echo themselves", !/cs-/.test(refused("{nope") || "") && /JSON/.test(refused("{nope") || ""));
  T("plain http to another machine is refused", /https/.test(refused({ p: { mpesa: { ...SITES.prop_kilimani.mpesa, base: "http://sandbox.safaricom.co.ke" } } }) || ""));

  await new Promise((ok) => darajaServer.listen(DARAJA, "127.0.0.1", ok));
  await new Promise((ok) => airtelServer.listen(AIRTEL, "127.0.0.1", ok));
  const logs = [];
  const srv = spawn(process.execPath, ["--no-warnings", "server.js"], { env: ENV, cwd: ROOT });
  srv.stdout.on("data", (d) => logs.push(String(d))); srv.stderr.on("data", (d) => logs.push(String(d)));
  process.on("exit", () => { try { srv.kill("SIGKILL"); } catch {} });
  await TD.waitReady(PORT);
  const tok = async (u) => (await api("POST", "/v1/auth/login", { userId: u })).j.token;
  const fd = await tok("u_frontdesk"), mgr = await tok("u_manager"), hk = await tok("u_housekeeping");
  const K = "/v1/properties/prop_kilimani";
  const bill = async (amount = 1500) => (await api("POST", `${K}/invoices`, { category: "utility", amount, description: "test" }, fd)).j.invoice;
  const pay = (inv, provider, phone) => api("POST", `/v1/invoices/${inv.id}/pay`, { provider, phoneNumber: phone }, fd);
  const attemptOf = (id) => sql("SELECT * FROM payment_attempts WHERE id = ?", [id])[0];
  const invoiceOf = (id) => sql("SELECT * FROM invoices WHERE id = ?", [id])[0];

  // ---------------------------------------------------------------- M-Pesa
  let inv = await bill();
  let r = await pay(inv, "mpesa", PHONES.pays);
  const push = daraja.pushes.at(-1);
  T("M-Pesa: the payment prompt goes to Daraja, signed with the passkey, for the whole bill", r.s === 202 && push && push.Amount === 1500 && push.PartyA === "254700000001" && push.BusinessShortCode === KEYS.shortcode && push.TransactionType === "CustomerPayBillOnline", JSON.stringify(r.j));
  const cbUrl = new URL(push.CallBackURL);
  T("the callback address is this property's own secret address", cbUrl.origin === BASE && /^\/v1\/webhooks\/mpesa\/prop_kilimani\/[0-9a-f]{40}$/.test(cbUrl.pathname), push.CallBackURL);
  let a = await until(() => { const x = attemptOf(r.j.paymentAttemptId); return x.status === "success" && x; });
  T("the payer pays: the callback comes, Daraja confirms it, and the bill is paid", a && invoiceOf(inv.id).status === "paid" && Number(invoiceOf(inv.id).received) === 1500, JSON.stringify(attemptOf(r.j.paymentAttemptId)));
  T("the M-Pesa receipt number is kept, marked as sandbox", a && a.provider_reference === `sandbox:mpesa:RCP${daraja.pushes.length}`, a && a.provider_reference);
  T("it was confirmed by our own query, not by the callback alone", daraja.queries >= 1);

  // forged and wrong callbacks
  inv = await bill(2000);
  r = await pay(inv, "mpesa", PHONES.liar);
  const liarId = daraja.pushes.at(-1).CheckoutRequestID || `ws_CO_${daraja.pushes.length}`;
  const liarUrl = daraja.pushes.at(-1).CallBackURL;
  const forged = (amount) => ({ Body: { stkCallback: { CheckoutRequestID: `ws_CO_${daraja.pushes.length}`, ResultCode: 0, ResultDesc: "ok", CallbackMetadata: { Item: [{ Name: "Amount", Value: amount }, { Name: "MpesaReceiptNumber", Value: "FAKE1" }] } } } });
  let cb = await api("POST", liarUrl, forged(2000));
  await sleep(400);
  T("a forged 'paid' callback does not pay the bill while Daraja says it is still processing", cb.s === 200 && invoiceOf(inv.id).status !== "paid" && attemptOf(r.j.paymentAttemptId).status === "pending", JSON.stringify(cb.j) + liarId);
  cb = await api("POST", liarUrl, forged(1));
  T("a callback with the wrong amount is refused outright", cb.s === 200 && invoiceOf(inv.id).status !== "paid" && sql("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'webhook.rejected' AND CAST(details AS TEXT) LIKE '%mismatch%'")[0].n >= 1);
  cb = await api("POST", liarUrl.replace(/[0-9a-f]{40}$/, "0".repeat(40)), forged(2000));
  T("a callback to a guessed address is not found", cb.s === 404 && invoiceOf(inv.id).status !== "paid");
  cb = await api("POST", liarUrl.replace("prop_kilimani", "prop_other"), forged(2000));
  T("...and one sent to another property's address is not found either", cb.s === 404);
  cb = await api("POST", liarUrl, { Body: { stkCallback: { CheckoutRequestID: "ws_CO_999", ResultCode: 0 } } });
  T("a callback for a payment we never started changes nothing", cb.s === 200 && cb.j.ResultDesc === "Accepted");

  // cancelled on the phone
  inv = await bill(700);
  r = await pay(inv, "mpesa", PHONES.cancels);
  a = await until(() => { const x = attemptOf(r.j.paymentAttemptId); return x.status === "failed" && x; });
  T("the payer cancels: the attempt fails with Daraja's code, and the bill can be paid again", a && a.result_code === "1032" && (await pay(inv, "mpesa", PHONES.pays)).s === 202, JSON.stringify(attemptOf(r.j.paymentAttemptId)));
  await until(() => invoiceOf(inv.id).status === "paid");

  // no callback at all: the background check finds it
  inv = await bill(900);
  r = await pay(inv, "mpesa", PHONES.quiet);
  a = await until(() => { const x = attemptOf(r.j.paymentAttemptId); return x.status === "success" && x; });
  T("no callback: the background check asks Daraja and settles it", a && invoiceOf(inv.id).status === "paid" && Number(a.checks) >= 2, JSON.stringify(attemptOf(r.j.paymentAttemptId)));

  // never answered: timed out, and the bill is free to be paid another way
  inv = await bill(1100);
  r = await pay(inv, "mpesa", PHONES.never);
  const neverId = r.j.paymentAttemptId;
  a = await until(() => { const x = attemptOf(neverId); return x.status === "timeout" && x; }, 12000);
  T("no final answer within the time limit: timed out, and the bill can be paid again", a && invoiceOf(inv.id).status === "failed" && Number(invoiceOf(inv.id).received) === 0, JSON.stringify(attemptOf(neverId)));

  // refusals at the start
  const cents = await bill(150.5);
  r = await pay(cents, "mpesa", PHONES.pays);
  T("M-Pesa takes whole shillings: a bill with cents is refused, and is not left waiting", r.s === 400 && r.j.error === "whole_shillings" && Number(invoiceOf(cents.id).received) === 0 && !sql("SELECT id FROM payment_attempts WHERE invoice_id = ? AND status IN ('initiated','pending')", [cents.id]).length, JSON.stringify(r.j));
  inv = await bill(800);
  r = await pay(inv, "mpesa", PHONES.refused);
  T("Daraja refuses the prompt: the till says so, and the bill is not left waiting", r.s === 502 && r.j.error === "provider_refused" && !sql("SELECT id FROM payment_attempts WHERE invoice_id = ? AND status IN ('initiated','pending')", [inv.id]).length, JSON.stringify(r.j));
  daraja.expireOnce = true;
  const tokensBefore = daraja.tokens;
  inv = await bill(600);
  r = await pay(inv, "mpesa", PHONES.pays);
  T("an expired Daraja token is replaced and the prompt sent once", r.s === 202 && daraja.tokens === tokensBefore + 1, `${r.s} ${daraja.tokens - tokensBefore}`);
  await until(() => invoiceOf(inv.id).status === "paid");

  // ---------------------------------------------------------------- Airtel
  inv = await bill(1300);
  r = await pay(inv, "airtel_money", "0733000001");
  const ap = airtel.payments.at(-1);
  T("Airtel: the collection request names our attempt, the number without +254, and the amount", r.s === 202 && ap && ap.transaction.id === r.j.paymentAttemptId && ap.subscriber.msisdn === "733000001" && ap.transaction.amount === 1300, JSON.stringify(ap));
  a = await until(() => { const x = attemptOf(r.j.paymentAttemptId); return x.status === "success" && x; });
  T("in progress, then paid: the enquiry settles it, with Airtel's money id", a && invoiceOf(inv.id).status === "paid" && a.provider_reference === "sandbox:airtel_money:MP1300X", JSON.stringify(attemptOf(r.j.paymentAttemptId)));
  inv = await bill(400);
  r = await pay(inv, "airtel_money", "0733000002");
  a = await until(() => { const x = attemptOf(r.j.paymentAttemptId); return x.status === "failed" && x; });
  T("Airtel says failed (TF): the attempt fails and the bill is free again", a && a.result_code === "TF" && invoiceOf(inv.id).status === "failed");

  // ---------------------------------------------------------------- paid twice, and the reconciliation
  inv = await bill(1000);
  r = await pay(inv, "mpesa", PHONES.never);
  const twiceId = r.j.paymentAttemptId;
  sql("UPDATE invoices SET received = amount, status = 'paid' WHERE id = ?", [inv.id]); // paid in cash meanwhile
  daraja.state.get(`ws_CO_${daraja.pushes.length}`).story = "pays"; // ...and then the phone payment went through too
  a = await until(() => { const x = attemptOf(twiceId); return x.status === "success" && x; }, 12000);
  T("a payment that goes through after the bill was paid another way is recorded, not applied twice", a && /paid twice/.test(a.result_desc || "") && Number(invoiceOf(inv.id).received) === 1000, JSON.stringify(attemptOf(twiceId)));
  const inbox = await api("GET", "/v1/me/inbox", undefined, mgr);
  T("the manager is told to refund one", (inbox.j.items || []).some((x) => x.title === "A payment was taken twice"));

  const broken = await bill(1200);
  sql("INSERT INTO payment_attempts (id, invoice_id, provider, phone_last4, status, initiated_by, adapter, request_id, amount, provider_reference) VALUES ('pay_broken', ?, 'mpesa', '0001', 'success', 'u_frontdesk', 'daraja', 'ws_broken', 1200, 'sandbox:mpesa:BROKEN')", [broken.id]);
  r = await api("POST", `${K}/payments/reconciliation`, {}, mgr);
  const kinds = (r.j.run && r.j.run.details.issues || []).map((i) => i.kind);
  T("Run now: the reconciliation finds the payment taken but not applied, and the one taken twice", r.s === 200 && kinds.includes("paid_not_applied") && kinds.includes("paid_twice"), JSON.stringify(r.j).slice(0, 300));
  T("...and lists the never-answered attempt as unconfirmed", kinds.includes("unconfirmed"));
  r = await api("GET", `${K}/payments/reconciliation`, undefined, mgr);
  T("the Finance view shows the runs and the adapters, never a key", r.s === 200 && r.j.runs.length >= 1 && r.j.adapters.mpesa.adapter === "daraja" && r.j.adapters.mpesa.sandbox === true && r.j.adapters.airtel_money.adapter === "airtel" && !r.raw.includes(KEYS.passkey) && !r.raw.includes(KEYS.consumerSecret) && !r.raw.includes(KEYS.clientSecret));
  T("housekeeping cannot see it", (await api("GET", `${K}/payments/reconciliation`, undefined, hk)).s === 403);
  const other = await api("GET", "/v1/properties/prop_other/payments/reconciliation", undefined, mgr);
  T("another property's view is not there for this manager", [403, 404].includes(other.s));
  const notes = await api("GET", "/v1/me/inbox", undefined, mgr);
  T("issues found: the manager is told in the inbox", (notes.j.items || []).some((x) => x.title === "Mobile money does not add up"));

  // ---------------------------------------------------------------- what must never leak
  const audit = JSON.stringify(sql("SELECT action, details FROM audit_log WHERE action LIKE 'payment.%' OR action LIKE 'webhook.%'"));
  const everything = audit + logs.join("");
  T("no key, passkey or token in the audit trail or the server log", ![KEYS.passkey, KEYS.consumerSecret, KEYS.clientSecret, "dt-1", "at-1"].some((k) => everything.includes(k)));
  T("every confirmation is in the audit trail", /payment\.confirmed/.test(audit) && /payment\.callback/.test(audit) && /payment\.timeout/.test(audit) && /payment\.paid_twice/.test(audit) && /payment\.reconciled/.test(audit));
  // production: the sandbox stays off without MAIKI_PAYMENTS_SANDBOX=1
  const prod = execFileSync(process.execPath, ["--no-warnings", "-e", "const c=require('./lib/payments/config');console.log(JSON.stringify([c.adapterFor('prop_kilimani','mpesa'),c.adapterFor('prop_other','mpesa')]))"],
    { env: { ...process.env, SQLITE_PATH: ":memory:", NODE_ENV: "production", MAIKI_PAYMENT_SITES: JSON.stringify(SITES), MAIKI_PAYMENTS_SANDBOX: "" }, cwd: ROOT }).toString().trim();
  T("on a production server the sandbox and the simulator both stay off unless MAIKI_PAYMENTS_SANDBOX=1", prod === "[null,null]", prod);

  srv.kill("SIGKILL");
  darajaServer.close(); airtelServer.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  TD.cleanup("test_payment_adapters");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
