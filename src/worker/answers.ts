// Answering a pair: POST /api/vote, /api/correct and /api/skip, and what they share.
import type { Context } from "hono";
import { boardSeen, pairCountUpserts } from "./data";
import type { AppEnv, VoterRow } from "./env";
import { poolsForRole } from "./pools";
import { DISPLAY } from "./display";
import { MAX_REASONS, parseOther, parseReasons, type ReasonCode } from "./reasons";
import { isUniqueViolation, nowIso, optInt, randomId, readJsonObject } from "./util";
import { currentReasons } from "./questions";
import { itemPairAnswered, pairAnswered, roundOpenVoterLive } from "./sql";

/** The longest time on a pair a client may report; anything longer is stored as unknown. */
const MAX_CLIENT_MS = 6 * 3600 * 1000;

export interface PairContext {
  id: string;
  batch_id: string;
  left_q: string;
  right_q: string;
  is_repeat: number;
  issued_at: string;
  voter_id: string;
  round_id: string;
  item_set_id: string;
  state: string;
  set_aside: number;
  /** The voter's last vote or skip in this batch, if any. */
  last_answer_at: string | null;
  /** 1 when a change of set ended the pair's batch. */
  ended: number;
}

/** Look up a pair for this voter. Returns an error response tag when it may not be answered. */
export async function pairFor(db: D1Database, pairId: unknown, voterId: string) {
  if (typeof pairId !== "string" || pairId.length > 64) return { error: "bad_request" as const };
  // One read: the pair, whether this voter has answered the same pair already (a vote or skip of it, in any batch of
  // the round), and the time of the voter's last answer in this batch (for server_ms).
  const p = await db
    .prepare(
      `SELECT bp.id, bp.batch_id, bp.left_q, bp.right_q, bp.is_repeat, bp.issued_at,
              b.voter_id, b.round_id, r.item_set_id, r.state, b.ended_at IS NOT NULL AS ended,
              b.ended_at IS NOT NULL AND NOT ${pairAnswered()} AS set_aside,
              ${itemPairAnswered("b.round_id", "?2")} AS answered,
              (SELECT MAX(t) FROM (
                 SELECT v.created_at AS t FROM votes v JOIN batch_pairs x ON x.id = v.batch_pair_id WHERE x.batch_id = bp.batch_id
                 UNION ALL
                 SELECT s.created_at AS t FROM skips s JOIN batch_pairs x ON x.id = s.batch_pair_id WHERE x.batch_id = bp.batch_id)) AS last_answer_at
         FROM batch_pairs bp JOIN batches b ON b.id = bp.batch_id JOIN rounds r ON r.id = b.round_id
        WHERE bp.id = ?1`,
    )
    .bind(pairId, voterId)
    .first<PairContext & { answered: number }>();
  if (!p || p.voter_id !== voterId) return { error: "unknown_pair" as const };
  if (p.state !== "open") return { error: "round_not_open" as const };
  // A pair left unanswered when a change of set ended its batch is closed: it may come back in a later batch, and an
  // answer sent from a page still showing the old batch would otherwise count for both copies.
  if (p.set_aside) return { error: "batch_ended" as const };
  const lo = p.left_q < p.right_q ? p.left_q : p.right_q;
  const hi = p.left_q < p.right_q ? p.right_q : p.left_q;
  return { pair: p, lo, hi, answered: Boolean(p.answered) };
}

export const PAIR_ERRORS = { bad_request: 400, unknown_pair: 404, round_not_open: 409, batch_ended: 409 } as const;

/**
 * Time on pair as the server sees it: from the later of the batch's issue time and this voter's last answer
 * in the same batch (read with the pair), to now.
 */
export function serverMs(p: PairContext, nowMs: number): number {
  const start = Math.max(Date.parse(p.issued_at), p.last_answer_at ? Date.parse(p.last_answer_at) : 0);
  return Math.max(0, nowMs - start);
}

/** What the voting page needs after an answer: first votes over every round, and pairs left in the batch. One read. */
export async function afterAnswer(db: D1Database, voter: VoterRow, batchId: string) {
  const r = await db
    .prepare(
      `SELECT (SELECT count(*) FROM votes WHERE voter_id = ?1 AND is_repeat = 0) AS votes,
              (SELECT count(*) FROM batch_pairs bp WHERE bp.batch_id = ?2 AND NOT ${pairAnswered()}) AS remaining`,
    )
    .bind(voter.id, batchId)
    .first<{ votes: number; remaining: number }>();
  const votes = r?.votes ?? 0;
  return {
    votes,
    unlockAt: DISPLAY.BOARD_UNLOCK_VOTES,
    unlocked: votes >= DISPLAY.BOARD_UNLOCK_VOTES,
    remaining: r?.remaining ?? 0,
  };
}

export interface Answer {
  pick: "L" | "R";
  closeCall: 0 | 1;
  reasons: ReasonCode[];
  other: { chosen: boolean; note: string };
  clientMs: number | null;
}

/** A vote or correction body, or null when it is malformed. At most MAX_REASONS reasons, "Other" included. */
export function parseAnswer(body: Record<string, unknown> | null): Answer | null {
  if (!body || (body.pick !== "L" && body.pick !== "R")) return null;
  const reasons = parseReasons(body.reasons);
  const other = parseOther(body.other);
  if (!reasons || !other || reasons.length + (other.chosen ? 1 : 0) > MAX_REASONS) return null;
  return { pick: body.pick, closeCall: body.closeCall === true ? 1 : 0, reasons, other, clientMs: optInt(body.clientMs, 0, MAX_CLIENT_MS) };
}

/** The round (?3) is open and the voter (?4) is not revoked: the conditions of a vote insert, for its companion statements. */
export const STILL_OPEN = roundOpenVoterLive("?3", "?4");

export type Found = Extract<Awaited<ReturnType<typeof pairFor>>, { pair: PairContext }>;

/** Write a first answer for a pair: the vote, its reasons and the cache, in one D1 batch. */
export async function insertVote(c: Context<AppEnv>, voter: VoterRow, found: Found, a: Answer): Promise<Response> {
  const db = c.env.DB;
  const { pair: p, lo, hi } = found;
  const nowMs = Date.now();
  const winner = a.pick === "L" ? p.left_q : p.right_q;
  const stmts = [
    db
      .prepare(
        `INSERT INTO votes (batch_pair_id, round_id, item_set_id, voter_id, role, left_q, right_q, item_lo, item_hi,
                            winner_q, close_call, is_repeat, after_board, client_ms, server_ms, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                EXISTS (SELECT 1 FROM round_board_seen WHERE voter_id = ?4 AND round_id = ?2), ?13, ?14, ?15
          WHERE ${roundOpenVoterLive("?2", "?4")}`,
      )
      .bind(
        p.id,
        p.round_id,
        p.item_set_id,
        voter.id,
        voter.role,
        p.left_q,
        p.right_q,
        lo,
        hi,
        winner,
        a.closeCall,
        p.is_repeat,
        a.clientMs,
        serverMs(p, nowMs),
        new Date(nowMs).toISOString(),
      ),
    // Optional reasons, written only if the vote above was. They repeat the vote's own conditions: if the insert
    // above is refused (the round closed or the code was revoked a moment ago) while a vote for this pair from
    // another request already stands, these must not attach themselves to that vote.
    ...a.reasons.map((r) =>
      db.prepare(`INSERT INTO vote_reasons (vote_id, reason) SELECT id, ?2 FROM votes WHERE batch_pair_id = ?1 AND ${STILL_OPEN}`).bind(p.id, r, p.round_id, voter.id),
    ),
    ...(a.other.chosen
      ? [db.prepare(`INSERT INTO vote_other (vote_id, note) SELECT id, ?2 FROM votes WHERE batch_pair_id = ?1 AND ${STILL_OPEN}`).bind(p.id, a.other.note, p.round_id, voter.id)]
      : []),
    // Repeats measure consistency only; they never feed the ratings.
    ...(p.is_repeat ? [] : pairCountUpserts(db, p.round_id, voter.role, p.left_q, p.right_q, winner === p.left_q, p.id, voter.id)),
  ];
  try {
    const res = await db.batch(stmts);
    // The round froze or the code was revoked between the checks above and this write: nothing was written.
    if (res[0].meta.changes === 0) return c.json({ error: "round_not_open" }, 409);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // A double submit lost the race. Nothing was written; report the current state.
    return c.json({ ok: true, duplicate: true, ...(await afterAnswer(db, voter, p.batch_id)) });
  }
  return c.json({ ok: true, ...(await afterAnswer(db, voter, p.batch_id)) });
}

export async function voteRoute(c: Context<AppEnv>): Promise<Response> {
  const db = c.env.DB;
  const voter = c.get("voter");
  const body = await readJsonObject(c.req.raw);
  const a = parseAnswer(body);
  if (!a) return c.json({ error: "bad_request" }, 400);
  const found = await pairFor(db, body!.pairId, voter.id);
  if ("error" in found) return c.json({ error: found.error }, PAIR_ERRORS[found.error!]);
  if (found.answered) return c.json({ ok: true, duplicate: true, ...(await afterAnswer(db, voter, found.pair.batch_id)) });
  return insertVote(c, voter, found, a);
}

/** The voter's newest batch, in any round: the only one whose answers can still be changed. */
export async function latestBatchId(db: D1Database, voterId: string): Promise<string | null> {
  const b = await db
    .prepare("SELECT id FROM batches WHERE voter_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(voterId)
    .first<{ id: string }>();
  return b?.id ?? null;
}

export interface EffectiveVote {
  id: number;
  after_board: number;
  role: string;
  left_q: string;
  right_q: string;
  winner_q: string;
  close_call: number;
  is_repeat: number;
}

/**
 * Change an answer in the voter's current batch (owner decision, 25 Nov 2026; DEVIATIONS.md). A voted pair gets a
 * correction row, appended, never an edit; the cache moves by the change in the winner. A skipped or unanswered pair
 * gets an ordinary first vote. Sending the answer the pair already has changes nothing.
 */
export async function correctRoute(c: Context<AppEnv>): Promise<Response> {
  const db = c.env.DB;
  const voter = c.get("voter");
  const body = await readJsonObject(c.req.raw);
  const a = parseAnswer(body);
  if (!a) return c.json({ error: "bad_request" }, 400);
  const found = await pairFor(db, body!.pairId, voter.id);
  if ("error" in found) return c.json({ error: found.error }, PAIR_ERRORS[found.error!]);
  const p = found.pair;
  // A batch that a change of set ended is finished too, even before the next batch is made.
  if (p.ended || (await latestBatchId(db, voter.id)) !== p.batch_id)
    return c.json({ error: "batch_closed", message: "That batch is finished; its answers can no longer change." }, 409);

  const v = await db
    .prepare("SELECT id, after_board, role, left_q, right_q, winner_q, close_call, is_repeat FROM votes_effective WHERE batch_pair_id = ?")
    .bind(p.id)
    .first<EffectiveVote>();
  if (!v) return insertVote(c, voter, found, a);
  // A vote cast before the voter first opened this round's leaderboard keeps its answer once they have opened it, so the
  // pre-registered "before the leaderboard" votes (PREREG §8) hold only answers given before it. Owner decision,
  // 25 Nov 2026 (DEVIATIONS.md).
  if (v.after_board === 0 && (await boardSeen(db, voter.id, p.round_id)))
    return c.json({ error: "board_seen", message: "You have opened the leaderboard, so answers from before it can no longer change." }, 409);

  const winner = a.pick === "L" ? v.left_q : v.right_q;
  const now = (await currentReasons(db, [v.id])).get(v.id) ?? { reasons: [], other: null };
  const same =
    winner === v.winner_q &&
    a.closeCall === v.close_call &&
    [...a.reasons].sort().join() === [...now.reasons].sort().join() &&
    (a.other.chosen ? a.other.note : null) === now.other;
  if (same) return c.json({ ok: true, unchanged: true, ...(await afterAnswer(db, voter, p.batch_id)) });

  // Every statement carries the same condition, so in one transaction they all apply or none does.
  // The last line repeats the leaderboard rule above inside the transaction, in case the board was opened meanwhile.
  const OPEN = `${roundOpenVoterLive("?2", "?3")}
    AND NOT EXISTS (SELECT 1 FROM votes w JOIN round_board_seen s ON s.voter_id = w.voter_id AND s.round_id = w.round_id
                     WHERE w.id = ?1 AND w.after_board = 0)`;
  const token = randomId();
  const stmts: D1PreparedStatement[] = [];
  // The cache moves first, by (new winner is left) - (current winner is left), read inside the transaction. It is
  // sent even when the winner looks unchanged: another correction of the same vote (a second device) may land between
  // the read above and this write, and then the difference is not zero.
  if (!v.is_repeat)
    for (const pool of poolsForRole(v.role))
      stmts.push(
        db
          .prepare(
            `UPDATE pair_counts
                SET left_wins = left_wins + (?6 - (SELECT CASE WHEN winner_q = left_q THEN 1 ELSE 0 END FROM votes_effective WHERE id = ?1))
              WHERE round_id = ?2 AND pool = ?4 AND left_q = ?5 AND right_q = ?7 AND ${OPEN}`,
          )
          .bind(v.id, p.round_id, voter.id, pool, v.left_q, winner === v.left_q ? 1 : 0, v.right_q),
      );
  const at = stmts.length;
  stmts.push(
    db
      .prepare(
        `INSERT INTO vote_corrections (token, vote_id, winner_q, close_call, client_ms, created_at)
         SELECT ?4, ?1, ?5, ?6, ?7, ?8 WHERE ${OPEN}`,
      )
      .bind(v.id, p.round_id, voter.id, token, winner, a.closeCall, a.clientMs, nowIso()),
    ...a.reasons.map((r) =>
      db.prepare("INSERT INTO correction_reasons (correction_id, reason) SELECT id, ?2 FROM vote_corrections WHERE token = ?1").bind(token, r),
    ),
    ...(a.other.chosen
      ? [db.prepare("INSERT INTO correction_other (correction_id, note) SELECT id, ?2 FROM vote_corrections WHERE token = ?1").bind(token, a.other.note)]
      : []),
  );
  const res = await db.batch(stmts);
  if (res[at].meta.changes === 0) return c.json({ error: "round_not_open" }, 409);
  return c.json({ ok: true, corrected: true, ...(await afterAnswer(db, voter, p.batch_id)) });
}

export async function skipRoute(c: Context<AppEnv>): Promise<Response> {
  const db = c.env.DB;
  const voter = c.get("voter");
  const body = await readJsonObject(c.req.raw);
  if (!body) return c.json({ error: "bad_request" }, 400);
  const found = await pairFor(db, body.pairId, voter.id);
  if ("error" in found) return c.json({ error: found.error }, PAIR_ERRORS[found.error!]);
  const { pair: p, lo, hi } = found;
  if (!found.answered) {
    try {
      await db
        .prepare(
          `INSERT INTO skips (batch_pair_id, round_id, voter_id, item_lo, item_hi, is_repeat, client_ms, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
            WHERE ${roundOpenVoterLive("?2", "?3")}`,
        )
        .bind(p.id, p.round_id, voter.id, lo, hi, p.is_repeat, optInt(body.clientMs, 0, MAX_CLIENT_MS), nowIso())
        .run();
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  return c.json({ ok: true, ...(await afterAnswer(db, voter, p.batch_id)) });
}
