// Shared logic ported from the single-agent card: profiles, products, settings, auth, sessions.
import crypto from "node:crypto";
import { db, save } from "./store.js";

// ---------- Content defaults ----------
export const DEFAULT_PROMISES = [
  { t: "Licensed and accountable.", d: "I'm regulated by the state. If I ever do you wrong, you can report me to the Department of Insurance — and that's how it should be." },
  { t: "I work for you, not one company.", d: "I shop multiple top-rated carriers to find the right coverage at the best price for your family." },
  { t: "Your money goes to the carrier only.", d: "Premiums are paid directly to the insurance company, never to me. I will never ask for cash, gift cards, Zelle, Cash App, wire transfers or crypto." },
  { t: "No pressure, ever.", d: "Nothing is final until you understand it and sign it. Take your time and ask every question." },
  { t: "Free-look guarantee.", d: "After your policy is delivered, you get a free-look period to cancel for a full refund. Your state sets how long it lasts." },
  { t: "I pick up the phone.", d: "Before and after the sale, when you need help with a claim or a change, you call me and I answer." },
];
export const DEFAULT_PRODUCTS = [
  { t: "Final Expense / Whole Life", d: "Permanent coverage that never expires, with guaranteed premiums and cash value you can borrow against. Covers funeral and end-of-life costs so your family isn't left with the bill. Simple approval, no big medical exam." },
  { t: "Term Life / Mortgage Protection", d: "Affordable protection for a set number of years, ideal while the kids are home or the mortgage is open, so your family keeps the house if something happens to you." },
  { t: "Indexed Universal Life (IUL)", d: "Lifelong protection with flexible premiums and cash value growth linked to a market index, with downside protection." },
  { t: "Annuities", d: "Coming soon. Turn savings into guaranteed, tax-deferred growth and retirement income you can't outlive — ask me and I'll let you know the moment it's available." },
  { t: "Health Insurance", d: "Coming soon. Ask me and I'll let you know the moment it's available in your state." },
];

// The title shown on the card. Licensed agents keep their real title; unlicensed
// agents never assert licensure, so an agent/producer title becomes "... in Training".
export function displayTitle(profile, licensed) {
  const t = String((profile && profile.title) || "").trim();
  if (licensed) return t || "Licensed Insurance Agent";
  // Unlicensed: never claim licensure. Keep an explicit non-licensed support title; otherwise "Field Associate".
  if (t && /associate|coordinator|assistant|trainee|training|candidate|support/i.test(t)) return t;
  return "Field Associate";
}

export function normalizeProfile(p = {}) {
  const digits = String(p.phone || "").replace(/[^\d]/g, "");
  return {
    name: String(p.name || "").trim().slice(0, 80),
    title: String(p.title || "Licensed Life Insurance Agent").trim().slice(0, 80),
    brand: String(p.brand || "Meridian Life Group").trim().slice(0, 80),
    phone: String(p.phone || "").trim().slice(0, 40),
    phoneTel: digits ? (digits.length === 10 ? "+1" + digits : "+" + digits) : "",
    email: String(p.email || "").trim().toLowerCase().slice(0, 120),
    website: cleanUrl(p.website || ""),
    address: String(p.address || "").trim().slice(0, 160),
    npn: String(p.npn || "").replace(/[^\dA-Za-z]/g, "").slice(0, 20),
    states: Array.isArray(p.states) ? p.states.map((s) => String(s).toUpperCase()).slice(0, 56) : [],
    promises: Array.isArray(p.promises) && p.promises.length ? p.promises.slice(0, 12).map((x) => ({ t: String(x.t || "").slice(0, 80), d: String(x.d || "").slice(0, 300) })) : DEFAULT_PROMISES,
    products: Array.isArray(p.products) && p.products.length ? p.products.slice(0, 12).map((x) => ({ t: String(x.t || "").slice(0, 60), d: String(x.d || "").slice(0, 300) })) : DEFAULT_PRODUCTS,
    socials: Array.isArray(p.socials) ? p.socials.map((x) => ({ type: String(x.type || "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 20), url: cleanUrl(x.url) })).filter((x) => x.type && x.url).slice(0, 14) : [],
  };
}
// Only allow safe http(s) (or tel:/mailto:) links on the public card.
function cleanUrl(u) {
  u = String(u || "").trim().slice(0, 300);
  if (!u) return "";
  if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
  if (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u)) return "https://" + u; // bare domain → https
  return "";
}

export const FIELDS = {
  phone: "Phone number (Call / Text)",
  email: "Email address",
  npn: "NPN / license number",
  states: "State license lookups",
  nipr: "NIPR national registry option",
  lastResort: "Last-resort verification options",
  products: "How I can help (products)",
  promise: "My promise to you",
};

export const DEFAULT_MESSAGE = "Hi {first}, it's {me}. Here's my digital card. You can verify my license and reach me anytime: {link}";
export const DEFAULT_SETTINGS = {
  defaultAudience: "prospect",
  sendMessage: DEFAULT_MESSAGE,
  mainLimited: false,
  audiences: {
    prospect: { label: "New prospects", fields: { phone: true, email: true, npn: false, states: true, nipr: false, lastResort: true, products: true, promise: true } },
    client:   { label: "Active clients", fields: { phone: true, email: true, npn: true, states: true, nipr: true, lastResort: true, products: true, promise: true } },
  },
};

// ---------------- Appearance (opt-in V2 card look) ----------------
// The canonical ordered list of card elements an agent can show/hide/reorder.
export const APPEARANCE_ELEMENTS = ["verify", "social", "quote", "qr", "office", "products", "promise"];
const APPEARANCE_STYLES = ["filled", "outlined"];
const APPEARANCE_SHAPES = ["14px", "999px", "6px"];      // rounded, pill, square
const APPEARANCE_FONTS = ["", "warm", "modern"];          // classic serif, warm serif, modern
const APPEARANCE_LAYOUTS = ["stack", "compact", "spot"];
const HEX = /^#[0-9a-fA-F]{6}$/;

export const DEFAULT_APPEARANCE = {
  color: "",        // full-color override; honored ONLY for individuals. "" = use the agency hue.
  color2: "",       // optional accent-light override (palette "pop"); honored ONLY for individuals. "" = derive from color.
  shade: 0,         // lightness shift within the SAME hue; any agent may use this (-4..+4, 0 = exact agency color)
  style: "filled",
  shape: "999px",
  font: "",
  layout: "stack",
  // elements: ordered list of { k, on }. Office off by default (no address yet).
  elements: APPEARANCE_ELEMENTS.map((k) => ({ k, on: k !== "office" })),
};

// ---- color math: keep the agency hue, let agents shift the shade ----
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function rgbToHex(r, g, b) { return "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join(""); }
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
  return [h, s, l];
}
function hslToHex(h, s, l) {
  let r, g, b;
  if (s === 0) { r = g = b = l; }
  else { const q = l < 0.5 ? l * (1 + s) : l + s - l * s; const p = 2 * l - q;
    const t = (x) => { if (x < 0) x += 1; if (x > 1) x -= 1; if (x < 1 / 6) return p + (q - p) * 6 * x; if (x < 1 / 2) return q; if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6; return p; };
    r = t(h + 1 / 3); g = t(h); b = t(h - 1 / 3); }
  return rgbToHex(r * 255, g * 255, b * 255);
}
function lift(hex, dl) { const [h, s, l] = rgbToHsl(...hexToRgb(hex)); return hslToHex(h, s, clamp(l + dl, 0.12, 0.92)); }

// Resolve the three card CSS-var colors from the agency accent + the agent's appearance.
// Agency agents are locked to the agency hue; `shade` nudges lightness. Individuals may fully override `color`.
export function resolveCardColors(agencyAccent, appearance, individual) {
  const a = normalizeAppearance(appearance);
  let base = agencyAccent && HEX.test(agencyAccent) ? agencyAccent : "#d4af37";
  if (individual && a.color && HEX.test(a.color)) base = a.color;
  if (a.shade) base = lift(base, a.shade * 0.05);   // ~5% lightness per step, hue preserved
  const light = (individual && a.color2 && HEX.test(a.color2)) ? a.color2 : lift(base, 0.16);
  return { main: base, light, dim: lift(base, -0.22) };
}

export function normalizeAppearance(x) {
  const d = structuredClone(DEFAULT_APPEARANCE);
  if (!x || typeof x !== "object") return d;
  if (typeof x.color === "string" && (x.color === "" || HEX.test(x.color))) d.color = x.color;
  if (typeof x.color2 === "string" && (x.color2 === "" || HEX.test(x.color2))) d.color2 = x.color2;
  if (Number.isFinite(x.shade)) d.shade = Math.max(-4, Math.min(4, Math.round(x.shade)));
  if (APPEARANCE_STYLES.includes(x.style)) d.style = x.style;
  if (APPEARANCE_SHAPES.includes(x.shape)) d.shape = x.shape;
  if (APPEARANCE_FONTS.includes(x.font)) d.font = x.font;
  if (APPEARANCE_LAYOUTS.includes(x.layout)) d.layout = x.layout;
  if (Array.isArray(x.elements)) {
    const seen = new Set();
    const ordered = [];
    for (const e of x.elements) {
      const k = e && e.k;
      if (APPEARANCE_ELEMENTS.includes(k) && !seen.has(k)) {
        seen.add(k);
        ordered.push({ k, on: e.on !== false });
      }
    }
    // append any elements the client omitted, in canonical order, at their default
    for (const k of APPEARANCE_ELEMENTS) if (!seen.has(k)) ordered.push({ k, on: k !== "office" });
    d.elements = ordered;
  }
  return d;
}

export function normalizeSettings(s) {
  if (!s) return structuredClone(DEFAULT_SETTINGS);
  if (typeof s.mainLimited !== "boolean") s.mainLimited = false;
  if (typeof s.sendMessage !== "string" || !s.sendMessage.trim()) s.sendMessage = DEFAULT_MESSAGE;
  s.audiences ||= {};
  for (const a of Object.keys(DEFAULT_SETTINGS.audiences)) {
    s.audiences[a] ||= structuredClone(DEFAULT_SETTINGS.audiences[a]);
    s.audiences[a].fields ||= {};
    for (const f of Object.keys(FIELDS)) if (typeof s.audiences[a].fields[f] !== "boolean") s.audiences[a].fields[f] = DEFAULT_SETTINGS.audiences[a].fields[f];
  }
  s.defaultAudience ||= "prospect";
  return s;
}

export function cleanFields(input) {
  const out = {};
  for (const f of Object.keys(FIELDS)) out[f] = !!(input && input[f]);
  return out;
}

// ---------- Device / visitor ----------
export function describeDevice(ua = "") {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows PC" : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : /CrOS/.test(ua) ? "Chromebook" : "Unknown device";
  const br = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${br}`;
}

// ---------- Password hashing (PBKDF2-SHA256) ----------
export function hashPass(pass, saltHex = crypto.randomBytes(16).toString("hex")) {
  const h = crypto.pbkdf2Sync(pass, Buffer.from(saltHex, "hex"), 210000, 32, "sha256").toString("hex");
  return `${saltHex}:${h}`;
}
export function checkPass(pass, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, h] = stored.split(":");
  const test = hashPass(pass, salt).split(":")[1];
  try { return crypto.timingSafeEqual(Buffer.from(test, "hex"), Buffer.from(h, "hex")); } catch { return false; }
}

// ---------- Sessions (HMAC-signed cookie). Secret generated once, kept in the store. ----------
const SECURE = process.env.INSECURE_COOKIES !== "1";
const COOKIE = SECURE ? "__Host-mc_session" : "mc_session";
const SESSION_HOURS = 12;
function secret() {
  const d = db();
  if (!d.secret) { d.secret = crypto.randomBytes(48).toString("hex"); save(); }
  return d.secret;
}
const b64u = (b) => Buffer.from(b).toString("base64url");

// Reversible encryption for the "show me their password" feature — encrypted at
// rest with a key derived from the store secret; login still uses the PBKDF2 hash.
function encKey() { return crypto.createHash("sha256").update("mc-pass-enc:" + secret()).digest(); }
export function encField(plain) {
  if (!plain) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
export function decField(enc) {
  try {
    if (!enc) return null;
    const b = Buffer.from(enc, "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", encKey(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  } catch { return null; }
}

export function makeSessionCookie(role, id, remember = false) {
  // Default session is short (SESSION_HOURS). "Remember me" extends it to 30 days.
  // The expiry is baked into the signed payload AND the cookie Max-Age so the two always agree.
  const hours = remember ? 24 * 30 : SESSION_HOURS;
  const payload = b64u(JSON.stringify({ r: role, id, x: Date.now() + hours * 3600e3, v: 1 }));
  const sig = crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
  // SameSite=Lax (not Strict): Strict drops the cookie on the kind of navigations an
  // installed app webview makes, so members log in but get bounced back to the login
  // screen. Lax keeps the session on those navigations while still blocking cross-site use.
  const flags = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${hours * 3600}` + (SECURE ? "; Secure" : "");
  return `${COOKIE}=${payload}.${sig}; ${flags}`;
}
export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` + (SECURE ? "; Secure" : "");

export function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

export function readSession(cookieHeader) {
  const raw = parseCookies(cookieHeader || "")[COOKIE];
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return null;
  const expect = crypto.createHmac("sha256", secret()).update(payload).digest();
  let got; try { got = Buffer.from(sig, "base64url"); } catch { return null; }
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
  let data; try { data = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { return null; }
  if (Date.now() > data.x) return null;
  return data; // { r: 'owner'|'agent', id, x }
}

// ---------- Slug ----------
export function slugify(s) {
  return String(s || "").toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "agent";
}
