// Admin page. Runs the rater bootstrap in this browser with the same rating module the Worker uses.
import { RATING } from "../rating/config";
import { buildRoundExport, votesCsvFrom, type ExportVoteRow } from "../worker/export-shape";
import { POOLS, poolsForRole } from "../worker/pools";
import { REASONS } from "../worker/reasons";
import type { Vote } from "../rating/rating";
import { runBootJob, type BootJob, type BootResult } from "./bootstrap-job";
import { $, api, ApiError, el, fmtDate, say, show } from "./common";
import { sliceLabel, storedSlice } from "../worker/slice";

/** A voter's set as admin shows it, bridge pair included. */
const choiceLabel = (json: string | null): string => {
  const s = storedSlice(json);
  return sliceLabel(s) + (s?.bridge ? ", plus a bridge pair" : "");
};

const BOOT_SEED = 20261124; // PREREG_Human_vs_LLM.md §6
const PREREG_ITEM_SHA = "8cb28a9e4f2ef1f5a4f687e6e25d78b1f7d95faf431ef04d240efb2fb53510d0";

interface Round {
  id: string;
  name: string;
  item_set_id: string;
  state: string;
  created_at: string;
  opened_at: string | null;
  frozen_at: string | null;
  closed_at: string | null;
  n_votes: number;
  n_voters: number;
  /** Staged rounds (migration 0008): questions come into play in groups. */
  staged: number;
  auto_grow: number;
  n_in_play: number;
  n_items: number;
}
interface ItemSet {
  id: string;
  name: string;
  version: number;
  file_sha256: string;
  created_at: string;
  frozen_at: string | null;
  n_items: number;
}
interface Status {
  actor: string;
  rounds: Round[];
  itemSets: ItemSet[];
  lastExportAt: string | null;
  exportOverdue: boolean;
  roles: { id: string; name: string }[];
  pools: string[];
  stage: { FIRST: number; STEP: number; SETTLED_ADULT_GAMES: number };
}

const msg = $("#msg");
let status: Status;
let votesPage = 0;
let lastCodes: { label: string; role: string; code: string }[] = [];

function options(select: HTMLSelectElement, opts: [string, string][], keep = true): void {
  const prev = select.value;
  select.replaceChildren(...opts.map(([v, t]) => el("option", { value: v }, t)));
  if (keep && opts.some(([v]) => v === prev)) select.value = prev;
}

function table(t: HTMLTableElement, head: string[], rows: (string | number | Node | null)[][], numeric: number[] = []): void {
  t.replaceChildren(
    el("thead", {}, el("tr", {}, ...head.map((h, i) => el("th", numeric.includes(i) ? { class: "num" } : {}, h)))),
    el(
      "tbody",
      {},
      ...rows.map((r) =>
        el("tr", {}, ...r.map((c, i) => el("td", numeric.includes(i) ? { class: "num" } : {}, c === null ? "" : c instanceof Node ? c : String(c)))),
      ),
    ),
  );
}

/** A role as the page names it ("Judge"), from the id the server stores ("judge"). */
const roleName = (id: string): string => status?.roles.find((r) => r.id === id)?.name ?? id;

function button(text: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", { type: "button", ...(cls ? { class: cls } : {}) }, text);
  b.addEventListener("click", onClick);
  return b;
}

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function act(fn: () => Promise<unknown>, okText?: string): Promise<void> {
  say(msg, "");
  try {
    await fn();
    if (okText) say(msg, okText, "ok");
  } catch (err) {
    say(msg, err instanceof ApiError ? err.message : String(err), "error");
  }
  await refresh();
}

// ---------- rounds ----------

/** How many questions a round holds and, for a staged round, how many are in play and how more join. */
function questionsCell(r: Round): string {
  if (!r.staged) return String(r.n_items);
  const how = r.auto_grow ? `${status.stage.STEP} more join by themselves at ${status.stage.SETTLED_ADULT_GAMES} adult comparisons each` : "more join only when you add them";
  if (r.state === "draft") return `${r.n_items}; opens with ${Math.min(status.stage.FIRST, r.n_items)}, ${how}`;
  return r.n_in_play >= r.n_items ? `${r.n_items}, all in play` : `${r.n_in_play} of ${r.n_items} in play; ${how}`;
}

function roundActions(r: Round): Node {
  const wrap = el("div");
  const group = (label: string, ...items: Node[]) =>
    el("div", { class: "btn-group" }, el("span", { class: "label" }, label), el("div", { class: "btns" }, ...items));
  const confirmAct = (verb: string, path: string, warn: string, cls = "") =>
    button(
      verb,
      () => {
        if (confirm(`${verb} "${r.name}"? ${warn}`)) void act(() => api(path, { body: {} }), `${verb}: done.`);
      },
      cls,
    );
  const state: Node[] = [
    button("Rename", () => {
      const name = prompt("New name for this round", r.name)?.trim();
      if (name && name !== r.name) void act(() => api(`/admin/api/rounds/${r.id}/rename`, { body: { name } }), "Renamed.");
    }),
  ];
  const g = status.stage;
  if (r.state === "draft")
    state.push(
      confirmAct(
        "Open",
        `/admin/api/rounds/${r.id}/open`,
        r.staged
          ? `Voters can vote as soon as it opens, and its item set freezes. It opens in stages: ${Math.min(g.FIRST, r.n_items)} of its ${r.n_items} questions first.`
          : "Voters can vote as soon as it opens, and its item set freezes.",
      ),
    );
  if (r.state === "open") state.push(confirmAct("Freeze", `/admin/api/rounds/${r.id}/freeze`, "No more votes will be accepted."));
  if (r.state === "open" || r.state === "frozen") state.push(confirmAct("Close", `/admin/api/rounds/${r.id}/close`, "Voters will no longer see it.", "danger"));
  if (state.length) wrap.append(group("Round", ...state));
  // Staging: fixed once the round opens; whether it grows by itself can change at any time.
  const staging = (body: Record<string, boolean>, done: string) => () => void act(() => api(`/admin/api/rounds/${r.id}/staging`, { body }), done);
  const stage: Node[] = [];
  if (r.state === "draft")
    stage.push(
      r.staged
        ? button("Open all at once instead", staging({ staged: false }, "This round will open with every question in play."))
        : button("Open in stages", staging({ staged: true, autoGrow: true }, `This round will open with ${Math.min(g.FIRST, r.n_items)} questions in play; more join as they settle.`)),
    );
  if (r.staged && (r.state === "draft" || r.state === "open"))
    stage.push(
      r.auto_grow
        ? button("Stop adding by itself", staging({ autoGrow: false }, "Questions now join only when you add them, including those a judge's chosen units would bring in."))
        : button("Add by itself", staging({ autoGrow: true }, `${g.STEP} questions join whenever every question in play has ${g.SETTLED_ADULT_GAMES} adult comparisons.`)),
    );
  if (r.staged && r.state === "open" && r.n_in_play < r.n_items)
    stage.push(
      button(`Add ${Math.min(g.STEP, r.n_items - r.n_in_play)} now`, () => {
        if (confirm(`Add the next ${Math.min(g.STEP, r.n_items - r.n_in_play)} questions to "${r.name}" now? Questions that join cannot be taken out again.`))
          void act(() => api(`/admin/api/rounds/${r.id}/grow`, { body: {} }), "Added.");
      }),
    );
  if (stage.length) wrap.append(group("Questions", ...stage));
  if (r.state !== "draft") {
    wrap.append(
      group(
        "Ratings",
        button("Refresh intervals", () => void refreshIntervals(r)),
        button("Rebuild caches", () => void act(() => api(`/admin/api/rounds/${r.id}/rebuild`, { body: {} }), "Caches rebuilt from the vote log.")),
      ),
      group(
        "Export",
        button("JSON", () => void pagedExport(r, "json")),
        button("votes CSV", () => void pagedExport(r, "votes")),
        ...["skips", "reasons", "corrections", "ratings", "voters"].map((k) => el("a", { class: "button", href: `/admin/api/rounds/${r.id}/export/${k}.csv` }, `${k} CSV`)),
      ),
    );
  }
  return wrap;
}

/**
 * JSON (the analysis input) and votes CSV are fetched in pages of at most 2,000 votes and joined here, so no single
 * request's work grows with the round (Workers Free allows 10 ms of CPU per request).
 */
async function pagedExport(r: Round, kind: "json" | "votes"): Promise<void> {
  say(msg, "Exporting...");
  try {
    const votes: ExportVoteRow[] = [];
    let after = 0;
    for (;;) {
      const page = await api<{ votes: ExportVoteRow[]; next: number | null }>(`/admin/api/rounds/${r.id}/export-votes?after=${after}`);
      votes.push(...page.votes);
      if (page.next === null) break;
      after = page.next;
    }
    // Voters and skips come last, so a voter whose first vote landed while the pages were being read is in the list.
    const meta = await api<Parameters<typeof buildRoundExport>[0]>(`/admin/api/rounds/${r.id}/export-meta?kind=${kind}`);
    if (kind === "json") download(`wtpqr-round-${r.id}.json`, JSON.stringify(buildRoundExport(meta, votes)), "application/json");
    else download(`wtpqr-votes-${r.id}.csv`, votesCsvFrom(votes), "text/csv");
    say(msg, `Exported ${votes.length} votes.`, "ok");
    await refresh();
  } catch (err) {
    say(msg, err instanceof ApiError ? err.message : String(err), "error");
  }
}

/** One pool's bootstrap in a Web Worker; on this page's own thread if a worker cannot start. */
function bootInWorker(job: BootJob): Promise<BootResult> {
  return new Promise((resolve, reject) => {
    const here = () => {
      try {
        resolve(runBootJob(job));
      } catch (err) {
        reject(err);
      }
    };
    let w: Worker;
    try {
      w = new Worker(new URL("./bootstrap-worker.ts", import.meta.url), { type: "module" });
    } catch {
      return here();
    }
    w.addEventListener("message", (e: MessageEvent<BootResult>) => {
      w.terminate();
      resolve(e.data);
    });
    w.addEventListener("error", (e) => {
      e.preventDefault();
      w.terminate();
      here();
    });
    w.postMessage(job);
  });
}

/** Run the jobs, as many at once as this computer has cores; results come back in the order of the jobs. */
async function bootAll(jobs: BootJob[], progress: (done: number) => void): Promise<BootResult[]> {
  const results: BootResult[] = new Array(jobs.length);
  let next = 0;
  let done = 0;
  const lane = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await bootInWorker(jobs[i]);
      progress(++done);
    }
  };
  const lanes = Math.max(1, Math.min(jobs.length, navigator.hardwareConcurrency || 2));
  await Promise.all(Array.from({ length: lanes }, lane));
  return results;
}

/**
 * 1,000-rep rater bootstrap per pool, in this browser, then saved as snapshots. Each pool runs in a Web Worker, so a
 * large round does not freeze the tab; the numbers are those of the same call on the page's own thread.
 */
async function refreshIntervals(r: Round): Promise<void> {
  const out = $("#bootMsg");
  say(out, "Downloading votes...");
  try {
    const input = await api<{ items: string[]; votes: { id: number; l: string; r: string; w: string; rater: string; role: string }[] }>(
      `/admin/api/rounds/${r.id}/bootstrap-input`,
    );
    const all: (Vote & { id: number })[] = input.votes.map((v) => ({ id: v.id, left: v.l, right: v.r, winner: v.w, rater: v.rater, role: v.role }));
    const t0 = performance.now();
    const pools = POOLS.map((pool) => ({ pool, votes: all.filter((v) => poolsForRole(v.role!).includes(pool)) })).filter((x) => x.votes.length);
    say(out, `Bootstrapping ${pools.length} ${pools.length === 1 ? "pool" : "pools"}...`);
    const results = await bootAll(
      pools.map(({ votes }) => ({ items: input.items, votes, reps: RATING.BOOTSTRAP_REPS, seed: BOOT_SEED })),
      (done) => say(out, `Bootstrapping: ${done} of ${pools.length} pools done...`),
    );
    const snapshots = pools.map(({ pool, votes }, i) => ({
      pool,
      n_votes: votes.length,
      n_raters: new Set(votes.map((v) => v.rater)).size,
      last_vote_id: Math.max(...votes.map((v) => v.id)),
      config: { RATING, reps: RATING.BOOTSTRAP_REPS, seed: BOOT_SEED, unit: "rater" },
      payload: {
        ids: input.items,
        rating: results[i].rating,
        ratingLo: results[i].ratingLo,
        ratingHi: results[i].ratingHi,
        rankLo: results[i].rankLo,
        rankHi: results[i].rankHi,
        games: results[i].games,
      },
    }));
    if (!snapshots.length) return say(out, "No votes yet.", "warn");
    await api(`/admin/api/rounds/${r.id}/snapshots`, { body: { snapshots } });
    say(out, `Intervals saved for ${snapshots.length} pools in ${((performance.now() - t0) / 1000).toFixed(1)} s.`, "ok");
  } catch (err) {
    say(out, err instanceof ApiError ? err.message : String(err), "error");
  }
}

// ---------- the full question set that ships with the site ----------

interface BuiltinSet {
  id: string;
  roundName: string;
  questions: number;
  cycles: string;
  loaded: boolean;
  /** False when the site holds an older build of the file: its footnotes have corrections waiting. */
  current: boolean;
  toAdd: number;
  rounds: string[];
}
/** A set with something still to load: the set itself, its round, more questions, or corrected footnotes. */
const builtinWaiting = (b: BuiltinSet) => !b.loaded || !b.rounds.length || b.toAdd > 0 || !b.current;

async function loadBuiltin(): Promise<BuiltinSet[]> {
  const sets = (await api<{ sets: BuiltinSet[] }>("/admin/api/builtin-sets")).sets;
  table(
    $<HTMLTableElement>("#builtin"),
    ["Round", "Item set", "Questions", "Covers", "Loaded", "Round state"],
    sets.map((b) => [b.roundName, el("span", { class: "mono" }, b.id), b.questions, b.cycles, b.loaded ? (b.toAdd ? `yes; ${b.toAdd} more to add` : b.current ? "yes" : "yes; corrected footnotes to load") : "no", b.rounds.join(", ") || "none"]),
    [2],
  );
  // Say so at the top of the page when the bundled questions are not all on the site yet: the button itself sits far
  // down, under Items.
  const waiting = sets.filter(builtinWaiting);
  const n = waiting.reduce((sum, b) => sum + (b.loaded ? b.toAdd : b.questions), 0);
  $("#builtinBannerText").textContent = !waiting.some((b) => b.loaded)
    ? `The full question set (${n} questions) is not loaded yet.`
    : n > 0
      ? `${n} more questions are ready to add to the full question set.`
      : "The full question set has corrected footnotes to load. No question text changes.";
  show($("#builtinBanner"), waiting.length > 0);
  return sets;
}

function loadOrUpdateBuiltin(): void {
  void (async () => {
    try {
      const sets = await loadBuiltin();
      const todo = sets.filter(builtinWaiting);
      if (!todo.length) return say(msg, "The full question set is loaded and up to date, and has a round.", "ok");
      const n = todo.reduce((sum, b) => sum + (b.loaded ? b.toAdd : b.questions), 0);
      const adding = todo.some((b) => b.loaded);
      const notesOnly = adding && n === 0;
      if (
        !confirm(
          notesOnly
            ? "Load the corrected footnotes? No question is added and no question text changes."
            : adding
              ? `Add ${n} more questions to the set? They join the round at once. A loaded question's text can never change.`
              : `Load ${n} questions and make a draft round? More can be added later; a loaded question's text can never change.`,
        )
      )
        return;
      for (const b of todo) {
        say(msg, `Loading ${b.roundName}...`);
        await api(`/admin/api/builtin-sets/${b.id}`, { body: {} });
      }
      say(msg, notesOnly ? "Footnotes updated." : adding ? `${n} questions added to the set.` : `${n} questions loaded; the round is a draft under Rounds.`, "ok");
      await refresh();
    } catch (err) {
      say(msg, err instanceof ApiError ? err.message : String(err), "error");
    }
  })();
}
$("#builtinBtn").addEventListener("click", loadOrUpdateBuiltin);
$("#builtinBtnTop").addEventListener("click", loadOrUpdateBuiltin);

// ---------- full backup ----------

/** Every table that is not a cache or a credential, read a page at a time and saved as one JSON file. */
async function fullBackup(): Promise<void> {
  say(msg, "Backing up...");
  try {
    const head = await api<{ exportedAt: string; migrations: string[]; tables: { name: string; rows: number }[] }>("/admin/api/backup");
    const tables: Record<string, unknown[]> = {};
    for (const t of head.tables) {
      const rows: unknown[] = [];
      let after = 0;
      for (;;) {
        const page = await api<{ rows: unknown[]; next: number | null }>(`/admin/api/backup/${t.name}?after=${after}`);
        rows.push(...page.rows);
        if (page.next === null) break;
        after = page.next;
      }
      tables[t.name] = rows;
      say(msg, `Backing up... ${t.name}`);
    }
    download(`wtpqr-backup-${head.exportedAt.slice(0, 10)}.json`, JSON.stringify({ exportedAt: head.exportedAt, migrations: head.migrations, tables }), "application/json");
    const total = Object.values(tables).reduce((s, r) => s + r.length, 0);
    say(msg, `Backup saved: ${total} rows in ${head.tables.length} tables.`, "ok");
    await refresh();
  } catch (err) {
    say(msg, err instanceof ApiError ? err.message : String(err), "error");
  }
}
$("#backupBtn").addEventListener("click", () => void fullBackup());

// ---------- codes ----------

/** One-tap invite link: the code rides after "#", which browsers never send to the server. */
const inviteLink = (code: string) => `${location.origin}/#${code}`;

function copyButton(text: string): HTMLButtonElement {
  const b = button("Copy link", () => {
    void navigator.clipboard.writeText(text).then(
      () => (b.textContent = "Copied"),
      () => (b.textContent = "Copy failed"),
    );
  });
  return b;
}

function renderCodes(): void {
  show($("#newCodesOut"), lastCodes.length > 0);
  table(
    $<HTMLTableElement>("#codesTable"),
    ["Label", "Role", "Code", "Invite link", ""],
    lastCodes.map((c) => [c.label, roleName(c.role), el("span", { class: "mono" }, c.code), el("span", { class: "mono" }, inviteLink(c.code)), copyButton(inviteLink(c.code))]),
  );
}

/** "Show link" fetches the voter's code (recomputed server-side, audited) and shows it with a copy button. */
function revealCell(label: string): HTMLElement {
  const cell = el("div");
  cell.append(
    button("Show link", async () => {
      try {
        const r = await api<{ code: string }>(`/admin/api/codes/reveal?label=${encodeURIComponent(label)}`);
        cell.replaceChildren(el("span", { class: "mono" }, r.code), el("br"), el("span", { class: "mono" }, inviteLink(r.code)), el("br"), copyButton(inviteLink(r.code)));
      } catch (err) {
        cell.replaceChildren(el("span", { class: "muted" }, err instanceof ApiError ? err.message : String(err)));
      }
    }),
  );
  return cell;
}

// ---------- sign-up links (email sign-up) ----------

interface JoinLink {
  id: string;
  created_at: string;
  closed_at: string | null;
  n_signed_up: number;
}

function joinLinkCell(l: JoinLink): HTMLElement {
  const cell = el("div");
  cell.append(
    button("Show link", async () => {
      try {
        const r = await api<{ link: string }>(`/admin/api/join-links/${l.id}/reveal`);
        cell.replaceChildren(el("span", { class: "mono" }, r.link), el("br"), copyButton(r.link));
      } catch (err) {
        cell.replaceChildren(el("span", { class: "muted" }, err instanceof ApiError ? err.message : String(err)));
      }
    }),
  );
  return cell;
}

async function loadJoinLinks(): Promise<void> {
  const links = (await api<{ links: JoinLink[] }>("/admin/api/join-links")).links;
  const t = $<HTMLTableElement>("#joinLinks");
  show(t, links.length > 0);
  table(
    t,
    ["Made", "State", "Signed up", "Link", "Close"],
    links.map((l) => [
      fmtDate(l.created_at),
      l.closed_at ? `closed ${fmtDate(l.closed_at)}` : "open",
      l.n_signed_up,
      l.closed_at ? null : joinLinkCell(l),
      l.closed_at
        ? null
        : button(
            "Close",
            () => {
              if (confirm("Close this sign-up link? Nobody new can sign up with it. People who already signed up keep their access."))
                void act(() => api(`/admin/api/join-links/${l.id}/close`, { body: {} }), "Sign-up link closed.");
            },
            "danger",
          ),
    ]),
    [2],
  );
}

$("#newJoinLink").addEventListener("click", () => void act(() => api("/admin/api/join-links", { body: {} }), "Sign-up link made. Press Show link to copy it."));

/** A voter's role, with a way to change it: for someone who chose the wrong one at sign-up. */
function roleCell(v: Record<string, any>): HTMLElement | string {
  if (v.revoked_at) return roleName(v.role);
  // Student is not offered for someone who signed up by email: no address is kept for a student.
  const roles = status.roles.filter((r) => r.id !== "student" || !v.email);
  const s = el("select", { "aria-label": `Role of ${v.label}` }, ...roles.map((r) => el("option", { value: r.id }, r.name)));
  s.value = v.role;
  s.addEventListener("change", () => {
    const to = s.value;
    if (confirm(`Change ${v.label} from ${roleName(v.role)} to ${roleName(to)}? Votes already cast keep the old role; later votes take the new one.`))
      void act(() => api("/admin/api/voters/role", { body: { label: v.label, role: to } }), `${v.label} is now ${roleName(to)}.`);
    else s.value = v.role;
  });
  return s;
}

let voters: Record<string, any>[] = [];
let tracker = { unlockAt: 20 };

async function loadVoters(): Promise<void> {
  const r = await api<{ voters: Record<string, any>[]; unlockAt: number }>("/admin/api/codes");
  voters = r.voters;
  tracker = { unlockAt: r.unlockAt };
  renderVoters();
}

const dayOf = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "");

/** Newest codes first (server order). Search matches label, role, status or issue date, case-insensitive. */
function renderVoters(): void {
  const q = $<HTMLInputElement>("#voterSearch").value.trim().toLowerCase();
  const status = (v: Record<string, any>) => (v.revoked_at ? "revoked" : "active") + (v.is_owner ? " owner" : "");
  const shown = q
    ? voters.filter((v) => [v.label, v.role, roleName(v.role), choiceLabel(v.slice_json), v.email ?? "", v.name ?? "", status(v), fmtDate(v.created_at)].join(" ").toLowerCase().includes(q))
    : voters;
  $("#voterCount").textContent = q ? `${shown.length} of ${voters.length}` : `${voters.length} voters`;
  // Who still needs a nudge: codes not used yet, and voters short of the leaderboard (and data gate) threshold.
  const live = voters.filter((v) => !v.revoked_at);
  const used = live.filter((v) => v.signed_in_at || v.n_votes > 0).length;
  const reached = live.filter((v) => v.first_votes >= tracker.unlockAt).length;
  $("#trackerLine").textContent =
    `${used} of ${live.length} live codes used; ${reached} at ${tracker.unlockAt} or more votes. "To ${tracker.unlockAt}" counts first showings, over every round.`;
  const toGo = (v: Record<string, any>) => (v.revoked_at ? "" : Math.max(0, tracker.unlockAt - v.first_votes));
  table(
    $<HTMLTableElement>("#voters"),
    ["Label", "Role", "Units", "Email", "Name", "Issued", "Owner", "Signed in", "Votes", `To ${tracker.unlockAt}`, "Last vote", "Board seen", "Revoked", "Invite", "Revoke"],
    shown.map((v) => [
      v.label,
      roleCell(v),
      choiceLabel(v.slice_json),
      v.email ?? "",
      v.name ?? "",
      fmtDate(v.created_at),
      v.is_owner ? "yes" : "",
      v.signed_in_at ? dayOf(v.signed_in_at) : v.n_votes > 0 ? "yes" : "not yet",
      v.n_votes,
      toGo(v),
      dayOf(v.last_vote_at),
      v.board_seen_at ? fmtDate(v.board_seen_at) : "",
      v.revoked_at ? fmtDate(v.revoked_at) : "",
      v.revoked_at ? null : revealCell(v.label),
      v.revoked_at
        ? null
        : button(
            "Revoke",
            () => {
              if (confirm(`Revoke ${v.label}? Their code stops working and their votes leave the ratings. The votes stay in the log.`))
                void act(() => api("/admin/api/codes/revoke", { body: { label: v.label } }), `${v.label} revoked; caches rebuilt.`);
            },
            "danger",
          ),
    ]),
    [8, 9],
  );
}

$("#voterSearch").addEventListener("input", renderVoters);

// ---------- study health (report only) ----------

interface Health {
  round: { id: string; name: string; state: string; itemSetId: string; staged: boolean };
  forecast: {
    itemsShort: { id: string; summary: string | null; games: number }[];
    adultVotesNeeded: number;
    adultVotesPerDay: number;
    daysAtThisPace: number | null;
    ratersShort: number;
    adultsUnderThreshold: number;
    adultVotesToThreshold: number;
  };
  corrections: { rows: number; winnerChanged: number };
  signups: { since: string; perLinkDay: { link_made: string; link_closed: string | null; day: string; n: number; revoked: number }[] };
  scale: { adultComparisons: number; crossUnit: number; crossLevel: number; perUnit: { unit: number; games: number }[]; sliceVotes: number; sliceVoters: number; bridgeVotes: number; endedBatches: number; endedPairs: number };
  gate: {
    MIN_ADULT_RATERS: number;
    MIN_VOTES_PER_COUNTED_RATER: number;
    MIN_ADULT_GAMES_PER_ITEM: number;
    countedAdultRaters: number;
    minAdultGamesPerItem: number;
    itemsBelow: number;
    items: number;
    adultVotes: number;
    passed: boolean;
  };
  flagRules: { minVotes: number; tooFastMedianMs: number; sideShare: number };
  perDay: { day: string; votes: number; voters: number; adult_votes: number }[];
  reasons: {
    votesWithReason: number;
    votes: number;
    counts: { reason: string; n: number }[];
    notes: { created_at: string; label: string; role: string; note: string }[];
  };
  raters: {
    label: string;
    role: string;
    votes: number;
    medianMs: number | null;
    leftShare: number;
    closeCallShare: number;
    skips: number;
    flags: string[];
  }[];
}

const REASON_LABEL = new Map<string, string>([...REASONS.map((r) => [r.code, r.label] as [string, string]), ["other", "Other"]]);
const FLAG_TEXT: Record<string, string> = { too_fast: "Fast", one_side: "One side" };
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Width set through the DOM, not a style attribute: the CSP (style-src 'self') blocks inline styles. */
function dayBar(share: number): HTMLElement {
  const b = el("span", { class: "daybar" });
  b.style.width = `${share * 100}%`;
  return b;
}

function meter(id: string, value: number, max: number): void {
  const bar = $<HTMLProgressElement>(id);
  bar.max = max;
  bar.value = Math.min(value, max);
}

async function loadHealth(): Promise<void> {
  const round = $<HTMLSelectElement>("#healthRound").value;
  if (!round) return show($("#health"), false);
  const h = await api<Health>(`/admin/api/rounds/${round}/health`);
  const g = h.gate;
  // The gate is the pre-registered one only for a round on the launch set. For any other round its numbers are a
  // guide to coverage of the questions in play.
  const registered = h.round.itemSetId === "state-launch-v1";
  $("#gateLine").textContent = registered
    ? g.passed
      ? "The data gate is met: the analysis may run (PREREG §9)."
      : `The data gate is not met yet (PREREG §9). ${g.adultVotes} adult first-presentation votes so far.`
    : `Coverage of the ${g.items} questions in play, against the pre-registered thresholds as a guide (this round has no gate). ${g.adultVotes} adult first-presentation votes so far.`;
  $("#gateRaters").textContent = `Adult raters with ${g.MIN_VOTES_PER_COUNTED_RATER}+ votes: ${g.countedAdultRaters} of ${g.MIN_ADULT_RATERS}`;
  meter("#gateRatersBar", g.countedAdultRaters, g.MIN_ADULT_RATERS);
  $("#gateItems").textContent =
    `Fewest adult comparisons on any item: ${g.minAdultGamesPerItem} of ${g.MIN_ADULT_GAMES_PER_ITEM}` +
    (g.itemsBelow ? ` (${g.itemsBelow} of ${g.items} items short)` : "");
  meter("#gateItemsBar", g.minAdultGamesPerItem, g.MIN_ADULT_GAMES_PER_ITEM);

  const fc = h.forecast;
  const parts: string[] = [];
  if (fc.adultVotesNeeded) {
    const when =
      fc.daysAtThisPace === null
        ? "no adult votes yet to set a pace"
        : `about ${fc.daysAtThisPace} ${fc.daysAtThisPace === 1 ? "day" : "days"} at ${fc.adultVotesPerDay} adult votes a day`;
    parts.push(`Items: at least ${fc.adultVotesNeeded} more adult votes needed, if they fall on the short items (${when}).`);
  }
  if (fc.ratersShort)
    parts.push(
      `Raters: ${fc.ratersShort} more needed at ${g.MIN_VOTES_PER_COUNTED_RATER} votes; ${fc.adultsUnderThreshold} adults have started and are ` +
        `${fc.adultVotesToThreshold} votes short between them.`,
    );
  $("#forecastLine").textContent = parts.join(" ");
  table($<HTMLTableElement>("#shortItems"), ["Question", "Topic", "Adult comparisons"], fc.itemsShort.map((x) => [el("span", { class: "mono" }, x.id), x.summary ?? "", x.games]), [2]);
  show($("#shortWrap"), fc.itemsShort.length > 0);

  const peak = Math.max(1, ...h.perDay.map((d) => d.votes));
  table(
    $<HTMLTableElement>("#perDay"),
    ["Day (UTC)", "Votes", "Adult", "Voters", "Share of the busiest day"],
    h.perDay.map((d) => [d.day, d.votes, d.adult_votes, d.voters, dayBar(d.votes / peak)]),
    [1, 2, 3],
  );

  const r = h.reasons;
  $("#correctionsLine").textContent = h.corrections.rows
    ? `Answers changed by going back: ${h.corrections.rows}, of which ${h.corrections.winnerChanged} now have a different winner.`
    : "No answers changed by going back.";
  // How well the units are tied to one another on the one scale (owner decision, 26 Nov 2026): judges who chose some
  // units add comparisons within them, and only mixed pairs place one unit against another.
  const sc = h.scale;
  const share = (n: number) => (sc.adultComparisons ? `${Math.round((100 * n) / sc.adultComparisons)}%` : "none");
  $("#scaleLine").textContent =
    `Adult comparisons: ${sc.adultComparisons}. Between different units: ${sc.crossUnit} (${share(sc.crossUnit)}). Between State and Nationals: ${sc.crossLevel} (${share(sc.crossLevel)}). ` +
    `Votes from voters who chose some units: ${sc.sliceVotes}, from ${sc.sliceVoters} ${sc.sliceVoters === 1 ? "voter" : "voters"}; ` +
    `${sc.bridgeVotes} of them on bridge pairs (one question from the chosen units, one from outside). ` +
    `Batches ended early by a change of set: ${sc.endedBatches}, leaving ${sc.endedPairs} ${sc.endedPairs === 1 ? "pair" : "pairs"} unanswered.`;
  table($<HTMLTableElement>("#perUnit"), ["Unit", "Adult comparisons involving it"], sc.perUnit.map((u) => [`Unit ${u.unit}`, u.games]), [1]);
  // New sign-ups by link and day, every link, last 14 days (owner decision, 9 Dec 2026). One network may make
  // MAX_SIGNUPS_PER_DAY new-address requests a day; a burst here on one link means it has spread: close it.
  const su = h.signups.perLinkDay;
  const total = su.reduce((s, x) => s + x.n, 0);
  $("#signupsLine").textContent = total
    ? `${total} new ${total === 1 ? "voter" : "voters"} signed up by email since ${h.signups.since} (UTC), over all links. A burst on one link means it has spread further than meant: close it under Email sign-up.`
    : `No email sign-ups since ${h.signups.since} (UTC).`;
  show($("#signups"), su.length > 0);
  table(
    $<HTMLTableElement>("#signups"),
    ["Day (UTC)", "Link made", "Link", "New voters", "Since revoked"],
    su.map((x) => [x.day, fmtDate(x.link_made), x.link_closed ? "closed" : "open", x.n, x.revoked]),
    [3, 4],
  );
  $("#reasonsLine").textContent = r.votes
    ? `${r.votesWithReason} of ${r.votes} first-presentation votes (${pct(r.votesWithReason / r.votes)}) carry at least one reason.`
    : "No votes yet.";
  const given = r.counts.reduce((s, x) => s + x.n, 0);
  table(
    $<HTMLTableElement>("#reasonCounts"),
    ["Reason", "Times given", "Share"],
    r.counts.map((x) => [REASON_LABEL.get(x.reason) ?? x.reason, x.n, pct(x.n / given)]),
    [1, 2],
  );

  table(
    $<HTMLTableElement>("#otherNotes"),
    ["Time", "Voter", "Role", "Other reason"],
    r.notes.map((x) => [fmtDate(x.created_at), x.label, roleName(x.role), x.note]),
  );
  show($("#otherNotesWrap"), r.notes.length > 0);

  const f = h.flagRules;
  $("#flagRules").textContent =
    `Live codes, first presentations. Flags (report only): median time under ${f.tooFastMedianMs / 1000} s, or one side ` +
    `${pct(f.sideShare)} or more, over ${f.minVotes} or more votes. Flagged raters stay in the primary analysis.`;
  table(
    $<HTMLTableElement>("#raters"),
    ["Voter", "Role", "Votes", "Median s", "Left", "Close calls", "Skips", "Flags"],
    h.raters.map((x) => [
      x.label,
      roleName(x.role),
      x.votes,
      x.medianMs === null ? "" : (x.medianMs / 1000).toFixed(0),
      pct(x.leftShare),
      pct(x.closeCallShare),
      x.skips,
      x.flags.map((k) => FLAG_TEXT[k] ?? k).join(", "),
    ]),
    [2, 3, 4, 5, 6],
  );
  show($("#health"));
}

$("#healthForm").addEventListener("submit", (e) => {
  e.preventDefault();
  void loadHealth().catch((err) => say(msg, err instanceof ApiError ? err.message : String(err), "error"));
});

// ---------- board and raw votes ----------

async function loadBoard(): Promise<void> {
  const round = $<HTMLSelectElement>("#boardRound").value;
  const pool = $<HTMLSelectElement>("#boardPool").value;
  if (!round) return;
  const b = await api<{ votes: number; left: number; intervalsAsOf: string | null; rows: Record<string, any>[] }>(
    `/admin/api/rounds/${round}/board?pool=${pool}`,
  );
  $("#boardInfo").textContent =
    `${b.votes} first-presentation votes. Left-side effect ${b.left.toFixed(3)} log-odds. ` +
    (b.intervalsAsOf ? `Intervals as of ${fmtDate(b.intervalsAsOf)}.` : "No intervals yet: use Refresh intervals.");
  table(
    $<HTMLTableElement>("#board"),
    ["Rank", "Question", "Topic", "Rating", "Low", "High", "Games", "Wins"],
    b.rows.map((r) => [r.rank ?? "", el("span", { class: "mono" }, r.id), r.summary ?? "", r.rating.toFixed(0), r.lo?.toFixed(0) ?? "", r.hi?.toFixed(0) ?? "", r.games, r.wins]),
    [0, 3, 4, 5, 6, 7],
  );
}

async function loadVotes(): Promise<void> {
  const q = new URLSearchParams();
  const round = $<HTMLSelectElement>("#vRound").value;
  const role = $<HTMLSelectElement>("#vRole").value;
  const label = $<HTMLInputElement>("#vLabel").value.trim();
  const repeat = $<HTMLSelectElement>("#vRepeat").value;
  if (round) q.set("round", round);
  if (role) q.set("role", role);
  if (label) q.set("label", label);
  if (repeat) q.set("repeat", repeat);
  q.set("page", String(votesPage));
  const r = await api<{ page: number; size: number; total: number; votes: Record<string, any>[] }>(`/admin/api/votes?${q}`);
  const from = r.total ? r.page * r.size + 1 : 0;
  $("#votesInfo").textContent = `${r.total} votes; showing ${from} to ${Math.min(r.total, (r.page + 1) * r.size)}, newest first.`;
  $<HTMLButtonElement>("#prev").disabled = r.page === 0;
  $<HTMLButtonElement>("#next").disabled = (r.page + 1) * r.size >= r.total;
  table(
    $<HTMLTableElement>("#votes"),
    ["#", "Time", "Voter", "Role", "Left", "Right", "Winner", "Close", "Repeat", "After board", "Changed", "Client s", "Server s"],
    r.votes.map((v) => [
      v.id,
      fmtDate(v.created_at),
      v.label,
      roleName(v.role),
      el("span", { class: "mono" }, v.left_q),
      el("span", { class: "mono" }, v.right_q),
      v.winner_q === v.left_q ? "Left" : "Right",
      v.close_call ? "yes" : "",
      v.is_repeat ? "yes" : "",
      v.after_board ? "yes" : "",
      v.corrected ? "yes" : "",
      v.client_ms === null ? "" : (v.client_ms / 1000).toFixed(0),
      v.server_ms === null ? "" : (v.server_ms / 1000).toFixed(0),
    ]),
    [0, 11, 12],
  );
}

// ---------- page ----------

async function refresh(): Promise<void> {
  status = await api<Status>("/admin/api/status");
  void loadBuiltin().catch((err) => say(msg, `The full question set could not be listed: ${err instanceof ApiError ? err.message : String(err)}`, "error"));
  $("#actor").textContent = `Signed in as ${status.actor}`;
  const banner = $("#exportBanner");
  banner.textContent = status.lastExportAt
    ? `The last export was ${fmtDate(status.lastExportAt)}. D1 Time Travel keeps only 7 days on the Free plan: export the round now.`
    : "No export yet. D1 Time Travel keeps only 7 days on the Free plan: export the round regularly.";
  show(banner, status.exportOverdue);

  table(
    $<HTMLTableElement>("#rounds"),
    ["Round", "Item set", "State", "Questions", "Votes", "Voters", "Opened", "Actions"],
    status.rounds.map((r) => [r.name, r.item_set_id, r.state, questionsCell(r), r.n_votes, r.n_voters, fmtDate(r.opened_at), roundActions(r)]),
    [4, 5],
  );
  options($<HTMLSelectElement>("#roundSet"), status.itemSets.map((s) => [s.id, `${s.id} (${s.n_items} items)`]));
  const roundOpts: [string, string][] = status.rounds.filter((r) => r.state !== "draft").map((r) => [r.id, `${r.name} (${r.state})`]);
  options($<HTMLSelectElement>("#boardRound"), roundOpts);
  options($<HTMLSelectElement>("#healthRound"), roundOpts);
  options($<HTMLSelectElement>("#vRound"), [["", "All rounds"], ...roundOpts]);
  options($<HTMLSelectElement>("#boardPool"), status.pools.map((p) => [p, p]));
  options($<HTMLSelectElement>("#codeRole"), status.roles.map((r) => [r.id, r.name]));
  options($<HTMLSelectElement>("#vRole"), [["", "All roles"], ...status.roles.map((r) => [r.id, r.name] as [string, string])]);
  table(
    $<HTMLTableElement>("#itemSets"),
    ["Item set", "Items", "File SHA-256", "Loaded", "Frozen"],
    status.itemSets.map((s) => [
      s.id,
      s.n_items,
      el(
        "span",
        {},
        el("span", { class: "mono" }, s.file_sha256),
        el("br"),
        el("span", { class: "muted" }, s.file_sha256 === PREREG_ITEM_SHA ? "Matches the pre-registered launch file." : "Not the pre-registered launch file."),
      ),
      fmtDate(s.created_at),
      s.frozen_at ? fmtDate(s.frozen_at) : "",
    ]),
    [1],
  );
  await loadVoters();
  await loadJoinLinks();
  await loadVotes();
  await loadHealth();
}

$("#newRound").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>("#roundName").value.trim();
  const itemSetId = $<HTMLSelectElement>("#roundSet").value;
  if (!name || !itemSetId) return say(msg, "Give the round a name and pick an item set.", "error");
  void act(() => api("/admin/api/rounds", { body: { name, itemSetId } }), "Round created as a draft.");
});

$("#newCodes").addEventListener("submit", (e) => {
  e.preventDefault();
  const role = $<HTMLSelectElement>("#codeRole").value;
  const count = Number($<HTMLInputElement>("#codeCount").value);
  const owner = $<HTMLInputElement>("#codeOwner").checked;
  void act(async () => {
    const r = await api<{ codes: typeof lastCodes }>("/admin/api/codes", { body: { role, count, owner } });
    lastCodes = r.codes;
    renderCodes();
  }, "Codes created. They are shown once.");
});

$("#codesCsv").addEventListener("click", () => {
  const lines = ["label,role,code,link", ...lastCodes.map((c) => `${c.label},${c.role},${c.code},${inviteLink(c.code)}`)];
  download(`wtpqr-codes-${new Date().toISOString().slice(0, 10)}.csv`, lines.join("\r\n") + "\r\n", "text/csv");
});

$("#boardForm").addEventListener("submit", (e) => {
  e.preventDefault();
  void loadBoard().catch((err) => say(msg, String(err), "error"));
});

$("#votesForm").addEventListener("submit", (e) => {
  e.preventDefault();
  votesPage = 0;
  void loadVotes();
});
$("#prev").addEventListener("click", () => ((votesPage = Math.max(0, votesPage - 1)), void loadVotes()));
$("#next").addEventListener("click", () => ((votesPage += 1), void loadVotes()));

$("#itemsForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const file = $<HTMLInputElement>("#itemsFile").files?.[0];
  const out = $("#itemsMsg");
  if (!file) return say(out, "Choose an item file first.", "error");
  void (async () => {
    try {
      const r = await api<{ itemSet: string; fileSha256: string; n?: number; already?: boolean }>("/admin/api/items", {
        raw: await file.arrayBuffer(),
      });
      const match = r.fileSha256 === PREREG_ITEM_SHA ? "It matches the pre-registered hash." : "It does not match the pre-registered launch file.";
      say(out, `${r.already ? "Already loaded" : "Loaded"} ${r.itemSet}. File SHA-256 ${r.fileSha256}. ${match}`, "ok");
      await refresh();
    } catch (err) {
      const ids = err instanceof ApiError && Array.isArray(err.body.ids) ? ` Items: ${(err.body.ids as string[]).join(", ")}` : "";
      say(out, (err instanceof ApiError ? err.message : String(err)) + ids, "error");
    }
  })();
});

$("#loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  void (async () => {
    try {
      await api("/admin/api/login", { body: { secret: $<HTMLInputElement>("#secret").value } });
      $<HTMLInputElement>("#secret").value = "";
      await init();
    } catch {
      say(msg, "That did not work.", "error");
    }
  })();
});

async function init(): Promise<void> {
  try {
    await refresh();
    show($("#login"), false);
    show($("#app"));
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      show($("#app"), false);
      show($("#login"));
      return;
    }
    say(msg, String(err), "error");
  }
}

void init();
