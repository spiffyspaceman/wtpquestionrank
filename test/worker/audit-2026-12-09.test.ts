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

describe("migration 0013: the record of what was issued is locked", () => {
  beforeEach(() => mockOutbound());

  it("a batch keeps its round, voter, seed and slice; it ends once; its pairs never change or go", async () => {
    await openNewRound();
    const v = await voter("judge");
    const b = await getBatch(v.cookie);
    const row = await env.DB.prepare("SELECT b.id FROM batches b JOIN batch_pairs p ON p.batch_id = b.id WHERE p.id = ?").bind(b.pairs[0].pairId).first<{ id: string }>();
    const id = row!.id;
    for (const sql of [
      "UPDATE batches SET seed = seed + 1 WHERE id = ?",
      "UPDATE batches SET slice_json = '{}' WHERE id = ?",
      "UPDATE batches SET ended_at = NULL WHERE id = ?",
      "DELETE FROM batches WHERE id = ?",
    ])
      await expect(env.DB.prepare(sql).bind(id).run()).rejects.toThrow(/batch/);
    await expect(env.DB.prepare("UPDATE batch_pairs SET position = position WHERE batch_id = ?").bind(id).run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare("DELETE FROM batch_pairs WHERE batch_id = ?").bind(id).run()).rejects.toThrow(/append-only/);
    // Ending it is allowed once, as a change of set does; ending it again is not.
    await env.DB.prepare("UPDATE batches SET ended_at = ? WHERE id = ? AND ended_at IS NULL").bind(new Date().toISOString(), id).run();
    await expect(env.DB.prepare("UPDATE batches SET ended_at = ? WHERE id = ?").bind(new Date().toISOString(), id).run()).rejects.toThrow(/ends once/);
  });

  it("a question joins play only if it belongs to the round's item set", async () => {
    const round = await openNewRound();
    // The launch set's round: a question from outside its set (any id it does not hold) is refused.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO questions (id, level, cycle, unit, qnum, published, stem, bullets_json, source, text_sha256, created_at) VALUES ('zz-outside', 'State', '2099-00', 1, 1, 1, 'x', '[]', 'x', 'x', 'x')",
    ).run();
    await expect(env.DB.prepare("INSERT INTO round_in_play (round_id, question_id, joined_at) VALUES (?, 'zz-outside', 'x')").bind(round).run()).rejects.toThrow(/item set/);
  });
});

describe("exports (audit P6)", () => {
  beforeEach(() => mockOutbound());

  it("ratings.csv ranks at the site's threshold and, beside it, at the pre-registered one", async () => {
    const round = await openNewRound();
    const [a, b, c, d] = items.slice(0, 4).map((i) => i.id);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pair_counts WHERE round_id = ?").bind(round),
      // a and b meet ten times (pre-registered threshold); c and d five times (the site's).
      env.DB.prepare("INSERT INTO pair_counts (round_id, pool, left_q, right_q, left_wins, n) VALUES (?, 'all', ?, ?, 7, 10)").bind(round, a, b),
      env.DB.prepare("INSERT INTO pair_counts (round_id, pool, left_q, right_q, left_wins, n) VALUES (?, 'all', ?, ?, 4, 5)").bind(round, c, d),
    ]);
    const csv = (await (await admin(`/admin/api/rounds/${round}/export/ratings.csv`)).text()).trim().split("\r\n");
    expect(csv[0]).toBe("pool,question_id,rank,rank_prereg,rating,ci_lo,ci_hi,games,wins,intervals_as_of");
    const row = (id: string) => csv.find((l) => l.startsWith(`all,${id},`))!.split(",");
    // a won 7 of 10, so it is first.
    expect(Number(row(a)[4])).toBeGreaterThan(Number(row(b)[4]));
    expect(row(a)[3]).toBe("1");
    expect(new Set([row(a)[3], row(b)[3]])).toEqual(new Set(["1", "2"]));
    for (const id of [c, d]) {
      expect(row(id)[2]).not.toBe("");
      expect(row(id)[3]).toBe("");
    }
    expect(row(items[5].id)[2]).toBe("");
  });

  it("skips.csv carries the batch's slice and whether the pair was a bridge pair", async () => {
    const round = await openNewRound();
    const v = await voter("judge");
    const p = (await getBatch(v.cookie)).pairs[0];
    expect((await call("/api/skip", { cookie: v.cookie, body: { pairId: p.pairId } })).status).toBe(200);
    const csv = (await (await admin(`/admin/api/rounds/${round}/export/skips.csv`)).text()).trim().split("\r\n");
    expect(csv[0]).toBe("id,created_at,label,voter_id,item_lo,item_hi,is_repeat,client_ms,batch_pair_id,batch_slice,bridge_pair");
    expect(csv[1].endsWith(",,0")).toBe(true);
  });
});

describe("item loader checks", () => {
  const load = (file: unknown) => admin("/admin/api/items", { raw: JSON.stringify(file), headers: { "content-type": "application/octet-stream" } });
  const q = (id: string, o: Record<string, unknown> = {}) => ({
    id, level: "State", cycle: "2020-21", unit: 1, q: 1, published: true, stem: `Stem ${id}?`, bullets: ["One?", "Two?"], source: "test", ...o,
  });

  it("refuses a question with no bullets, a blank bullet, or a year not written like 2016-17", async () => {
    for (const bad of [q("chk-a", { bullets: [] }), q("chk-b", { bullets: ["One?", "  "] }), q("chk-c", { cycle: "2020" }), q("chk-d", { cycle: "twenty" })]) {
      const r = await load({ item_set: "chk", version: 1, items: [bad, q("chk-ok")] });
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ error: "bad_items", ids: [bad.id] });
    }
  });

  it("refuses a known id with a different level, year, unit or number, rather than keep the old ones silently", async () => {
    expect((await load({ item_set: "meta-a", version: 1, items: [q("meta-1"), q("meta-2", { q: 2 })] })).status).toBe(200);
    for (const change of [{ level: "NF" }, { cycle: "2021-22" }, { unit: 2 }, { q: 3 }]) {
      const r = await load({ item_set: "meta-b", version: 1, items: [q("meta-1", change), q("meta-3")] });
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ error: "meta_conflict", ids: ["meta-1"] });
    }
    // The same id with the same details is fine in another set.
    expect((await load({ item_set: "meta-c", version: 1, items: [q("meta-1"), q("meta-4")] })).status).toBe(200);
  });
});

describe("paths the audit found untested", () => {
  beforeEach(() => mockOutbound());

  it("admin lists an item set's questions, in id order, with their text and details", async () => {
    await openNewRound();
    const r = await json(admin("/admin/api/item-sets/state-launch-v1/items"));
    expect(r.items).toHaveLength(items.length);
    expect(r.items.map((q: { id: string }) => q.id)).toEqual([...items.map((i) => i.id)].sort());
    expect(Object.keys(r.items[0]).sort()).toEqual(["bullets_json", "cycle", "id", "level", "qnum", "source", "stem", "text_sha256", "unit", "val_id"]);
    expect((await json(admin("/admin/api/item-sets/no-such-set/items"))).items).toEqual([]);
  });

  it("a skipped bridge pair is marked as one in skips.csv", async () => {
    const round = await openNewRound();
    const v = await voter("judge");
    // Narrow to one unit, with the bridge pair, then skip every pair of the batch.
    expect((await call("/api/slice", { cookie: v.cookie, body: { units: [1], levels: ["State"], bridge: true } })).status).toBe(200);
    const b = await getBatch(v.cookie);
    for (const p of b.pairs) expect((await call("/api/skip", { cookie: v.cookie, body: { pairId: p.pairId } })).status).toBe(200);
    const rows = (await (await admin(`/admin/api/rounds/${round}/export/skips.csv`)).text()).trim().split("\r\n").slice(1);
    expect(rows.length).toBe(b.pairs.length);
    // One bridge pair per batch when anything outside the set is in play; the rest are from the set.
    expect(rows.filter((r) => r.endsWith(",1")).length).toBe(1);
    for (const r of rows) expect(r).toContain('{""units"":[1]');
  });
});
