/**
 * Autoryzacja:
 *  - Tokeny dostępowe (format rk_...) wydawane osobno każdemu odbiorcy, z datą ważności.
 *    W konfiguracji (sekret ACCESS_TOKENS) trzymane są wyłącznie ich hashe SHA-256.
 *    Odwołanie dostępu = usunięcie wpisu z sekretu (działa natychmiast, także dla aktywnych sesji).
 *  - Przeglądarka: po zalogowaniu tokenem dostaje ciasteczko sesji HttpOnly + Secure + SameSite=Strict,
 *    podpisane HMAC-SHA256. Token nie jest przechowywany w JS (odporność na XSS).
 *  - API/MCP: nagłówek Authorization: Bearer <token>.
 */

export interface Principal {
  id: string;
  exp: number; // ms epoch
}

interface TokenRecord {
  id: string;
  hash: string; // sha256 hex
  exp: string; // ISO 8601
}

const TOKEN_RE = /^rk_[A-Za-z0-9_-]{32,64}$/;
export const SESSION_COOKIE = "__Host-session";
const SESSION_MAX_MS = 12 * 3600_000;

const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function loadTokens(env: Env): TokenRecord[] {
  try {
    const parsed = JSON.parse(env.ACCESS_TOKENS || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    console.error("ACCESS_TOKENS is not valid JSON");
    return [];
  }
}

function activeRecord(env: Env, id: string, now: number): TokenRecord | undefined {
  return loadTokens(env).find((t) => t.id === id && Date.parse(t.exp) > now);
}

export async function verifyAccessToken(env: Env, token: string): Promise<Principal | null> {
  if (!TOKEN_RE.test(token)) return null;
  const hash = await sha256Hex(token);
  const now = Date.now();
  let match: TokenRecord | undefined;
  for (const t of loadTokens(env)) {
    if (typeof t.hash === "string" && safeEqual(t.hash, hash)) match = t;
  }
  if (!match) return null;
  const exp = Date.parse(match.exp);
  if (!(exp > now)) return null;
  return { id: match.id, exp };
}

async function hmacKey(env: Env): Promise<CryptoKey> {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET missing or too short");
  return crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function createSession(env: Env, p: Principal): Promise<{ cookie: string; exp: number }> {
  const exp = Math.min(p.exp, Date.now() + SESSION_MAX_MS);
  const payload = b64url(enc.encode(JSON.stringify({ tid: p.id, exp })));
  const sig = b64url(await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(payload)));
  const maxAge = Math.floor((exp - Date.now()) / 1000);
  return {
    cookie: `${SESSION_COOKIE}=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`,
    exp,
  };
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

export async function verifySession(env: Env, cookieHeader: string | null): Promise<Principal | null> {
  if (!cookieHeader) return null;
  const raw = cookieHeader
    .split(/;\s*/)
    .find((c) => c.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), fromB64url(sig), enc.encode(payload));
    if (!ok) return null;
    const { tid, exp } = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { tid: string; exp: number };
    const now = Date.now();
    if (typeof tid !== "string" || typeof exp !== "number" || exp <= now) return null;
    // Odwołany lub wygasły token unieważnia też sesję.
    const rec = activeRecord(env, tid, now);
    if (!rec) return null;
    return { id: tid, exp: Math.min(exp, Date.parse(rec.exp)) };
  } catch {
    return null;
  }
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization");
  const m = h?.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}
