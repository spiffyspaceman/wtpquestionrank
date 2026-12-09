// Issuing a batch: the voter's unfinished pairs, the pairing state, and GET /api/batch. Pairs go out as an opaque
// pair id with "L" and "R" sides.
import type { Context } from "hono";
import { PAIRING } from "../rating/config";
import { pairKey, selectBatch, type IssuedPair, type PairingState } from "../rating/pairs";
import { bridgePair } from "./bridge";
import { fitBTCounts, makeRng } from "../rating/rating";
import { growIfSettled, openRounds, pairCounts, playItems, slicePlay, roundsByNeed } from "./data";
import type { AppEnv, RoundRow } from "./env";
import { sliceJson, storedSlice, type Slice } from "./slice";
import { nowIso, randomId, randomSeed } from "./util";
import { currentReasons, questionTexts } from "./questions";
import { itemPairAnswered, pairAnswered } from "./sql";

/** True when the voter (?3) has an issued pair, in any open round, with neither a vote nor a skip. */
export const UNANSWERED_SQL = `SELECT 1 FROM batch_pairs bp JOIN batches b ON b.id = bp.batch_id
    JOIN rounds r ON r.id = b.round_id AND r.state = 'open'
  WHERE b.voter_id = ?3 AND b.ended_at IS NULL AND NOT ${itemPairAnswered("b.round_id", "?3")}`;

/** Pairs of the voter's latest batch, in any open round, that have neither a vote nor a skip yet. */
export async function unfinishedPairs(db: D1Database, voterId: string) {
  const batch = await db
    .prepare(
      `SELECT b.id, b.round_id FROM batches b JOIN rounds r ON r.id = b.round_id AND r.state = 'open'
        WHERE b.voter_id = ? AND b.ended_at IS NULL ORDER BY b.created_at DESC, b.rowid DESC LIMIT 1`,
    )
    .bind(voterId)
    .first<{ id: string; round_id: string }>();
  if (!batch) return { batchId: null, size: 0, pairs: [] as BatchPair[] };
  const size = await db.prepare("SELECT count(*) AS n FROM batch_pairs WHERE batch_id = ?").bind(batch.id).first<{ n: number }>();
  const r = await db
    .prepare(
      `SELECT bp.id, bp.left_q, bp.right_q FROM batch_pairs bp
        WHERE bp.batch_id = ?1 AND NOT ${itemPairAnswered("?2", "?3")}
        ORDER BY bp.position`,
    )
    .bind(batch.id, batch.round_id, voterId)
    .all<BatchPair>();
  return { batchId: batch.id, size: size?.n ?? 0, pairs: r.results };
}

export interface BatchPair {
  id: string;
  left_q: string;
  right_q: string;
}

/** Everything selectBatch needs about the pool and this voter. */
export async function pairingState(db: D1Database, round: RoundRow, voterId: string, slice: Slice | null): Promise<PairingState> {
  const votes = await db
    .prepare("SELECT left_q, right_q, is_repeat, created_at, id FROM votes WHERE round_id = ? AND voter_id = ?")
    .bind(round.id, voterId)
    .all<{ left_q: string; right_q: string; is_repeat: number; created_at: string; id: number }>();
  const skipped = await db
    .prepare("SELECT item_lo, item_hi, is_repeat, created_at, id FROM skips WHERE round_id = ? AND voter_id = ?")
    .bind(round.id, voterId)
    .all<{ item_lo: string; item_hi: string; is_repeat: number; created_at: string; id: number }>();
  // A pair that was skipped and then voted on (by going back within the batch) is one trial, the vote: counting
  // the skip as well brought the swapped repeat one trial early (owner decision, 25 Nov 2026; DEVIATIONS.md).
  const votedFirst = new Set(votes.results.filter((v) => v.is_repeat !== 1).map((v) => pairKey(v.left_q, v.right_q)));
  const skips = { results: skipped.results.filter((s) => s.is_repeat === 1 || !votedFirst.has(pairKey(s.item_lo, s.item_hi))) };
  const repeatsIssued = await db
    .prepare(
      // A repeat left unanswered in a batch the voter ended was never shown as a repeat: it may come again.
      `SELECT bp.left_q, bp.right_q FROM batch_pairs bp JOIN batches b ON b.id = bp.batch_id
        WHERE b.round_id = ? AND b.voter_id = ? AND bp.is_repeat = 1
          AND (b.ended_at IS NULL OR ${pairAnswered()})`,
    )
    .bind(round.id, voterId)
    .all<{ left_q: string; right_q: string }>();

  // Trials are votes and skips, repeats included, in the order they happened.
  type Trial = { at: string; kind: 0 | 1; id: number; left?: string; right?: string; repeat: boolean; key: string };
  const trials: Trial[] = [
    ...votes.results.map((v) => ({
      at: v.created_at,
      kind: 0 as const,
      id: v.id,
      left: v.left_q,
      right: v.right_q,
      repeat: v.is_repeat === 1,
      key: pairKey(v.left_q, v.right_q),
    })),
    ...skips.results.map((s) => ({ at: s.created_at, kind: 1 as const, id: s.id, repeat: false, key: pairKey(s.item_lo, s.item_hi) })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.kind - b.kind || a.id - b.id));

  const done = new Set(trials.map((t) => t.key));
  // In a staged round, pairs come only from the questions in play (migration 0008), and for a judge who chose some
  // units, only from those (migration 0010; the slice is kept supplied). The ratings are fitted on every question in
  // play, so a slice is placed on the round's one scale.
  const fresh = (ids: string[]) => {
    let n = 0;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (!done.has(pairKey(ids[i], ids[j]))) n++;
    return n;
  };
  const items = await slicePlay(db, round, slice, fresh);
  const all = slice ? await playItems(db, round) : items;
  const fit = fitBTCounts(all, await pairCounts(db, round.id, "all"));

  const history: PairingState["history"] = [];
  trials.forEach((t, i) => {
    // Only voted first presentations can be repeated: a repeat needs a first answer to compare with.
    if (t.kind === 0 && !t.repeat) history.push({ trial: i + 1, left: t.left!, right: t.right! });
  });
  return {
    items,
    beta: new Map(all.map((id, i) => [id, fit.beta[i]])),
    se: new Map(all.map((id, i) => [id, fit.se[i]])),
    games: new Map(all.map((id, i) => [id, fit.games[i]])),
    done,
    history,
    repeated: new Set(repeatsIssued.results.map((r) => pairKey(r.left_q, r.right_q))),
    trials: trials.length,
  };
}

/**
 * A new batch. With a bridge pair chosen (migration 0012), the pairing code draws one pair fewer from the set and the
 * bridge pair takes a random place among them; if there is no bridge pair to give, the batch is drawn whole from the
 * set, as without one. Either way the seed alone fixes the batch.
 */
export function pickBatch(state: PairingState, slice: Slice | null, seed: number): (IssuedPair & { bridge?: true })[] {
  if (slice?.bridge) {
    const rng = makeRng(seed);
    const issued: (IssuedPair & { bridge?: true })[] = selectBatch(state, rng, { size: PAIRING.BATCH_SIZE - 1 });
    const bridge = issued.length ? bridgePair(state, issued, rng) : null;
    if (bridge) {
      issued.splice(Math.floor(rng() * (issued.length + 1)), 0, { ...bridge, bridge: true });
      return issued;
    }
  }
  return selectBatch(state, makeRng(seed));
}

export async function batchRoute(c: Context<AppEnv>): Promise<Response> {
  const db = c.env.DB;
  const voter = c.get("voter");
  if (!(await openRounds(db)).length) return c.json({ error: "no_open_round", message: "Voting is closed right now." }, 409);

  let { batchId, pairs } = await unfinishedPairs(db, voter.id);
  // The pairs of a batch this request has just made: nothing in it can be answered yet, so it need not be read back.
  let made: { id: string; left_q: string; right_q: string }[] | null = null;
  if (!pairs.length) {
    batchId = null;
    // The new batch goes to the open round with the fewest batches so far; a round this voter has finished is passed over.
    for (const round of await roundsByNeed(db)) {
      await growIfSettled(db, round);
      const seed = randomSeed();
      const slice = storedSlice(voter.slice_json);
      const state = await pairingState(db, round, voter.id, slice);
      const issued = pickBatch(state, slice, seed);
      if (!issued.length) continue;
      const newBatchId = randomId();
      const now = nowIso();
      const rows = issued.map((p) => ({ id: randomId(), left_q: p.left, right_q: p.right, p }));
      // Two requests at once (double tap, two devices) must not both create a batch. The insert happens only if the
      // voter still has no unanswered pair; D1 runs each batch as one transaction, so the second request sees the first.
      const res = await db.batch([
        db
          .prepare(
            `INSERT INTO batches (id, round_id, voter_id, seed, created_at, slice_json)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (${UNANSWERED_SQL})
                AND EXISTS (SELECT 1 FROM rounds WHERE id = ?2 AND state = 'open')`,
          )
          .bind(newBatchId, round.id, voter.id, seed, now, sliceJson(slice)),
        ...rows.map((r, i) =>
          db
            .prepare(
              `INSERT INTO batch_pairs (id, batch_id, position, left_q, right_q, is_repeat, reason, issued_at, bridge)
               SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE EXISTS (SELECT 1 FROM batches WHERE id = ?2)`,
            )
            .bind(r.id, newBatchId, i, r.left_q, r.right_q, r.p.isRepeat ? 1 : 0, r.p.reason, now, r.p.bridge ? 1 : 0),
        ),
      ]);
      if (res[0].meta.changes === 1) {
        batchId = newBatchId;
        made = rows;
      } else {
        // Another request won (serve its batch), or this round closed a moment ago (try the next open round).
        const now2 = await unfinishedPairs(db, voter.id);
        if (!now2.pairs.length) continue;
        batchId = now2.batchId;
      }
      break;
    }
    if (!batchId) {
      // No batch: either this voter has judged every pair, or the round closed while the batch was being chosen.
      if (!(await openRounds(db)).length) return c.json({ error: "no_open_round", message: "Voting is closed right now." }, 409);
      return c.json({ done: true, pairs: [], size: 0 });
    }
  }
  // The whole batch, answered pairs included, so the voter can go back and change an answer.
  // Two reads: the pairs, then their current answers through the view. One query joining the pairs to the view made
  // SQLite build the view over every vote on the site for each request (launch audit, 25 Nov 2026).
  const issuedPairs = made
    ? { results: made.map((r) => ({ id: r.id, left_q: r.left_q, right_q: r.right_q, skipped: 0 })) }
    : await db
        .prepare(
          `SELECT bp.id, bp.left_q, bp.right_q, EXISTS (SELECT 1 FROM skips s WHERE s.batch_pair_id = bp.id) AS skipped
             FROM batch_pairs bp WHERE bp.batch_id = ? ORDER BY bp.position`,
        )
        .bind(batchId)
        .all<{ id: string; left_q: string; right_q: string; skipped: number }>();
  type Answered = { id: number; batch_pair_id: string; winner_q: string; close_call: number };
  const answers: Answered[] = !made && issuedPairs.results.length
    ? (
        await db
          .prepare(`SELECT id, batch_pair_id, winner_q, close_call FROM votes_effective WHERE batch_pair_id IN (${issuedPairs.results.map(() => "?").join(",")})`)
          .bind(...issuedPairs.results.map((p) => p.id))
          .all<Answered>()
      ).results
    : [];
  const answerOf = new Map(answers.map((a) => [a.batch_pair_id, a]));
  const all = {
    results: issuedPairs.results.map((p) => {
      const a = answerOf.get(p.id);
      return { ...p, vote_id: a?.id ?? null, winner_q: a?.winner_q ?? null, close_call: a?.close_call ?? null };
    }),
  };
  const text = await questionTexts(db, all.results.flatMap((p) => [p.left_q, p.right_q]));
  const why = await currentReasons(db, all.results.flatMap((p) => (p.vote_id === null ? [] : [p.vote_id])));
  const out = all.results.map((p) => {
    let answer: Record<string, unknown> | null = null;
    if (p.vote_id !== null) {
      const w = why.get(p.vote_id);
      answer = { pick: p.winner_q === p.left_q ? "L" : "R", closeCall: p.close_call === 1, reasons: w?.reasons ?? [], other: w?.other ?? null };
    } else if (p.skipped) answer = { skipped: true };
    return { pairId: p.id, left: text.get(p.left_q), right: text.get(p.right_q), answer };
  });
  const start = out.findIndex((p) => p.answer === null);
  return c.json({ done: false, size: out.length, start: start < 0 ? out.length : start, pairs: out });
}
