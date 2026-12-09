// What a voter is shown of a question, and the reasons given with an answer. Question ids never leave the server.
import { shownNotes, type ShownNote } from "./notes";
import { chunks } from "./util";

export interface QuestionText {
  stem: string;
  bullets: string[];
  /** Published footnote markers, [part, offset, mark], and the footnotes (owner decision, 25 Nov 2026). */
  marks: [number, number, string][];
  notes: ShownNote[];
}

export async function questionRows(db: D1Database, ids: string[]) {
  if (!ids.length) return [];
  type Q = { id: string; stem: string; bullets_json: string; level: string; cycle: string; unit: number; qnum: number; notes_json: string | null };
  // In chunks: D1 allows 100 bound parameters per query, and a leaderboard can list more questions than that. The
  // chunks go in one db.batch, so a long list costs one round trip, not one per chunk.
  const parts = chunks([...new Set(ids)]);
  const res = await db.batch<Q>(
    parts.map((part) =>
      db.prepare(`SELECT id, stem, bullets_json, level, cycle, unit, qnum, notes_json FROM questions WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part),
    ),
  );
  return res.flatMap((r) => r.results);
}

/** What a voter sees while judging: the stem, the bullets and the published footnotes. Never ids, cycle, unit or level. */
export async function questionTexts(db: D1Database, ids: string[]): Promise<Map<string, QuestionText>> {
  return new Map((await questionRows(db, ids)).map((q) => [q.id, { stem: q.stem, bullets: JSON.parse(q.bullets_json), ...shownNotes(q.notes_json) }]));
}


/** A vote's current reasons (the newest correction's, or its own). */
export async function currentReasons(db: D1Database, voteIds: number[]) {
  const out = new Map<number, { reasons: string[]; other: string | null }>();
  if (!voteIds.length) return out;
  const r = await db
    .prepare(`SELECT vote_id, reason, note FROM vote_reasons_effective WHERE vote_id IN (${voteIds.map(() => "?").join(",")}) ORDER BY reason`)
    .bind(...voteIds)
    .all<{ vote_id: number; reason: string; note: string | null }>();
  for (const x of r.results) {
    const g = out.get(x.vote_id) ?? { reasons: [], other: null };
    if (x.reason === "other") g.other = x.note ?? "";
    else g.reasons.push(x.reason);
    out.set(x.vote_id, g);
  }
  return out;
}
