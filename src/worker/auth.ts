// Invite codes, voter sessions and the wrong-code throttle.
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, Env, VoterRow } from "./env";
import { hmacHex, nowIso, randomId, sha256Hex, utcDay } from "./util";

export const SESSION_COOKIE = "__Host-wtpqr";
export const SESSION_DAYS = 90;
export const MAX_WRONG_CODES_PER_DAY = 10;
/**
 * New email sign-ups one network may make in a UTC day (owner decision, 9 Dec 2026). A new address counts once when
 * it is first typed (the page then asks for a role) and once when the sign-up completes, so 20 is about ten people.
 * Signing in with an address already on file counts nothing.
 */
export const MAX_SIGNUPS_PER_DAY = 20;

// Crockford base32: no I, L, O, U, so codes read aloud cleanly.
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 12; // 60 bits

function formatCode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes.subarray(0, CODE_LENGTH)) s += CODE_ALPHABET[b & 31]; // 256 % 32 = 0: no bias
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

/** A random code, shown as XXXX-XXXX-XXXX. Used only by codes made before 25 Nov 2026; see inviteCode. */
export function generateCode(): string {
  return formatCode(crypto.getRandomValues(new Uint8Array(CODE_LENGTH)));
}

/**
 * The invite code for a voter, computed from CODE_PEPPER and the voter's id: HMAC-SHA256(pepper, "invite:" + id).
 * Nothing but code_hash is stored, yet the admin can show a code and link again at any time. Anyone without the
 * pepper cannot derive a code from the database.
 */
export async function inviteCode(env: Env, voterId: string): Promise<string> {
  const hex = await hmacHex(pepper(env), "invite:" + voterId);
  const bytes = new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)));
  return formatCode(bytes);
}

/** Upper-case, drop spaces and dashes, read O as 0 and I or L as 1. */
export function normalizeCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

function pepper(env: Env): string {
  if (!env.CODE_PEPPER) throw new Error("CODE_PEPPER is not set");
  return env.CODE_PEPPER;
}

/** HMAC-SHA256(CODE_PEPPER, normalized code), hex. The only form of a code the database holds. */
export async function codeHash(env: Env, raw: string): Promise<string> {
  return hmacHex(pepper(env), "code:" + normalizeCode(raw));
}

/**
 * The network an address stands for in the throttles: an IPv4 address as it is, an IPv6 address by its first 64
 * bits (owner decision, 9 Dec 2026). One home or phone connection is given a whole /64, so counting each IPv6 address
 * on its own would give one person billions of allowances.
 */
export function network(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head, tail, extra] = ip.toLowerCase().split("::");
  if (extra !== undefined) return ip;
  const parts = (x: string | undefined) => (x ? x.split(":") : []);
  // An IPv4 tail (::ffff:1.2.3.4) fills two groups; only the first four groups are kept, so its value does not matter.
  const width = (xs: string[]) => xs.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
  const h = parts(head), t = parts(tail);
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - width(h) - width(t))).fill("0"), ...t];
  const first = groups.slice(0, 4);
  if (first.length < 4 || !first.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip;
  return first.map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

/** SHA-256 of a daily salt plus the client's network. The salt is derived from the pepper, so nothing raw is stored. */
export async function attemptKey(env: Env, ip: string, day = utcDay()): Promise<string> {
  const salt = await hmacHex(pepper(env), "attempt-salt:" + day);
  return sha256Hex(salt + "|" + network(ip));
}

/** The key for the sign-up count: the same network and day as attemptKey, kept apart from wrong codes. */
export async function signupKey(env: Env, ip: string, day = utcDay()): Promise<string> {
  const salt = await hmacHex(pepper(env), "attempt-salt:" + day);
  return sha256Hex(salt + "|signup|" + network(ip));
}

/** How many times this key was counted today: wrong codes or links under attemptKey, sign-ups under signupKey. */
export async function wrongCodeCount(db: D1Database, key: string, day = utcDay()): Promise<number> {
  const r = await db.prepare("SELECT count FROM attempts WHERE key_hash = ? AND day = ?").bind(key, day).first<{ count: number }>();
  return r?.count ?? 0;
}

/** Count one more for this key today (and drop counts older than two days). */
export async function recordWrongCode(db: D1Database, key: string, day = utcDay()): Promise<void> {
  const cutoff = utcDay(new Date(Date.now() - 2 * 86_400_000));
  await db.batch([
    db
      .prepare("INSERT INTO attempts (key_hash, day, count) VALUES (?, ?, 1) ON CONFLICT (key_hash, day) DO UPDATE SET count = count + 1")
      .bind(key, day),
    db.prepare("DELETE FROM attempts WHERE day < ?").bind(cutoff),
  ]);
}

export async function createSession(c: Context<AppEnv>, voterId: string): Promise<void> {
  const token = randomId(32);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO sessions (token_hash, voter_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(
      await sha256Hex(token),
      voterId,
      now.toISOString(),
      expires.toISOString(),
    ),
    c.env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now.toISOString()),
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    maxAge: SESSION_DAYS * 86_400,
  });
}

/** End this device's session, if it has one, and clear the cookie. */
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token && token.length <= 100) await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
}

/** The voter behind this request's session cookie, or null. Revoked voters and expired sessions count as none. */
export async function sessionVoter(c: Context<AppEnv>): Promise<VoterRow | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  return c.env.DB.prepare(
    `SELECT v.id, v.role, v.label, v.is_owner, v.revoked_at, v.board_seen_at, v.slice_json
       FROM sessions s JOIN voters v ON v.id = s.voter_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND v.revoked_at IS NULL`,
  )
    .bind(await sha256Hex(token), nowIso())
    .first<VoterRow>();
}

/** Require a live session. Answers 401 (or `status`) without one. */
export function requireVoter(status: 401 | 404 = 401): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const voter = await sessionVoter(c);
    if (!voter) return c.json({ error: status === 404 ? "not_found" : "no_session" }, status);
    c.set("voter", voter);
    await next();
  };
}
