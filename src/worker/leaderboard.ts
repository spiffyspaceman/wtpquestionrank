// GET /api/leaderboard: ranks, groups and head-to-head counts for the boards a voter may see.
import type { Context } from "hono";
import { POOLED_ROLES } from "../rating/config";
import { summaryOf } from "./summaries";
import { board, boardFloor, boardRounds, firstVoteCount, ROLE_NAMES, roundItems, tieKey, visiblePools } from "./data";
import type { AppEnv } from "./env";
import sourcesFile from "../../items/sources_v1.json";
import { HELD } from "./staging";
import { storedSlice } from "./slice";
import { DISPLAY } from "./display";
import { shownNotes } from "./notes";
import { nowIso } from "./util";
import { questionRows } from "./questions";

// ---------- leaderboard: 404 without a session ----------

export const SOURCES = (sourcesFile as { sources: Record<string, { label: string; url: string }[]> }).sources;

/** The groupings of the head-to-head chart. The labels are the ones the leaderboard page gives its groups. */
export const H2H_GROUPS: Record<string, (q: { unit: number; cycle: string; qnum: number; stem: string }) => string> = {
  unit: (q) => `Unit ${q.unit}`,
  year: (q) => q.cycle,
  qnum: (q) => `Question ${q.qnum}`,
  quote: (q) => (/[“"]/.test(q.stem) ? "Quote in stem" : "No quote"),
};

export interface GroupRow {
  rank: number | null;
  rating: number | null;
}

/**
 * Average rating per unit or year over ranked questions only (10+ comparisons), so an unplayed question's starting
 * 1000 cannot pull an average. `n` counts every question in the group; `ranked` those that count.
 */
export function groupBy<T extends GroupRow>(rows: T[], label: (r: T) => string, order: (r: T) => string | number) {
  const groups = new Map<string, { label: string; order: string | number; n: number; ratings: number[] }>();
  for (const r of rows) {
    const k = label(r);
    const g = groups.get(k) ?? { label: k, order: order(r), n: 0, ratings: [] };
    g.n++;
    if (r.rank !== null && r.rating !== null) g.ratings.push(r.rating);
    groups.set(k, g);
  }
  return [...groups.values()]
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map((g) => ({
      label: g.label,
      n: g.n,
      ranked: g.ratings.length,
      mean: g.ratings.length ? Math.round(g.ratings.reduce((s, x) => s + x, 0) / g.ratings.length) : null,
      min: g.ratings.length ? Math.min(...g.ratings) : null,
      max: g.ratings.length ? Math.max(...g.ratings) : null,
    }));
}

export async function leaderboardRoute(c: Context<AppEnv>): Promise<Response> {
  const db = c.env.DB;
  const voter = c.get("voter");
  const [rounds, votes] = await Promise.all([boardRounds(db), firstVoteCount(db, voter.id)]);
  if (!rounds.length) return c.json({ error: "no_round" }, 404);
  if (votes < DISPLAY.BOARD_UNLOCK_VOTES)
    return c.json({ error: "locked", votes, unlockAt: DISPLAY.BOARD_UNLOCK_VOTES }, 403);
  const pools = visiblePools(voter.role);
  const asked = c.req.query("pool");
  if (asked !== undefined && !(pools as string[]).includes(asked)) return c.json({ error: "pool_not_allowed" }, 403);

  // Which round's board: the one asked for, or else the round this voter has judged most.
  let round = rounds.find((r) => r.id === c.req.query("round"));
  if (!round) {
    const mine = await db
      .prepare("SELECT round_id FROM votes WHERE voter_id = ? AND is_repeat = 0 GROUP BY round_id ORDER BY count(*) DESC")
      .bind(voter.id)
      .all<{ round_id: string }>();
    round = mine.results.map((m) => rounds.find((r) => r.id === m.round_id)).find(Boolean) ?? rounds[0];
  }

  // Every board the voter may see is shown at once (owner decision, late 25 Nov 2026). A wait for a minimum number
  // of voters behind a board can be switched back on with BOARD_MIN_VOTERS: with one or two voters, each can work
  // out the other's picks from it, which the owner accepted among people he trusts.
  const floor = boardFloor(c.env.BOARD_MIN_VOTERS);
  const who = floor
    ? (
        await db
          .prepare(
            `SELECT DISTINCT v.role, v.voter_id FROM votes v JOIN voters u ON u.id = v.voter_id
              WHERE v.round_id = ? AND v.is_repeat = 0 AND u.revoked_at IS NULL`,
          )
          .bind(round.id)
          .all<{ role: string; voter_id: string }>()
      ).results
    : [];
  // People, not rows: a voter whose role the owner changed has votes under two roles and is still one person
  // behind the adults board.
  const votersIn = (p: string) => new Set(who.filter((w) => (p === "adults" ? (POOLED_ROLES as readonly string[]).includes(w.role) : w.role === p)).map((w) => w.voter_id)).size;
  const openPools = floor ? pools.filter((p) => votersIn(p) >= floor) : [...pools];
  const poolName = (p: string) => (p === "adults" ? "All adults" : ROLE_NAMES[p] ?? p);
  const waitingFor = pools.filter((p) => !openPools.includes(p)).map((p) => ({ name: poolName(p), need: floor }));
  // No board yet: nothing is shown, so nothing is marked as seen.
  if (!openPools.length) return c.json({ error: "too_few_voters", need: floor }, 403);
  if (asked !== undefined && !openPools.includes(asked as (typeof pools)[number])) return c.json({ error: "pool_too_small", need: floor }, 403);
  const pool: string = asked ?? openPools[0];

  const { fit, rows: byRating, snapshot, counts } = await (await board(db, round))(pool);
  // Ranked questions in rank order, then the unranked ones by comparisons so far. An unranked question's rating is
  // not sent, so its place in the list must not follow that rating either.
  const rows = [
    ...byRating.filter((r) => r.rank !== null),
    ...byRating.filter((r) => r.rank === null).sort((a, b) => b.games - a.games || tieKey(a.id) - tieKey(b.id)),
  ];
  const index = new Map(rows.map((r, i) => [r.id, i]));


  // Reasons voters gave when each question won, in this pool (owner decision, 25 Nov 2026). Codes only: an Other
  // note is counted as "other" and its words are never sent.
  const roles = pool === "all" ? null : pool === "adults" ? [...POOLED_ROLES] : [pool];
  const why = await db
    .prepare(
      `SELECT v.winner_q AS q, x.reason, count(*) AS n
         FROM vote_reasons_effective x JOIN votes_effective v ON v.id = x.vote_id JOIN voters u ON u.id = v.voter_id
        WHERE v.round_id = ? AND v.is_repeat = 0 AND u.revoked_at IS NULL
          ${roles ? `AND v.role IN (${roles.map(() => "?").join(",")})` : ""}
        GROUP BY v.winner_q, x.reason`,
    )
    .bind(round.id, ...(roles ?? []))
    .all<{ q: string; reason: string; n: number }>();
  const reasonsBy = new Map<string, { code: string; n: number }[]>();
  for (const w of why.results) reasonsBy.set(w.q, [...(reasonsBy.get(w.q) ?? []), { code: w.reason, n: w.n }]);
  // The leaderboard (never the voting page) also shows each question's level, year, unit, number and quoted sources.
  // Owner decision, 25 Nov 2026; logged in DEVIATIONS.md. Question ids still never leave the server.
  const meta = new Map((await questionRows(db, rows.map((r) => r.id))).map((q) => [q.id, q]));
  const isRanked = new Set(rows.filter((r) => r.rank !== null).map((r) => r.id));

  // Head-to-head counts for the browser's chart, already added up by group (unit, year, question number, quote in
  // the stem): how often a question of group a beat one of group b. Nothing per question is sent, and only pairs of
  // two ranked questions count: a group can hold a single question (the first of a year to join play), and its row
  // would then be that question's own wins, which an unranked question must not show.
  const h2h: Record<string, Map<string, { a: string; b: string; aw: number; n: number }>> = {};
  for (const [dim, label] of Object.entries(H2H_GROUPS)) {
    const cells = (h2h[dim] = new Map());
    for (const pc of counts) {
      if (!isRanked.has(pc.left) || !isRanked.has(pc.right)) continue;
      const l = meta.get(pc.left), r = meta.get(pc.right);
      if (!l || !r) continue;
      let a = label(l), b = label(r), aw = pc.leftWins;
      if (a === b) continue;
      if (a > b) [a, b, aw] = [b, a, pc.n - pc.leftWins];
      const cur = cells.get(a + "\u0000" + b) ?? { a, b, aw: 0, n: 0 };
      cur.aw += aw;
      cur.n += pc.n;
      cells.set(a + "\u0000" + b, cur);
    }
  }
  const out = rows.map((r) => {
    const q = meta.get(r.id)!;
    // A question with fewer than ten comparisons has no rank, and its rating so far is mostly chance: the page gets
    // its comparison count only (owner decision, 25 Nov 2026).
    const ranked = r.rank !== null;
    return {
      rank: r.rank,
      rating: ranked ? Math.round(r.rating) : null,
      lo: !ranked || r.lo === null ? null : Math.round(r.lo),
      hi: !ranked || r.hi === null ? null : Math.round(r.hi),
      games: r.games,
      wins: ranked ? r.wins : null,
      // Every reason is given with a win, so an unranked question's reason counts would bound its win count.
      reasons: ranked ? (reasonsBy.get(r.id) ?? []).sort((a, b) => b.n - a.n || (a.code < b.code ? -1 : 1)) : [],
      stem: q.stem,
      bullets: JSON.parse(q.bullets_json) as string[],
      summary: summaryOf(r.id),
      ...shownNotes(q.notes_json),
      about: { level: q.level, cycle: q.cycle, unit: q.unit, question: q.qnum, sources: SOURCES[r.id] ?? [] },
    };
  });
  const staged = round.staged
    ? { inPlay: rows.length, total: (await roundItems(db, round.item_set_id)).filter((id) => !HELD.has(id) || index.has(id)).length }
    : null;

  // Seen, round by round: later votes in this round carry after_board = 1 (migration 0005). Marked only once the
  // board is built and about to be sent, so a failure above cannot record a board the voter never saw.
  const seenAt = nowIso();
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO round_board_seen (voter_id, round_id, seen_at) VALUES (?, ?, ?)").bind(voter.id, round.id, seenAt),
    db.prepare("UPDATE voters SET board_seen_at = ? WHERE id = ? AND board_seen_at IS NULL").bind(seenAt, voter.id),
  ]);
  return c.json({
    pool,
    pools: openPools.map((p) => ({ id: p, name: poolName(p) })),
    // Boards this voter may see that are still waiting for voters.
    waiting: waitingFor,
    // The viewer's own choice of units and level, offered as a filter on the page (never applied by the server).
    slice: storedSlice(voter.slice_json),
    round: { id: round.id, name: round.name, state: round.state },
    // A staged round: how many of its questions are in play so far (the rows), out of how many in all.
    staged,
    rounds: rounds.map((r) => ({ id: r.id, name: r.name })),
    votes: fit.nVotes,
    intervalsAsOf: snapshot?.computed_at ?? null,
    rows: out,
    h2h: Object.fromEntries(Object.entries(h2h).map(([dim, cells]) => [dim, [...cells.values()]])),
    groups: { units: groupBy(out, (r) => `Unit ${r.about.unit}`, (r) => r.about.unit), years: groupBy(out, (r) => r.about.cycle, (r) => r.about.cycle) },
  });
}
