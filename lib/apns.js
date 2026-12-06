// Native iOS push via Apple Push Notification service (APNs) over HTTP/2 with a
// JWT-signed auth token. This is how the installed Ingenium One app gets lead
// alerts, separate from the web-push path used by the home-screen website.
//
// Railway env needed:
//   APNS_KEY       the .p8 auth key contents (BEGIN PRIVATE KEY ... END)
//   APNS_KEY_ID    the Key ID from the Apple Developer portal
//   APNS_TEAM_ID   the Apple Team ID (e.g. 9B6T9327V6)
//   APNS_BUNDLE_ID optional, defaults to com.ingeniumone.app
//   APNS_HOST      optional, defaults to the production host
import http2 from "node:http2";
import crypto from "node:crypto";
import { save } from "./store.js";

const E = process.env;
const HOST = E.APNS_HOST || "https://api.push.apple.com";
const BUNDLE = E.APNS_BUNDLE_ID || "com.ingeniumone.app";

function keyPem() {
  let k = E.APNS_KEY || "";
  if (!k && E.APNS_KEY_B64) { try { k = Buffer.from(E.APNS_KEY_B64, "base64").toString("utf8"); } catch (e) {} }
  return k && k.includes("BEGIN") ? k.replace(/\\n/g, "\n") : k;
}

export function apnsConfigured() {
  return !!(keyPem() && E.APNS_KEY_ID && E.APNS_TEAM_ID);
}

function b64url(b) {
  return Buffer.from(b).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

let _jwt = null, _jwtAt = 0;
function authToken() {
  const now = Math.floor(Date.now() / 1000);
  if (_jwt && now - _jwtAt < 3000) return _jwt; // APNs tokens are valid ~1h; refresh well before
  const header = { alg: "ES256", kid: E.APNS_KEY_ID };
  const payload = { iss: E.APNS_TEAM_ID, iat: now };
  const signingInput = b64url(JSON.stringify(header)) + "." + b64url(JSON.stringify(payload));
  const sig = crypto.sign("sha256", Buffer.from(signingInput), { key: keyPem(), dsaEncoding: "ieee-p1363" });
  _jwt = signingInput + "." + b64url(sig);
  _jwtAt = now;
  return _jwt;
}

function sendOne(deviceToken, payload) {
  return new Promise((resolve) => {
    let client;
    try { client = http2.connect(HOST); } catch (e) { return resolve({ ok: false, err: e.message }); }
    client.on("error", (e) => resolve({ ok: false, err: e.message }));
    const aps = {
      alert: { title: payload.title, body: payload.body },
      sound: "default",
      "thread-id": payload.tag || "lead",
      "interruption-level": payload.level || "time-sensitive", // lead alerts cut through Focus (needs the Time Sensitive capability to be fully honored)
    };
    if (typeof payload.badge === "number") aps.badge = payload.badge;
    const body = JSON.stringify({ aps, url: payload.url || "", leadId: payload.leadId || "" });
    const req = client.request({
      ":method": "POST",
      ":path": `/3/device/${deviceToken}`,
      "authorization": `bearer ${authToken()}`,
      "apns-topic": BUNDLE,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
    });
    let status = 0, data = "";
    req.on("response", (h) => { status = h[":status"]; });
    req.on("data", (d) => { data += d; });
    req.on("end", () => { try { client.close(); } catch (e) {} resolve({ ok: status === 200, status, data }); });
    req.on("error", (e) => { try { client.close(); } catch (e2) {} resolve({ ok: false, err: e.message }); });
    req.setTimeout(10000, () => { try { req.close(); client.close(); } catch (e) {} resolve({ ok: false, err: "timeout" }); });
    req.end(body);
  });
}

// Store a device's APNs token on the agent (dedup, cap at 12 devices).
export function addNativeToken(agent, tkn) {
  if (!tkn || typeof tkn !== "string" || tkn.length < 32) return false;
  agent.apnsTokens = agent.apnsTokens || [];
  if (!agent.apnsTokens.includes(tkn)) agent.apnsTokens.push(tkn);
  if (agent.apnsTokens.length > 12) agent.apnsTokens = agent.apnsTokens.slice(-12);
  save();
  return true;
}

// Diagnostic: send a push to the agent's own devices and report what happened,
// so the dashboard "test notification" button can show why a buzz did/didn't arrive.
export async function pushNativeDiag(agent, payload) {
  const tokens = (agent && agent.apnsTokens) || [];
  const out = { configured: apnsConfigured(), devices: tokens.length, results: [] };
  if (!out.configured || !tokens.length) return out;
  for (const t of tokens) {
    const r = await sendOne(t, payload);
    let reason = r.ok ? "delivered to Apple (200)" : (r.status ? ("Apple said " + r.status) : ("error: " + (r.err || "unknown")));
    if (r.data) { try { const j = JSON.parse(r.data); if (j && j.reason) reason += " — " + j.reason; } catch (e) {} }
    out.results.push({ status: r.status || 0, reason });
  }
  return out;
}

// Fire-and-forget native push to all of an agent's app installs. Drops dead tokens.
export async function pushNativeToAgent(agent, payload) {
  if (!apnsConfigured() || !agent.apnsTokens || !agent.apnsTokens.length) return;
  const keep = [];
  await Promise.allSettled(agent.apnsTokens.map(async (t) => {
    const r = await sendOne(t, payload);
    const dead = r.status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/i.test(r.data || "");
    if (!dead) keep.push(t);
  }));
  if (keep.length !== agent.apnsTokens.length) { agent.apnsTokens = keep; save(); }
}
