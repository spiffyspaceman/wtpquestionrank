// Voter API. Question ids never leave the server: pairs go out as an opaque pair id with "L" and "R" sides.
import { Hono } from "hono";
import {
  attemptKey,
  codeHash,
  createSession,
  endSession,
  inviteCode,
  MAX_SIGNUPS_PER_DAY,
  MAX_WRONG_CODES_PER_DAY,
  recordWrongCode,
  signupKey,
  requireVoter,
  wrongCodeCount,
} from "./auth";
import { firstVoteCount, openRounds, ROLE_NAMES } from "./data";
import type { AppEnv, VoterRow } from "./env";
import { cleanEmail, cleanName, EMAIL_MAX, joinWordHash, looksLikeEmail, nextLabel, SIGNUP_ROLES } from "./signup";
import { parseSlice, sliceJson, storedSlice } from "./slice";
import { DISPLAY } from "./display";
import { verifyTurnstile } from "./turnstile";
import { isUniqueViolation, nowIso, randomId, readJsonObject } from "./util";
import { correctRoute, skipRoute, voteRoute } from "./answers";
import { batchRoute, unfinishedPairs } from "./batch";
import { leaderboardRoute } from "./leaderboard";

export const voterApi = new Hono<AppEnv>();

// ---------- config and redeem (no session) ----------

// Whether each secret is set (never its value), so the owner can tell why sign-in is closed.
voterApi.get("/config", (c) =>
  c.json({
    turnstileSitekey: c.env.TURNSTILE_SITEKEY,
    configured: { codePepper: Boolean(c.env.CODE_PEPPER), turnstileSecret: Boolean(c.env.TURNSTILE_SECRET) },
  }),
);

voterApi.post("/redeem", async (c) => {
  const body = await readJsonObject(c.req.raw);
  const code = body?.code;
  const token = body?.turnstileToken;
  if (typeof code !== "string" || code.length > EMAIL_MAX || typeof token !== "string") return c.json({ error: "bad_request" }, 400);
  // The sign-in box takes an invite code or, for someone who signed up by email, that address (migration 0009).
  const byEmail = looksLikeEmail(code);
  if (!byEmail && code.length > 40) return c.json({ error: "bad_request" }, 400);
  if (!c.env.CODE_PEPPER || !c.env.TURNSTILE_SECRET) return c.json({ error: "not_configured" }, 503);

  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const key = await attemptKey(c.env, ip);
  if ((await wrongCodeCount(c.env.DB, key)) >= MAX_WRONG_CODES_PER_DAY)
    return c.json({ error: "too_many_attempts", message: "Too many wrong codes today. Try again tomorrow." }, 429);

  if (!(await verifyTurnstile(c.env, token, ip === "unknown" ? undefined : ip)))
    return c.json({ error: "turnstile_failed", message: "The check did not pass. Reload the page and try again." }, 403);

  const email = byEmail ? cleanEmail(code) : null;
  const voter = byEmail
    ? email
      ? await c.env.DB.prepare("SELECT id, revoked_at FROM voters WHERE email = ?").bind(email).first<{ id: string; revoked_at: string | null }>()
      : null
    : await c.env.DB.prepare("SELECT id, revoked_at FROM voters WHERE code_hash = ?")
        .bind(await codeHash(c.env, code))
        .first<{ id: string; revoked_at: string | null }>();
  if (!voter) {
    // A wrong address counts like a wrong code, so addresses cannot be tried one after another.
    await recordWrongCode(c.env.DB, key);
    return byEmail
      ? c.json({ error: "unknown_email", message: "That email has not signed up. Open the sign-up link you were sent." }, 403)
      : c.json({ error: "wrong_code", message: "That code was not recognized." }, 403);
  }
  if (voter.revoked_at) return c.json({ error: "revoked", message: byEmail ? "This email is no longer active." : "This code is no longer active." }, 403);
  await createSession(c, voter.id);
  return c.json({ ok: true });
});

/**
 * Sign up through the owner's sign-up link: an email address, an optional name and a role (owner decision,
 * 25 Nov 2026; migration 0009). An address that has already signed up is simply signed in; its role does not change.
 */
voterApi.post("/join", async (c) => {
  const body = await readJsonObject(c.req.raw);
  const word = body?.word;
  const token = body?.turnstileToken;
  if (typeof word !== "string" || word.length > 40 || typeof token !== "string") return c.json({ error: "bad_request" }, 400);
  const email = cleanEmail(body?.email);
  if (!email) return c.json({ error: "bad_email", message: "Enter your email address." }, 400);
  const name = cleanName(body?.name);
  if (name === false) return c.json({ error: "bad_name", message: "Keep the name to 60 characters." }, 400);
  // The page asks for the email alone first, and for a role only when the address is new (owner decision,
  // 25 Nov 2026). So a request may come without a role; one that names a role must name an adult role.
  const role = body?.role === undefined || body?.role === null || body?.role === "" ? null : body.role;
  if (role !== null && (typeof role !== "string" || !(SIGNUP_ROLES as readonly string[]).includes(role)))
    return c.json({ error: "bad_role", message: "Choose the role that fits you best." }, 400);
  if (!c.env.CODE_PEPPER || !c.env.TURNSTILE_SECRET) return c.json({ error: "not_configured" }, 503);

  const db = c.env.DB;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const key = await attemptKey(c.env, ip);
  if ((await wrongCodeCount(db, key)) >= MAX_WRONG_CODES_PER_DAY)
    return c.json({ error: "too_many_attempts", message: "Too many attempts today. Try again tomorrow." }, 429);
  // New addresses from one network are counted (owner decision, 9 Dec 2026): without a count, anyone holding a link
  // could ask about address after address ("is this one on file?") or make voter after voter.
  const sKey = await signupKey(c.env, ip);
  if ((await wrongCodeCount(db, sKey)) >= MAX_SIGNUPS_PER_DAY)
    return c.json({ error: "too_many_signups", message: "Too many sign-ups from this network today. Try again tomorrow." }, 429);
  if (!(await verifyTurnstile(c.env, token, ip === "unknown" ? undefined : ip)))
    return c.json({ error: "turnstile_failed", message: "The check did not pass. Reload the page and try again." }, 403);

  const link = await db.prepare("SELECT id, closed_at FROM join_links WHERE word_hash = ?").bind(await joinWordHash(c.env, word)).first<{ id: string; closed_at: string | null }>();
  if (!link) {
    await recordWrongCode(db, key);
    return c.json({ error: "wrong_link", message: "This sign-up link was not recognized. Ask for the link again." }, 403);
  }
  const known = async () => db.prepare("SELECT id, revoked_at FROM voters WHERE email = ?").bind(email).first<{ id: string; revoked_at: string | null }>();
  let voter = await known();
  // Each answer below tells the asker that the address is not on file, so each is counted for this network.
  if (!voter) await recordWrongCode(db, sKey);
  // A closed link takes no new sign-ups; someone who signed up before it closed still gets in.
  if (!voter && link.closed_at) return c.json({ error: "link_closed", message: "This sign-up link is closed. Ask for a new one." }, 403);
  // A new address with no role yet: nothing is stored and nobody is signed in; the page now asks for the rest.
  if (!voter && role === null) return c.json({ ok: true, needProfile: true });
  let created = false;
  for (let attempt = 0; !voter; attempt++) {
    const id = randomId();
    try {
      await db
        .prepare("INSERT INTO voters (id, code_hash, role, label, is_owner, created_at, email, name, join_link_id) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)")
        .bind(id, await codeHash(c.env, await inviteCode(c.env, id)), role, await nextLabel(db, role!), nowIso(), email, name, link.id)
        .run();
      voter = { id, revoked_at: null };
      created = true;
    } catch (e) {
      // Two sign-ups at once took the same label, or this address signed up a moment ago in another tab.
      if (!isUniqueViolation(e) || attempt >= 3) throw e;
      voter = await known();
    }
  }
  if (voter.revoked_at) return c.json({ error: "revoked", message: "This email is no longer active." }, 403);
  await createSession(c, voter.id);
  return c.json({ ok: true, created });
});

/**
 * What this voter judges: {all: true}, or {units: [...], levels: ["State" | "NF", ...]} (owner decision, 26 Nov 2026;
 * migration 0010). It applies from the voter's next batch; a batch already started finishes as it was.
 */
voterApi.post("/slice", requireVoter(), async (c) => {
  const slice = parseSlice(await readJsonObject(c.req.raw));
  if (slice === false) return c.json({ error: "bad_slice", message: "Choose at least one unit and one level." }, 400);
  const db = c.env.DB;
  const voter = c.get("voter");
  const changed = sliceJson(slice) !== sliceJson(storedSlice(voter.slice_json));
  // A new set ends the rest of a batch that is waiting, so the next batch follows the new set at once (owner
  // decision, 26 Nov 2026; migration 0011). Answers already given stay; the unanswered pairs are neither votes nor
  // skips. An unchanged set ends nothing: a judge cannot discard pairs without narrowing.
  const waiting = changed ? await unfinishedPairs(db, voter.id) : null;
  const end = waiting?.batchId && waiting.pairs.length ? waiting.batchId : null;
  await db.batch([
    db.prepare("UPDATE voters SET slice_json = ? WHERE id = ?").bind(sliceJson(slice), voter.id),
    ...(end ? [db.prepare("UPDATE batches SET ended_at = ? WHERE id = ? AND ended_at IS NULL").bind(nowIso(), end)] : []),
  ]);
  return c.json({ ok: true, slice, changed, ended: end ? waiting!.pairs.length : 0 });
});

// Sign out on this device: the session row goes and the cookie is cleared. Other devices stay signed in.
voterApi.post("/signout", async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

// ---------- session required ----------

async function meState(db: D1Database, voter: VoterRow) {
  // Independent reads, sent together. With no round open: has voting yet to open (a round is waiting as a draft), or
  // has it ended? And a batch left part-way (closed tab, other device): how much of it is still waiting, so the home
  // page can offer it (unfinishedPairs looks only at open rounds, so it finds nothing when none is open).
  const [votes, rounds, waiting, left] = await Promise.all([
    firstVoteCount(db, voter.id),
    openRounds(db),
    db.prepare("SELECT 1 FROM rounds WHERE state = 'draft' LIMIT 1").first(),
    unfinishedPairs(db, voter.id),
  ]);
  const isOpen = rounds.length > 0;
  const open = isOpen ? left : null;
  return {
    role: ROLE_NAMES[voter.role] ?? voter.role,
    votes,
    unlockAt: DISPLAY.BOARD_UNLOCK_VOTES,
    unlocked: votes >= DISPLAY.BOARD_UNLOCK_VOTES,
    // No round names here: the site chooses the round for each batch, and a name would tell a voter the unit.
    open: isOpen,
    ended: !isOpen && !waiting,
    // What this voter chose to judge (migration 0010): null for all questions.
    slice: storedSlice(voter.slice_json),
    batch: open && open.pairs.length ? { size: open.size, remaining: open.pairs.length } : null,
  };
}

voterApi.get("/me", requireVoter(), async (c) => {
  return c.json(await meState(c.env.DB, c.get("voter")));
});

// ---------- batches and answers (src/worker/batch.ts, answers.ts) ----------

voterApi.get("/batch", requireVoter(), batchRoute);
voterApi.post("/vote", requireVoter(), voteRoute);
voterApi.post("/correct", requireVoter(), correctRoute);
voterApi.post("/skip", requireVoter(), skipRoute);

// ---------- leaderboard: 404 without a session (src/worker/leaderboard.ts) ----------

voterApi.get("/leaderboard", requireVoter(404), leaderboardRoute);
