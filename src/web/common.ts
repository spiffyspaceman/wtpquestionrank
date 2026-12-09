// Shared browser helpers. No third-party code.
import { BRIDGE_TAIL, LEVEL_NAMES, parseSlice, SLICE_LEVELS, SLICE_UNITS, sliceLabel, type Slice } from "../worker/slice";

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: Record<string, unknown>,
  ) {
    super(String(body.message ?? body.error ?? `HTTP ${status}`));
  }
}

export async function api<T = any>(path: string, init: { method?: string; body?: unknown; raw?: BodyInit } = {}): Promise<T> {
  const method = init.method ?? (init.body !== undefined || init.raw !== undefined ? "POST" : "GET");
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: init.body !== undefined ? { "content-type": "application/json" } : init.raw ? { "content-type": "application/octet-stream" } : {},
    body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
  });
  let body: any = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  if (!res.ok) throw new ApiError(res.status, body);
  return body as T;
}

export function $<T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error("missing element " + sel);
  return el;
}

/** Create an element with text content. Never sets innerHTML from data. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
}

export function show(node: HTMLElement, on = true): void {
  node.hidden = !on;
}

export function say(node: HTMLElement, text: string, kind: "" | "warn" | "error" | "ok" = ""): void {
  node.textContent = text;
  node.className = "notice" + (kind ? " " + kind : "");
  node.hidden = !text;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// Single-key shortcuts (S, C, 0-9) can be switched off on the home page; the choice stays in this browser only.
const KEYS_OFF = "wtpqr-keys-off";
export function shortcutsOn(): boolean {
  try {
    return localStorage.getItem(KEYS_OFF) !== "1";
  } catch {
    return true;
  }
}
export function setShortcuts(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEYS_OFF);
    else localStorage.setItem(KEYS_OFF, "1");
  } catch {
    /* storage unavailable: shortcuts stay on */
  }
}

// ---------- day and night ----------

/** True when the page is showing its night colours, by the reader's choice or the device's setting. */
function isNight(): boolean {
  const t = document.documentElement.getAttribute("data-theme");
  return t ? t === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Wire the masthead switch, if the page has one: "Night", off in day colours and on in night colours. */
export function initTheme(): void {
  const b = document.querySelector<HTMLButtonElement>("#themeToggle");
  if (!b) return;
  const label = () => b.setAttribute("aria-checked", String(isNight()));
  label();
  b.addEventListener("click", () => {
    const next = isNight() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("wtpqr-theme", next);
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
    label();
  });
  // With no stored choice the page follows the device, so the label follows it too.
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", label);
}
initTheme();

/** Wire the masthead's Sign out, if the page has one: this device only, and the sign-in page is where to land. */
export function initSignOut(): void {
  document.querySelector<HTMLButtonElement>("#signOut")?.addEventListener("click", () => {
    void api("/api/signout", { body: {} })
      .catch(() => undefined)
      .then(() => location.replace("/"));
  });
}
initSignOut();

/** Mark the fields a message is about (aria-invalid, described by the message); an empty list clears the marks. */
export function markInvalid(fields: HTMLElement[], describedBy: string): void {
  for (const f of document.querySelectorAll<HTMLElement>("[aria-invalid]")) {
    f.removeAttribute("aria-invalid");
    if (f.getAttribute("aria-describedby") === describedBy) f.removeAttribute("aria-describedby");
  }
  for (const f of fields) {
    f.setAttribute("aria-invalid", "true");
    f.setAttribute("aria-describedby", describedBy);
  }
}

// ---------- published footnotes (owner decision, 25 Nov 2026) ----------

/** A footnote as the server sends it: text pieces, each with a link target or null. */
export interface ShownNote {
  mark: string;
  parts: [string, string | null][];
}
export type Marks = [number, number, string][];

/** A question's text with its footnote markers set back in, as superscripts, where CCE printed them. */
export function marked(text: string, part: number, marks: Marks | undefined): (Node | string)[] {
  const here = (marks ?? []).filter((m) => m[0] === part && m[1] > 0 && m[1] <= text.length).sort((a, b) => a[1] - b[1]);
  const out: (Node | string)[] = [];
  let last = 0;
  for (const [, at, mark] of here) {
    out.push(text.slice(last, at), el("sup", { class: "fnmark" }, mark));
    last = at;
  }
  out.push(text.slice(last));
  return out;
}

/** The footnotes under a question, or null when it has none. Web addresses that were checked are links. */
export function footnotes(notes: ShownNote[] | undefined): HTMLElement | null {
  if (!notes?.length) return null;
  return el(
    "div",
    { class: "fnotes" },
    ...notes.map((n) =>
      el(
        "p",
        {},
        el("span", { class: "fnmark" }, n.mark),
        " ",
        ...n.parts.map(([text, href]) => (href ? el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text) : text)),
      ),
    ),
  );
}

export const CRITERION =
  "Which is the better hearing question: the one that more clearly lets a panel separate a strong, well-prepared team from a weak one, across a 4-minute opening and 6–10 minutes of follow-up?";

/** The hearing format, as the LLM judges were given it (llm-arm packet). */
export const FORMAT =
  "In a We the People simulated congressional hearing, a unit of high school students answers one published hearing question. They give a prepared opening statement of about 4 minutes. A panel of judges then asks follow-up questions for 6 to 10 minutes and scores the team. Each question has a main prompt (the stem) and two follow-up bullets.";

// ---------- choosing units and level (owner decision, 26 Nov 2026) ----------

/**
 * Two rows of checkboxes, Units 1 to 6 and State or Nationals, used by the home page (what a judge judges) and the
 * leaderboard (what it shows). `read()` gives the choice: null for everything ticked, false when a row is empty.
 */
export function sliceBoxes(prefix: string, onChange: () => void): { el: HTMLElement; read(): Slice | null | false; set(s: Slice | null): void } {
  const box = (name: string, value: string, text: string) => {
    const input = el("input", { type: "checkbox", id: `${prefix}-${name}-${value}`, value });
    input.addEventListener("change", onChange);
    return el("label", { class: "check", for: `${prefix}-${name}-${value}` }, input, " " + text);
  };
  const units = el("fieldset", { class: "boxes" }, el("legend", {}, "Units"), ...SLICE_UNITS.map((u) => box("unit", String(u), `Unit ${u}`)));
  const levels = el("fieldset", { class: "boxes" }, el("legend", {}, "Level"), ...SLICE_LEVELS.map((l) => box("level", l, LEVEL_NAMES[l])));
  const ticked = (f: HTMLElement) => [...f.querySelectorAll<HTMLInputElement>("input:checked")].map((i) => i.value);
  return {
    el: el("div", { class: "slice-boxes" }, units, levels),
    read() {
      return parseSlice({ units: ticked(units).map(Number), levels: ticked(levels) });
    },
    set(s) {
      for (const i of units.querySelectorAll<HTMLInputElement>("input")) i.checked = !s || s.units.includes(Number(i.value));
      for (const i of levels.querySelectorAll<HTMLInputElement>("input")) i.checked = !s || (s.levels as string[]).includes(i.value);
    },
  };
}

/**
 * "All questions" or "Only some units", with the unit and level boxes under the second: the judge's set, on the home
 * page and on the voting page (owner decision, 26 Nov 2026). `onChange` hears which part changed.
 */
export function slicePicker(prefix: string, onChange: (part: "mode" | "box") => void) {
  const radio = (value: "all" | "some", text: string) => {
    const input = el("input", { type: "radio", name: `${prefix}-mode`, id: `${prefix}-mode-${value}`, value });
    input.addEventListener("change", () => {
      boxWrap.hidden = value !== "some";
      onChange("mode");
    });
    return el("label", { class: "check", for: `${prefix}-mode-${value}` }, input, " " + text);
  };
  const modes = el("div", { class: "slice-mode", role: "radiogroup", "aria-label": "Which questions" }, radio("all", "All questions"), radio("some", "Only some units"));
  const boxes = sliceBoxes(prefix, () => onChange("box"));
  // The bridge pair (owner decision, 26 Nov 2026): ticked by default, and set apart so it is not missed.
  const bridge = el("input", { type: "checkbox", id: `${prefix}-bridge` }) as HTMLInputElement;
  bridge.checked = true;
  bridge.addEventListener("change", () => onChange("box"));
  const bridgeBox = el(
    "div",
    { class: "bridge-box" },
    el("label", { class: "check", for: `${prefix}-bridge` }, bridge, " Include one pair from outside my units"),
    el("p", { class: "small", id: `${prefix}-bridge-why` }, "Each batch then sets one question from your units beside one from the others. Those pairs are what let units be ranked against one another, so keeping this on helps the whole ranking."),
  );
  bridge.setAttribute("aria-describedby", `${prefix}-bridge-why`);
  const boxWrap = el("div", { class: "slice-boxwrap" }, boxes.el, bridgeBox);
  const mode = () => (modes.querySelector<HTMLInputElement>("input:checked")?.value === "some" ? "some" : "all");
  return {
    el: el("div", { class: "slice-picker" }, modes, boxWrap),
    mode,
    /** null for all questions, false when "some" has an empty row. */
    read(): Slice | null | false {
      if (mode() !== "some") return null;
      const s = boxes.read();
      return s && bridge.checked ? { ...s, bridge: true } : s;
    },
    /** Show a saved set: "some" with its boxes, or "all". `some` forces the boxes open with everything ticked. */
    set(s: Slice | null, some = false) {
      const on = Boolean(s) || some;
      for (const r of modes.querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === (on ? "some" : "all");
      boxes.set(s);
      // A saved set keeps its own choice; a set being opened from all questions starts with the box ticked.
      bridge.checked = s ? Boolean(s.bridge) : true;
      boxWrap.hidden = !on;
    },
  };
}

/** The name of a set as the pages show it: "all questions" or "Units 4 and 5, Nationals only". */
export const setName = (s: Slice | null): string => (s ? sliceLabel(s) + (s.bridge ? BRIDGE_TAIL : "") : "all questions");
