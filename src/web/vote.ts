import { MAX_REASONS, OTHER_LABEL, OTHER_MAX_WORDS, REASONS, wordCount, type ReasonCode } from "../worker/reasons";
import { parseSlice, type Slice } from "../worker/slice";
import { $, api, ApiError, CRITERION, el, footnotes, marked, say, setName, shortcutsOn, show, slicePicker, type Marks, type ShownNote } from "./common";

interface Side {
  stem: string;
  bullets: string[];
  marks?: Marks;
  notes?: ShownNote[];
}
interface Given {
  pick: "L" | "R";
  closeCall: boolean;
  reasons: ReasonCode[];
  other: string | null;
}
type Answer = Given | { skipped: true } | null;
interface Pair {
  pairId: string;
  left: Side;
  right: Side;
  answer: Answer;
}
interface Batch {
  done: boolean;
  size: number;
  start: number;
  pairs: Pair[];
}
const isGiven = (a: Answer): a is Given => a !== null && "pick" in a;
interface Me {
  role: string;
  votes: number;
  unlockAt: number;
  unlocked: boolean;
  open: boolean;
  /** The units and level this judge chose; null for all questions. */
  slice: unknown;
}
interface AfterAnswer {
  votes: number;
  unlockAt: number;
  unlocked: boolean;
  remaining: number;
}

const msg = $("#msg");
const judge = $("#judge");
const between = $("#between");
const pickL = $<HTMLButtonElement>("#pickL");
const pickR = $<HTMLButtonElement>("#pickR");
const skipBtn = $<HTMLButtonElement>("#skip");
const nextBtn = $<HTMLButtonElement>("#next");
const closeBox = $<HTMLInputElement>("#close");
const after = $("#after");

/** The side the voter has chosen for this pair; the vote is sent only with Next. */
let pick: "L" | "R" | null = null;

// The whole current batch, answered pairs included, and the pair on screen. A voter can go back to any pair of this
// batch and change the answer, until the next batch starts (owner decision, 25 Nov 2026).
let pairs: Pair[] = [];
let idx = 0;
let shownAt = 0;
let busy = false;
let me: Me;
const chosen = new Set<ReasonCode>();

$("#criterion").textContent = CRITERION;

// Reason pills: optional, at most MAX_REASONS counting "Other", cleared with each new pair. Keys 1-9 toggle the listed
// reasons in order and 0 toggles "Other", which opens a short text box (at most OTHER_MAX_WORDS words).
const pills = REASONS.map((r, i) => {
  const b = el("button", { type: "button", class: "pill", "aria-pressed": "false", "aria-keyshortcuts": String(i + 1) }, r.label);
  b.addEventListener("click", () => toggleReason(r.code));
  return b;
});
const otherPill = el("button", { type: "button", class: "pill", "aria-pressed": "false", "aria-keyshortcuts": "0", "aria-controls": "otherRow" }, OTHER_LABEL);
otherPill.addEventListener("click", () => toggleOther());
$("#pills").replaceChildren(...pills, otherPill);
const otherRow = $("#otherRow");
const otherText = $<HTMLInputElement>("#otherText");
const otherCount = $("#otherCount");
let otherOn = false;

function picked(): number {
  return chosen.size + (otherOn ? 1 : 0);
}

function renderPills(): void {
  const full = picked() >= MAX_REASONS;
  REASONS.forEach((r, i) => {
    const on = chosen.has(r.code);
    pills[i].setAttribute("aria-pressed", String(on));
    pills[i].disabled = full && !on;
  });
  otherPill.setAttribute("aria-pressed", String(otherOn));
  otherPill.disabled = full && !otherOn;
  show(otherRow, otherOn);
  $("#reasonsHint").textContent = full ? "Two chosen" : "If you like, up to two";
  renderCount();
}

function renderCount(): void {
  const n = wordCount(otherText.value);
  otherCount.textContent = `${n} of ${OTHER_MAX_WORDS} words`;
  otherCount.classList.toggle("over", n > OTHER_MAX_WORDS);
}

function toggleReason(code: ReasonCode): void {
  if (chosen.has(code)) chosen.delete(code);
  else if (picked() < MAX_REASONS) chosen.add(code);
  renderPills();
}

function toggleOther(): void {
  if (otherOn) otherOn = false;
  else if (picked() < MAX_REASONS) otherOn = true;
  renderPills();
  if (otherOn) otherText.focus();
}

otherText.addEventListener("input", renderCount);

function renderMe(): void {
  $("#who").textContent = me.role;
  show($("#boardLink"), me.unlocked);
  show($("#seeBoard"), me.unlocked);
}

function fill(prefix: "left" | "right", side: Side): void {
  $(`#${prefix}Stem`).replaceChildren(...marked(side.stem, 0, side.marks));
  const ul = $(`#${prefix}Bullets`);
  ul.replaceChildren(...side.bullets.map((b, k) => el("li", {}, ...marked(b, k + 1, side.marks))));
  // The published footnotes, under the bullets.
  const notes = footnotes(side.notes);
  $(`#${prefix}Notes`).replaceChildren(...(notes ? [notes] : []));
}

function frontier(): number {
  const i = pairs.findIndex((p) => p.answer === null);
  return i < 0 ? pairs.length : i;
}

/** Show pair i, with the answer already given to it, if any, filled in so it can be changed. */
function showPair(i: number): void {
  idx = i;
  const p = pairs[i];
  fill("left", p.left);
  fill("right", p.right);
  const a = p.answer;
  pick = isGiven(a) ? a.pick : null;
  closeBox.checked = isGiven(a) && a.closeCall;
  chosen.clear();
  if (isGiven(a)) a.reasons.forEach((r) => chosen.add(r));
  otherOn = isGiven(a) && a.other !== null;
  otherText.value = isGiven(a) ? (a.other ?? "") : "";
  renderPick();
  renderPills();
  const state = a === null ? "" : isGiven(a) ? ", answered" : ", skipped";
  $("#position").textContent = `Pair ${i + 1} of ${pairs.length}${state}`;
  const bar = $<HTMLProgressElement>("#bar");
  bar.max = pairs.length;
  bar.value = pairs.filter((x) => x.answer !== null).length;
  show($("#back"), i > 0);
  show($("#fwd"), a !== null);
  // A vote cannot become a skip; an unanswered or skipped pair can still be skipped past.
  show(skipBtn, !isGiven(a));
  // On a pair already answered, Forward leaves the answer as it was; only Next sends a change.
  show($("#saveHint"), isGiven(a));
  show(judge);
  show(between, false);
  shownAt = performance.now();
  window.scrollTo({ top: 0 });
  // The control that was just used (Next, Skip) may now be hidden, which drops keyboard focus to the top of the
  // document. Put it on the pair counter instead: neutral between A and B, and a screen reader reads the new place.
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || active.closest("[hidden]")) $("#position").focus({ preventScroll: true });
}

let loading = false;
/** Load the next batch. `pending` is a request for it already on its way (the first load asks for it early). */
async function loadBatch(pending?: Promise<Batch>): Promise<void> {
  if (loading) return; // a double tap must not ask for two batches
  loading = true;
  try {
    await fetchBatch(pending);
  } finally {
    loading = false;
  }
}

const loadingLine = $("#loading");
async function fetchBatch(pending?: Promise<Batch>): Promise<void> {
  // Nothing is on screen yet on a first load; say so (politely) instead of showing an empty page.
  say(msg, "");
  loadingLine.textContent = judge.hidden && between.hidden ? "Loading the next pairs" : "";
  let b: Batch;
  try {
    b = await (pending ?? api<Batch>("/api/batch"));
  } catch (err) {
    loadingLine.textContent = "";
    if (err instanceof ApiError && err.status === 401) return location.replace("/");
    if (err instanceof ApiError && err.status === 409) {
      show(judge, false);
      return say(msg, "Voting is closed right now. Thank you for your votes.", "warn");
    }
    return say(msg, "Could not load the next pairs. Check your connection and reload.", "error");
  }
  loadingLine.textContent = "";
  if (b.done || !b.pairs.length) {
    show(judge, false);
    return say(
      msg,
      me.slice
        ? "There are no pairs for you right now in the units you chose. Choose more units, or all questions, on the home page."
        : "You have judged every pair. Thank you.",
      "ok",
    );
  }
  pairs = b.pairs;
  if (b.start >= pairs.length) batchDone();
  else showPair(b.start);
}

function batchDone(): void {
  show(judge, false);
  const votes = `${me.votes} ${me.votes === 1 ? "vote" : "votes"} so far.`;
  $("#betweenText").textContent = me.unlocked
    ? `${votes} Keep going, or stop and look at the leaderboard.`
    : `${votes} The leaderboard opens at ${me.unlockAt} votes: ${Math.max(0, me.unlockAt - me.votes)} to go.`;
  show($("#seeBoard"), me.unlocked);
  show(between);
  $("#betweenH").focus();
}

/** Choose a side, or change the choice. Nothing is sent yet: the reasons and Next appear below. */
function choose(kind: "L" | "R"): void {
  if (busy || !pairs.length) return;
  const first = pick === null;
  pick = kind;
  renderPick();
  if (first) renderPills();
}

function renderPick(): void {
  $("#pair").classList.toggle("chosen", pick !== null);
  $("#picks").classList.toggle("chosen", pick !== null);
  $("#leftCard").classList.toggle("selected", pick === "L");
  $("#rightCard").classList.toggle("selected", pick === "R");
  pickL.setAttribute("aria-pressed", String(pick === "L"));
  pickR.setAttribute("aria-pressed", String(pick === "R"));
  $("#whyText").textContent = pick === "R" ? "Why is B better?" : "Why is A better?";
  show(after, pick !== null);
}

/** After an answer: on to the first pair not yet answered, or the end of the batch. */
function advance(): void {
  const f = frontier();
  if (f < pairs.length) showPair(f);
  else batchDone();
}

async function answer(kind: "vote" | "skip"): Promise<void> {
  if (busy || !pairs.length) return;
  const p = pairs[idx];
  if (kind === "skip" && p.answer !== null) return advance(); // already answered: skipping just moves on
  if (kind === "vote" && !pick) return;
  if (kind === "vote" && otherOn && wordCount(otherText.value) > OTHER_MAX_WORDS) {
    say(msg, `Keep the Other reason to ${OTHER_MAX_WORDS} words.`, "error");
    otherText.focus();
    return;
  }
  say(msg, "");
  busy = true;
  [pickL, pickR, skipBtn, nextBtn].forEach((b) => (b.disabled = true));
  judge.classList.add("busy");
  const clientMs = Math.round(performance.now() - shownAt);
  const given: Given | null =
    kind === "vote" && pick ? { pick, closeCall: closeBox.checked, reasons: [...chosen], other: otherOn ? otherText.value : null } : null;
  try {
    let r: AfterAnswer;
    if (!given) r = await api<AfterAnswer>("/api/skip", { body: { pairId: p.pairId, clientMs } });
    else {
      // A first answer is a vote; changing an earlier answer (or voting on a skipped pair) is a correction.
      const path = p.answer === null ? "/api/vote" : "/api/correct";
      r = await api<AfterAnswer>(path, {
        body: {
          pairId: p.pairId,
          pick: given.pick,
          closeCall: given.closeCall,
          reasons: given.reasons,
          ...(given.other !== null ? { other: given.other } : {}),
          clientMs,
        },
      });
    }
    // Another device answered this pair first: its answer stands. Show what the server holds, not what was tapped here.
    if ((r as AfterAnswer & { duplicate?: boolean }).duplicate && given) {
      me.votes = r.votes;
      me.unlocked = r.unlocked;
      renderMe();
      await fetchBatch();
      return say(msg, "That pair was already answered on another device, and that answer stands.", "warn");
    }
    p.answer = given ?? { skipped: true };
    me.votes = r.votes;
    me.unlocked = r.unlocked;
    renderMe();
    advance();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return location.replace("/");
    if (err instanceof ApiError && err.body.error === "board_seen") {
      // The answer stays as it was (see /api/correct); put the saved answer back on screen.
      showPair(idx);
      say(msg, err.message, "warn");
    } else if (err instanceof ApiError && err.body.error === "batch_ended") {
      // The set was changed in another tab, which ended this batch; fetch the batch for the new set.
      say(msg, "Your set was changed, so this batch ended. Your earlier answers stay.", "warn");
      void loadBatch();
    } else if (err instanceof ApiError && err.body.error === "batch_closed") {
      say(msg, "That batch is finished, so its answers can no longer change.", "warn");
      void loadBatch();
    } else if (err instanceof ApiError && err.status === 409) {
      show(judge, false);
      say(msg, "Voting just closed. Your earlier votes are saved.", "warn");
    } else say(msg, "That vote did not go through. Try again.", "error");
  } finally {
    busy = false;
    judge.classList.remove("busy");
    [pickL, pickR, skipBtn, nextBtn].forEach((b) => (b.disabled = false));
  }
}

pickL.addEventListener("click", () => choose("L"));
pickR.addEventListener("click", () => choose("R"));
nextBtn.addEventListener("click", () => void answer("vote"));
skipBtn.addEventListener("click", () => void answer("skip"));
$("#more").addEventListener("click", () => void loadBatch());
// Back and Forward move within this batch without sending anything; an answer changes only with Next.
$("#back").addEventListener("click", () => idx > 0 && showPair(idx - 1));
$("#fwd").addEventListener("click", () => (idx + 1 < pairs.length && pairs[idx].answer !== null ? showPair(idx + 1) : advance()));
$("#backFromDone").addEventListener("click", () => pairs.length && showPair(pairs.length - 1));

// Tapping anywhere on a question card chooses it, like its button; the vote still waits for Next. Ignored while text
// is selected (someone copying a line).
for (const [id, kind] of [["#leftCard", "L"], ["#rightCard", "R"]] as const) {
  $(id).addEventListener("click", (e) => {
    // A link in a footnote opens the source; it does not choose the question.
    if (e.target instanceof Element && e.target.closest("a")) return;
    if (window.getSelection()?.toString()) return;
    choose(kind);
  });
}

// ---------- the judge's set, and narrowing it mid-batch ----------

const narrowPanel = $("#narrowPanel");
const narrowBtn = $<HTMLButtonElement>("#narrowBtn");
const picker = slicePicker("narrow", () => ($("#narrowNote").textContent = "A new set starts a new batch now. Answers you have given stay."));
$("#narrowPicker").replaceChildren(picker.el);
const mySlice = (): Slice | null => (me?.slice ? parseSlice(me.slice) || null : null);

function renderSet(): void {
  $("#setText").textContent = `Your set: ${setName(mySlice())}.`;
  narrowBtn.textContent = mySlice() ? "Change" : "Narrow";
  show($("#setBar"));
}
function openNarrow(on: boolean, refocus = true): void {
  show(narrowPanel, on);
  narrowBtn.setAttribute("aria-expanded", String(on));
  if (on) {
    // Narrowing from all questions starts with every box ticked, ready to clear.
    picker.set(mySlice(), true);
    narrowPanel.querySelector<HTMLInputElement>("input:checked")?.focus();
  } else if (refocus) narrowBtn.focus();
}
narrowBtn.addEventListener("click", () => openNarrow(narrowPanel.hidden));
$("#narrowCancel").addEventListener("click", () => openNarrow(false));
const applyBtn = $<HTMLButtonElement>("#narrowApply");
applyBtn.addEventListener("click", () => void applyNarrow());

async function applyNarrow(): Promise<void> {
  // Wait for an answer on its way, so it lands in the batch it was given in.
  if (busy) return;
  const s = picker.read();
  if (s === false) return void ($("#narrowNote").textContent = "Tick at least one unit and one level.");
  let r: { slice: Slice | null; changed: boolean };
  busy = true;
  applyBtn.disabled = true;
  try {
    r = await api("/api/slice", { body: s ? { units: s.units, levels: s.levels, bridge: Boolean(s.bridge) } : { all: true } });
  } catch (err) {
    $("#narrowNote").textContent = err instanceof ApiError ? err.message : "That did not save. Try again.";
    return;
  } finally {
    busy = false;
    applyBtn.disabled = false;
  }
  me.slice = r.slice;
  renderSet();
  openNarrow(false, !r.changed);
  if (!r.changed) return say(msg, `Your set is still ${setName(r.slice)}.`);
  // The rest of this batch was set aside on the server; fetch the batch for the new set.
  pairs = [];
  show(judge, false);
  show(between, false);
  await loadBatch();
  if (pairs.length) say(msg, `New batch: ${setName(r.slice)}. The answers you gave stay.`, "ok");
  // Keyboard focus goes back to the pairs, as after any answer, so the arrow keys choose again.
  $("#position").focus({ preventScroll: true });
}

document.addEventListener("keydown", (e) => {
  if (judge.hidden || e.altKey || e.ctrlKey || e.metaKey) return;
  // Keys inside the set panel belong to its boxes and buttons.
  if (e.target instanceof Element && e.target.closest("#setBar")) return;
  const t = e.target as HTMLElement;
  const typing = t.tagName === "INPUT" && (t as HTMLInputElement).type === "text";
  // Enter sends the vote, from the Other box too. On a focused button, Enter already presses that button.
  // and on a focused link it follows the link.
  if (e.key === "Enter" && pick && t.tagName !== "BUTTON" && t.tagName !== "A") return (e.preventDefault(), void answer("vote"));
  if (typing) return;
  // Arrows and Enter always work; the letter and number keys can be switched off on the home page.
  if (!e.key.startsWith("Arrow") && !shortcutsOn()) return;
  if (e.key === "ArrowLeft") (e.preventDefault(), choose("L"));
  else if (e.key === "ArrowRight") (e.preventDefault(), choose("R"));
  else if (e.key === "s" || e.key === "S") (e.preventDefault(), void answer("skip"));
  else if (!pick) return;
  else if (e.key === "c" || e.key === "C") (e.preventDefault(), (closeBox.checked = !closeBox.checked));
  else if (e.key === "0") (e.preventDefault(), toggleOther());
  else if (/^[1-9]$/.test(e.key) && REASONS[Number(e.key) - 1]) (e.preventDefault(), toggleReason(REASONS[Number(e.key) - 1].code));
});

async function init(): Promise<void> {
  // Ask for the batch while the voter's details load, not after: the two answers do not depend on each other. With
  // voting closed the batch answers 409 and is not used; without a session both fail and the sign-in page follows.
  loadingLine.textContent = "Loading the next pairs";
  const batch = api<Batch>("/api/batch");
  batch.catch(() => undefined); // handled in fetchBatch, or not needed
  try {
    me = await api<Me>("/api/me");
  } catch {
    return location.replace("/");
  }
  renderMe();
  if (!me.open) {
    loadingLine.textContent = "";
    return say(msg, "Voting is closed right now.", "warn");
  }
  renderSet();
  await loadBatch(batch);
}

void init();
