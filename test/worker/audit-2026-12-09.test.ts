// Fixes from the audit of 9 December 2026 (docs/AUDIT_2026-12-09.md).
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import itemsRaw from "../../items/launch_items_v1.json?raw";
import { DISPLAY } from "../../src/worker/display";
import { admin, call, getBatch, json, mockOutbound, openNewRound, voteN, voter } from "./helpers";

const items: { id: string; stem: string }[] = JSON.parse(itemsRaw).items;
const stemOf = (id: string) => items.find((i) => i.id === id)!.stem;

describe("audit of 9 December 2026", () => {
  beforeEach(() => mockOutbound());

  it("a leaderboard or batch request from another site is refused and marks nothing seen", async () => {
    const round = await openNewRound();
    const v = await voter("judge");
    await voteN(v.cookie, DISPLAY.BOARD_UNLOCK_VOTES);
    for (const site of ["cross-site", "same-site", "none"]) {
      const r = await call("/api/leaderboard", { cookie: v.cookie, headers: { "sec-fetch-site": site } });
      expect(r.status).toBe(403);
      expect(await r.json()).toMatchObject({ error: "cross_site" });
      expect((await call("/api/batch", { cookie: v.cookie, headers: { "sec-fetch-site": site } })).status).toBe(403);
    }
    const seen = () => env.DB.prepare("SELECT count(*) AS n FROM round_board_seen WHERE round_id = ?").bind(round).first<{ n: number }>();
    expect((await seen())!.n).toBe(0);
    // The site's own pages fetch with Sec-Fetch-Site: same-origin; a client that sends no such header is let through.
    expect((await call("/api/leaderboard", { cookie: v.cookie, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
    expect((await seen())!.n).toBe(1);
    expect((await call("/api/leaderboard", { cookie: v.cookie })).status).toBe(200);
  });

  it("an answer in a batch that a change of set ended cannot be changed, even before the next batch is made", async () => {
    await openNewRound();
    const v = await voter("judge");
    const b = await getBatch(v.cookie);
    const p = b.pairs[0];
    expect((await call("/api/vote", { cookie: v.cookie, body: { pairId: p.pairId, pick: "L" } })).status).toBe(200);
    // Before the change of set the answer can change.
    expect((await call("/api/correct", { cookie: v.cookie, body: { pairId: p.pairId, pick: "R" } })).status).toBe(200);
    const s = await json(call("/api/slice", { cookie: v.cookie, body: { units: [1], levels: ["State"] } }));
    expect(s.ok).toBe(true);
    const r = await call("/api/correct", { cookie: v.cookie, body: { pairId: p.pairId, pick: "L" } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: "batch_closed" });
  });

  it("a question shows a rank at exactly DISPLAY.RANK_SHOWN_AT comparisons, and nothing but its count one below", async () => {
    const round = await openNewRound();
    const v = await voter("judge");
    await voteN(v.cookie, DISPLAY.BOARD_UNLOCK_VOTES);
    // Replace the cache with a known one: A meets B four times and C once, so A has 5 comparisons, B 4 and C 1.
    const [a, bq, cq] = [items[0].id, items[1].id, items[2].id];
    const at = DISPLAY.RANK_SHOWN_AT;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pair_counts WHERE round_id = ?").bind(round),
      ...["all", "adults", "judge"].flatMap((pool) => [
        env.DB.prepare("INSERT INTO pair_counts (round_id, pool, left_q, right_q, left_wins, n) VALUES (?, ?, ?, ?, ?, ?)").bind(round, pool, a, bq, 3, at - 1),
        env.DB.prepare("INSERT INTO pair_counts (round_id, pool, left_q, right_q, left_wins, n) VALUES (?, ?, ?, ?, ?, ?)").bind(round, pool, a, cq, 1, 1),
      ]),
    ]);
    const board = await json(call("/api/leaderboard", { cookie: v.cookie }));
    const row = (id: string) => board.rows.find((r: any) => r.stem === stemOf(id));
    expect(row(a)).toMatchObject({ rank: 1, games: at, wins: 4 });
    expect(row(a).rating).not.toBeNull();
    for (const id of [bq, cq]) {
      expect(row(id)).toMatchObject({ rank: null, rating: null, lo: null, hi: null, wins: null, reasons: [] });
      expect(row(id).games).toBeLessThan(at);
    }
    // Head-to-head counts take only pairs of two ranked questions; here there are none.
    for (const cells of Object.values(board.h2h) as unknown[][]) expect(cells).toEqual([]);
  });

  it("admin paging takes only whole numbers: Infinity or junk reads as the first page, not a 500", async () => {
    const round = await openNewRound();
    for (const q of ["page=Infinity", "page=-3", "page=abc", "page=1e400"]) expect((await admin(`/admin/api/votes?${q}`)).status).toBe(200);
    for (const q of ["after=Infinity", "after=1e400"]) {
      expect((await admin(`/admin/api/backup/votes?${q}`)).status).toBe(200);
      expect((await admin(`/admin/api/rounds/${round}/export-votes?${q}`)).status).toBe(200);
    }
  });
});
