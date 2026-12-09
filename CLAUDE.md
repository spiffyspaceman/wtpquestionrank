# WTP Question Rank: notes for Claude

Invite-only site at `https://wtpquestionrank.spiffyspaceman.com` where invited voters pick the better of two published
We the People hearing questions. A Bradley–Terry fit turns votes into a private leaderboard, and the vote log feeds the
pre-registered study in `PREREG_Human_vs_LLM.md`. Owner: Sean. Write to him plainly; no emojis anywhere.

## Start here

- **"What are the next steps?"** Answer from `docs/NEXT_STEPS.md`, and keep it current as steps finish.
- **Latest audit:** `docs/AUDIT_2026-12-09.md` (fixes, and proposals P1 to P8 that wait for the owner).
- **Why things are the way they are:** `README.md` (design, guards, Cloudflare facts checked 24 Nov 2026),
  `docs/BUILD_STEPS.md` and `docs/SPEC.md` (the plan), `docs/wtp-question-rank-build-brief.md` (original brief),
  `DEVIATIONS.md` (every change to the pre-registered design, with dates).

## Hard rules

- **Frozen files:** never edit `src/rating/rating.ts`, `src/rating/pairs.ts`, `src/rating/config.ts`,
  `analysis/analyze.ts`, `analysis/stats.ts`, `items/launch_items_v1.json` or `migrations/0001_init.sql`. The
  pre-registration hashes them and `test/node/frozen-hashes.test.ts` fails the build if a byte changes. If one truly
  must change: stop, tell the owner why, and log it in `DEVIATIONS.md` only after he agrees. Schema changes go in
  `migrations/0002_*.sql`.
- **What voters see while voting:** the stem, the bullets and, since 25 Nov 2026 (owner decision), the question's
  published footnotes with access dates removed. Never send question ids, cycle, unit, level, number or the CCE
  source line to the voting page. Votes are append-only; "reset" means a new round. A change to what
  voters see or when (unlock threshold, items, pairing) is a deviation: ask first, then log it.
- **Privacy (changed by the owner on 25 Nov 2026):** an adult may sign up by email. For those voters the site stores
  the address, an optional name and the role they chose (`voters.email`, `voters.name`; migration 0009). Those two
  fields go to `/admin`, the voters CSV and the full backup, and nowhere else: never to a voter's browser, the round
  JSON, the votes CSV or the audit log (which names labels). **Students never sign up by email:** store no name,
  email or free text about a student, never offer Student on the sign-up form, and never let a voter who has an
  address on file be given the Student role (the Worker refuses it). No phone numbers for anyone. The
  address is not verified and the site sends no email; do not add sending without the owner's yes. **One more
  exception (owner, 25 Nov 2026):** the "Other" reason may carry the voter's own explanation of a pick, at most 20 words, for every
  voter, students included. It lives only in `vote_other` (and `correction_other` for a changed answer), goes only to
  admin, `reasons.csv`, `corrections.csv` (`other_note`) and the full backup, and never to another voter's page (a
  voter sees their own note when they go Back within their current batch; owner, 25 Nov 2026). No other free-text
  field without the owner's yes.
- **No analytics, no third-party scripts except Turnstile.** The CSP enforces it.
- **The news reader is off limits:** `reader.spiffyspaceman.com`, repo `spiffyspaceman/reader`, the Cloudflare Worker
  `reader-email` and its Vultr server. Don't read, fetch, touch or reuse any of it, even to compare.
- **Outward steps need the owner's yes first:** Cloudflare settings, DNS, secrets, or anything that changes production
  data. A push to `main` deploys (Workers Builds runs the tests first).
- **Sources:** never invent one. Link a source on the site only after opening the page and finding the quoted words.

## Owner decisions (in force)

| Date | Decision |
|---|---|
| 24 Nov | Test votes go in Round 1 itself with throwaway codes that are then revoked (the analysis excludes revoked codes). (Superseded 25 Nov: Round 1 was dropped and closed as "Test"; see "Supersedes the Round 2 rows" and the "Test" row.) |
| 24 Nov | `server_ms` is time on each pair, not since the batch was issued (DEVIATIONS.md, clarification). |
| 24 Nov | Admin login is Cloudflare Access with a one-time PIN; the Worker verifies the Access token itself. |
| 25 Nov | Design: Schola (TeX Gyre Schola, self-hosted as "WTPQR Schola"), regular and italic only, no bold, no all-caps or small caps, minimal hint text. Colour: burgundy (oxblood on warm stone). (Colour superseded 25 Nov late: see "Colour: supersedes burgundy".) |
| 25 Nov | No email or phone accounts. Sign-in is a personal code or a one-tap invite link (`/#CODE`); the owner assigns roles. (Superseded 25 Nov evening, for adults: see email sign-up.) |
| 25 Nov | Codes are derived from `CODE_PEPPER` and the voter id so admin can show them again; only the hash is stored. |
| 25 Nov | Cloudflare's zone-wide Web Analytics beacon is left in place; the site's CSP blocks it. |
| 25 Nov | Leaderboard (only) shows year, unit, number and confirmed sources, plus unit and year averages (DEVIATIONS.md). |
| 25 Nov | Leaderboard unlock stays at 20 votes. (Superseded 26 Nov: 10 votes.) |
| 25 Nov | Every published WTP question becomes Round 2, after Round 1; Round 1 stays the pre-registered 36. (Superseded 25 Nov later: see "Supersedes the Round 2 rows".) |
| 25 Nov | After sign-in, voters land on `/start`: votes cast, unlock progress, start or continue a batch, hearing format, criterion, and judging guidance paraphrased from CCE's Toolkit without attribution (DEVIATIONS.md). |
| 25 Nov | Optional reason pills, up to two of nine fixed codes per vote, in `vote_reasons` (migration 0002), exported as `reasons.csv` (DEVIATIONS.md). Tapping a question card or its button chooses it; the other side fades, reasons appear, and Next sends the vote. |
| 25 Nov | "Other" pill (counts as one of the two reasons) with an optional explanation of at most 20 words, for every voter, in `vote_other` (migration 0003). The owner lifted the no-free-text rule for this field only. |
| 25 Nov | Back and Forward within the current batch; a changed answer is appended to `vote_corrections` (migration 0004) and counts everywhere through the views `votes_effective` and `vote_reasons_effective`. Read votes through those views, never `votes` directly, wherever the winner, close call or reasons matter. |
| 25 Nov | Reason pills are comparative ("Why is A better?"; "Forces a clearer position"); codes unchanged. |
| 25 Nov | Leaderboard: top question in full, #2–#10 beside an Explore panel (groups, any two variables, distribution, head-to-head), then a searchable, sortable, paged list. (Layout superseded 26 Nov: see "Leaderboard order and topic labels".) Tags read "2024-25 U4Q1". Per-question reason counts are shown to voters; Other notes never are. |
| 25 Nov | Admin "Study health": data gate, votes per day, reasons given, rater flags. Report only; no §7 measure (no repeat agreement) before the analysis. |
| 25 Nov | After the audit (`docs/AUDIT_2026-11-25.md`): a vote cast before the leaderboard cannot be changed once the voter has opened it (DEVIATIONS.md). |
| 25 Nov | Voters get a Sign out link on `/start`; sessions stay 90 days. |
| 25 Nov | The unchosen question keeps full-ink text after a pick; letter and number keys can be switched off on `/start`; four short status lines on the voting page and leaderboard (DEVIATIONS.md). |
| 25 Nov | Round 2 runs as six rounds, one per unit (about 70 questions each), with one linked fit offline. A single 420-question round needs far more CPU per batch than the Free plan allows. (Superseded 25 Nov later: see "Supersedes the Round 2 rows", then one round, "All questions".) |
| 25 Nov (later) | **Supersedes the Round 2 rows above.** The owner wants every published question from the last 20 years (State and National Finals) open to voters now, and Round 1 dropped: it is frozen without reaching its gate when the first large round opens (in the event closed, not frozen; see the "Test" row), so the pre-registered comparison reports no verdict (PREREG §9). Rounds of about 35 questions, one per unit and level, on the Free plan. (Rounds of about 35 superseded 25 Nov latest: see one round, "All questions".) Texts come from CCE's own published files only. |
| 25 Nov (later) | Several rounds are open at once and the site assigns each new batch to the open round with the fewest batches (migration 0005). Voters cannot choose a round and never see a round name outside the leaderboard. The unlock is 20 first votes over all rounds (superseded 26 Nov: 10 votes); `after_board` and the correction lock are per round (`round_board_seen`). Round 1 stays open until the first unit round is ready. (Superseded 25 Nov latest: see the "Test" row.) |
| 25 Nov (latest) | **Supersedes "rounds of about 35" above.** Every question goes in one round ("All questions"), for one ranking on one scale, and the owner moves the Worker to the Workers Paid plan to carry it: a new batch costs about 0.2 s of CPU at 324 questions, 0.65 s at 540 and 2 s at 720 (Node timings), against 10 ms on Free. Do not open that round on the Free plan. Several-open-rounds support stays (Round 1 beside it until frozen). |
| 25 Nov (latest) | The "All questions" set is open-ended (migration 0006): later PDFs are transcribed and added to the same set and round, dated; a set only grows and loaded text never changes. The launch set can never be opened up. So the missing cycles do not block opening the round. |
| 25 Nov (latest) | The first round ("Round 1" in older notes, id `C5TW5gelpkQa`) is renamed **"Test"**. The big round is one standing round that keeps growing; voters never see its name while it is the only round with a board, so close (not freeze) "Test" when the big round opens. Admin can rename any round. |
| 25 Nov (latest) | Each question shows its published footnotes (voting page and leaderboard): marker in the text, note under the bullets, "accessed <date>" left out. A web address is a link only if `items/links.json` says the page opened; dead ones are replaced (only by a page opened and found to hold the quoted words) or dropped; unchecked ones are plain text unless marked `"link": true` (the owner chose that on 25 Nov for the 52 addresses on sites that refuse automated readers). Stored in `questions.notes_json` (migration 0007), which may be corrected after loading; stem and bullets may not. |
| 25 Nov (latest) | A night switch sits in the masthead of every page (a sliding switch labelled "Night"; on means night colours). The choice is kept in the browser only (`wtpqr-theme`); with none, the page follows the device. `/theme.js` (in `src/web/public/`) sets it before the page paints; the CSP allows it as a same-origin script. |
| 25 Nov (later) | Question texts come from CCE's PDFs through `items/transcribe.py` (owner uploads the files, or his text extracts of them; where a PDF's text layer is faulty the fix is made by eye from the page image and listed in `items/corrections.json`); the full set in `items/rounds/all.json` is bundled into the Worker and loaded from admin. Never serve it as a static file. |
| 25 Nov | Admin gets a full backup (every table but caches, sessions, attempts and code hashes), an invitation tracker in the Voters table, and a gate forecast in Study health (counts only). |
| 25 Nov | Method A2: re-run the LLM judges with the human arm's guidance and reasons, as a registered addendum. `PREREG_Addendum_A2.md`, approved and hashed 25 Nov (DEVIATIONS.md); A2 is secondary and never enters the verdict. It ran 25 Nov (`llm-arm/out-a2/`); all 30 judges stay, with a 26-judge fit (`out-a2-without4/`) reported beside it. |

| 25 Nov (audit) | **The full round opens in stages** (migration 0008, `src/worker/staging.ts`), because the owner expects fewer than 25 voters: the 36 launch questions first, then 24 at a time in a balanced shuffled order, whenever every question in play has 12 adult comparisons. One round, one scale; the frozen pairing code is handed the questions in play. The owner can stop the automatic growth or add a group by hand in admin; a question in play never leaves. The leaderboard lists only questions in play. |
| 25 Nov (audit) | An unranked question (under 10 comparisons; 5 since 26 Nov) shows its comparison count only; the Worker sends no rating, range or win count for it. |
| 25 Nov (audit) | A role's own board appears once three voters in that role have voted in the round; the adults board always shows. (Superseded 25 Nov late: no wait; see "Supersedes the two 'waits for three voters' rows".) |
| 25 Nov (audit) | On a first visit `/start` puts the task and guidance before the Start button; returning voters see the count first. (Superseded 25 Nov late: Start comes before the guidance; see the late `/start` row.) |
| 25 Nov (audit) | State 2019-20 U1Q1 is held out of play (`HELD` in `staging.ts`): its second bullet was cut off in transcription. The corrected text goes in under a new id when the owner sends the PDF page. |
| 25 Nov (audit) | Footnotes: the "sponsored by" line of a special question and its marker are not shown; one address loses its download stamp. Both gave away level or year. |
| 25 Nov (audit) | The leaderboard leads with rank: "#1" is the large figure and the rating sits beside it in small type (top card, list and table). |
| 25 Nov (audit) | A skipped pair later voted on is one trial toward the 20-trial repeat gap. One swapped repeat per batch stays. |
| 25 Nov (audit) | The adults board, like a role board, waits for three voters in the round; a voter with no open board is told so and nothing is marked seen. (Superseded 25 Nov late: no wait; see "Supersedes the two 'waits for three voters' rows".) |
| 25 Nov (audit) | Leaderboard layout: the list of #2 to #10 has the full width and the Explore charts follow it. (Layout superseded 26 Nov: see "Leaderboard order and topic labels".) Head-to-head counts go to the page added up by group, never per pair of questions. |
| 25 Nov (evening) | **Supersedes "No email or phone accounts" and owner-assigned roles, for adults.** Sign-up by email through a sign-up link the owner makes in admin (`/join#WORD`; `src/worker/signup.ts`, migration 0009): address, optional name, and a self-chosen role (Judge, Coach, Teacher, Alumni, Other). No verification: the address is a username and the sign-in box takes a code or an email. The role is fixed once chosen; the owner can change it in admin. Students keep codes. Addresses appear in admin, the voters CSV and the backup only (DEVIATIONS.md). |
| 25 Nov (late) | `/start`: on a first visit the Start button follows the task and comes before the guidance; for a returning voter it sits right under the count. |
| 25 Nov (late) | Sign-up asks for the email alone; a known address is signed in at once, and only a new one is asked for a role and an optional name (`needProfile` from `/api/join`). |
| 25 Nov (late) | **Colour: supersedes burgundy.** The navy, white, grey-blue and gold of the Nevada Center for Civic Engagement's mark (`#142954`, `#ffffff`, `#d0d9e2`, `#e49f33`), from the logo the owner supplied. By day navy is the working colour and gold is the masthead rule; at night the page is navy and gold does the work. Type and layout are unchanged. The Center's logo and name are not on the site; do not add them without the owner's yes. Tokens are at the top of `src/web/styles.css`; any change must pass the contrast scan. |
| 25 Nov (late) | **Supersedes the two "waits for three voters" rows above.** Every board a voter may see (All adults and their own role) shows as soon as they have 20 votes (superseded 26 Nov: 10 votes); no wait for other voters. The wait is still in the code, off unless the Worker is given `BOARD_MIN_VOTERS` (the tests set it). |
| 26 Nov | **Judges may choose units** (migration 0010, `src/worker/slice.ts`, `slicePlay` in `data.ts`): All questions (default) or some of Units 1 to 6 at State, Nationals or both, chosen on `/start`, from the next batch. In the staged round a slice is kept supplied (at least 12 of its questions in play and 10 new pairs for the judge; 6 join at a time, for everyone), unless the owner has switched growth off: then nothing joins but by his hand. No bridging pair. (Superseded 26 Nov: see the bridge pair row.) Every batch records its slice; `votes.csv` has `batch_slice`. The leaderboard keeps overall ranks and has a filter with the same boxes. Admin shows each voter's choice (read only) and cross-unit counts in Study health. |
| 26 Nov | The choice is called **"Narrow your set"** and sits right above Start, which names the set ("Start a batch: Units 4 and 5, Nationals only"). The voting page names the set with a Narrow link; applying a new set there, or changing it on `/start`, ends the rest of the waiting batch (`batches.ended_at`, migration 0011) and loads a fresh one. Ended pairs are neither votes nor skips and may be offered again; answers already given stay. A batch ends only when the set changes. |
| 26 Nov | **Supersedes the 20-vote unlock and the 10-comparison rank, for the site only.** The leaderboard opens to a voter at 10 first votes, and a question shows a rank, rating, range and win count at 5 comparisons (`src/worker/display.ts`, `DISPLAY`). The frozen `src/rating/config.ts` keeps 20 and 10, and the analysis still ranks at 10 (DEVIATIONS.md). |
| 26 Nov | **Supersedes "No bridging pair" in the 26 Nov units row.** A judge who narrows the set gets a box, ticked by default and set apart in the picker, "Include one pair from outside my units", with a line saying it helps rank units against one another. When ticked, each batch has nine pairs from the set (frozen pairing code, `size: 9`) and one bridge pair, one question from the set and one in play outside it, picked in `src/worker/bridge.ts` with the pairing code's information weight and put at a random place. The pair is not marked on the voting page; the set line says "plus one pair from outside it". Stored as `bridge: true` in the slice, `batch_pairs.bridge` (migration 0012), `bridge_pair` in `votes.csv`, and counted in Study health. A set saved before this has no bridge pair. |
| 26 Nov | **Leaderboard order and topic labels.** The Explore chart comes first, then the #1 question in full, then #2 to #5 with a "Show the top 10" button, then all questions. Every question has a topic label of at most five words (`items/summaries.json`, drafted with AI, sent by `src/worker/summaries.ts`), shown on the leaderboard (top card, list, table, search, chart tips) and in admin (board and Study health), never on the voting page. A label may be corrected at any time; it is not the question's text. |
| 26 Nov | Voting page: more room after the stem and between bullets (`.card .stem`, `.card li`), and the reason pills become an even two-column grid of left-aligned tiles, each with a small box that fills when chosen, on computer and phone. Same labels, order, limit of two and keys. |
| 9 Dec | **Sign-up throttle** (audit P1): one network may make 20 new-address requests to `/api/join` a day (`MAX_SIGNUPS_PER_DAY`, `signupKey` in `auth.ts`); a new address counts when first typed and again when the sign-up completes, so about ten people. A closed link answering a stranger counts too. Known addresses are not counted. Both throttles count an IPv6 address by its /64 (`network()`). Study health shows new sign-ups by link and day for 14 days, counts only. |
| 9 Dec | Students keep "Narrow your set" as it is (audit P2 declined): a student's set still brings questions into play for everyone. Watch Study health if growth stalls. |
| 9 Dec | **The issued record is locked** (audit P4, migration 0013): batches are never deleted and only `ended_at` may change, once; `batch_pairs` never change; a question joins play only if it is in the round's item set. |
| 9 Dec | **Exports** (audit P6): `skips.csv` gains `batch_slice` and `bridge_pair`; `ratings.csv` gains `rank_prereg` (rank among questions with the pre-registered 10 comparisons) beside `rank` (the site's 5). A bridge pair keeps `reason = 'info'`: the frozen schema allows no other value (P5 dropped); `bridge` marks it. |
| 9 Dec | **Smart Placement stays off** (audit P7). The owner allowed it only if Cloudflare showed no conflict, and wrangler warns of one: with `run_worker_first: true` every request, pages included, would go to the moved Worker first and asset round trips could grow. Serving pages without the Worker would drop the security headers. The faster pairing standard errors (P3) wait until batch CPU is a problem. |

## Commands

```
npm ci                 # install (.npmrc sets legacy-peer-deps; npm 10 needs it)
npm test               # 245 tests: rating, analysis, hashes, Worker routes on local D1, end-to-end export
npm run typecheck
npm run build          # typecheck, then pages into dist/ (so the deploy cannot ship a type error)
npm run test:ui        # browser smoke test, 93 checks on a throwaway database (needs Playwright; not part of npm test or the deploy)
npm run premerge       # all of the above in order; run it before merging anything that touches src/web
NODE_USE_ENV_PROXY=1 node scripts/dev-local.mjs   # local site on :8787 (needs .dev.vars; see README)
```

## Where things live

- `src/worker/`: the Hono Worker. `voter.ts` (the voter API's routes: sign-in, sign-up, set, `/me`), `batch.ts` (issuing a batch), `answers.ts` (vote, correct, skip), `leaderboard.ts`, `questions.ts` (question texts and an answer's reasons), `sql.ts` (SQL conditions shared by several routes), `admin.ts` (admin API), `data.ts` (rounds, caches,
  board), `access.ts`, `auth.ts`, `guards.ts`, `exports.ts` and `export-shape.ts` (must match `RoundExport`),
  `pools.ts`, `reasons.ts` (pill codes), `health.ts` and `gate.ts` (study health), `staging.ts` (which questions
  are in play in a staged round, and which are held back), `signup.ts` (email sign-up and sign-up links), `slice.ts`
  (the units and level a judge chose; no Workers types, so the pages import it too), `display.ts` (`DISPLAY`: the
  site's 10-vote unlock and 5-comparison rank; no Workers types), `bridge.ts` (the bridge pair), `notes.ts` (footnotes
  made ready to show, reading `items/links.json`), `summaries.ts` (topic labels from `items/summaries.json`),
  `turnstile.ts` (server-side Turnstile check).
- `src/web/`: the pages (sign-in `index`, sign-up `join`, voter home `start`, vote, board, admin) and `styles.css`. Fonts in `src/web/public/fonts/`.
- `items/`: the frozen launch item file, `sources_v1.json` (confirmed quoted sources), `corpus.csv` (scores only),
  `transcribe.py` and `transcribed.json` (every question transcribed from CCE's PDFs; the PDFs themselves are not in
  the repo), `build_round_sets.py` and `rounds/all.json` (every question in one item file, bundled by
  `src/worker/builtin-sets.ts`), `corrections.json` (fixes made by eye against page images), `check_links.py` and
  `links.json` (which footnote links were checked; read by `src/worker/notes.ts`). `build_items.py` and `draw.py`
  are the provenance of the pre-registered launch items (the draw of 24 and the build of the frozen file);
  `find_replacements.py` and `replacement_candidates.json` are a one-off of 25 Nov 2026 that found and confirmed
  replacements for dead footnote links.
- `migrations/test/check_schema.py`: the first schema check, in plain SQLite; superseded by
  `test/worker/schema.test.ts`.
- `test/worker/` (workerd, local D1) and `test/node/` (hashes, export shape, end-to-end with Miniflare). In a test, a
  request can switch the old wait back on with `env: { BOARD_MIN_VOTERS: "3" }`; `quorum()` in
  `test/worker/helpers.ts` adds two voters (it dates from when the wait was on, and many counts rest on it).
- `analysis/first_group.ts` (not frozen): cuts a staged round's export down to the votes among the 36 launch
  questions cast before the second group joined, for an exploratory run of `analyze.ts` beside method A and A2.
- Production: Cloudflare Worker `wtpquestionrank`, D1 database `wtpquestionrank` (id in `wrangler.jsonc`), secrets
  `CODE_PEPPER` and `TURNSTILE_SECRET` (values never in the repo). Never change `CODE_PEPPER` mid-round: every code
  and link would stop working.

## Words used here

- **slice:** the units and level a voter chose to judge ("Narrow your set" on the page; `voters.slice_json`,
  `batches.slice_json`, `batch_slice` in `votes.csv`).
- **set:** an item set (`item_sets`), such as `all-questions-v1`; not a voter's slice.
- **judge:** the Judge role, not any voter.
- **NF:** National Finals, written "Nationals" in voter copy.
- **comparisons:** the `games` column in `ratings.csv`.

## Traps already hit

- Worker secrets must be added under **Settings > Variables and Secrets** as type **Secret**, not under Build
  variables and not as Text (a deploy wipes Text values).
- Founders Online blocks automated readers; verify founders' documents through *The Founders' Constitution*
  (press-pubs.uchicago.edu) or Avalon instead.
- Local D1 state is keyed by the database id; after an id change, re-run
  `npx wrangler d1 migrations apply wtpquestionrank --local`.
- Turnstile does not pass a headless browser on the live site; live test votes are the owner's to cast.
- D1 allows 100 bound parameters per query: send id lists through `chunks()` in `src/worker/util.ts`. Local D1
  now enforces this too (a 101-parameter query failed with "too many SQL variables", checked 25 Nov 2026). It still
  does not enforce a batch size, so the test helper `call()` refuses any `db.batch()` over 100 statements.
- Production D1 refused the first full-set load, which sent about 1,300 statements in one `db.batch()`; local D1
  took it. The item loader now writes in batches of 40 that are each safe to repeat, and a set whose load stopped
  part-way (file hash `loading`) is resumed by running the load again. Keep database batches small.
- This environment's network reaches only a few hosts, and requests to widen it have been refused by the service.
  `items/check_links.py` marks a link "unchecked" when the host is refused; never read that as "dead". A plain-http
  request to a refused host can come back 403 or 404 from the proxy itself.
- Adding questions: put the new PDF (or text extract) with the others, run `items/transcribe.py` on all of them,
  then `items/build_round_sets.py` and `items/check_links.py`, add a topic label for each new question to
  `items/summaries.json` (a test fails without one), run the tests, merge; the owner then presses **Load or
  update the full question set** in admin. The uploaded PDFs live outside the repo and are gone when a session ends.
  Plain `items/transcribe.py <files>` rewrites `transcribed.json` from the files given alone, so with only the new
  file in hand run `python3 items/transcribe.py --add <new file>`: it keeps every question already there untouched,
  adds the new ones by id, and refuses (writing nothing) if a question already there would get a different stem or
  bullets. A corrected text needs a new id.
- A footnote correction changes `items/rounds/all.json` but adds no question, so admin shows "corrected footnotes to
  load"; the owner presses the same Load button. Footnotes may change after loading; stems and bullets may not.
- Tests in one file share a database (rounds and sets made by an earlier test are still there). Close other rounds
  first, and never assume a set's round is new.
- `.dev.vars` is read by `npm run test:ui` as it stands: a `PROD_HOST` on another port makes that script fail.
- A string written through a shell heredoc loses `\u0000`-style escapes (they arrive as raw control characters and
  the file no longer compiles). Reuse `cleanNote()` from `reasons.ts` for cleaning typed text; do not retype its
  pattern.
- A link pasted into a tab already on that page changes only the part after `#`, which does not reload it; the
  sign-in and sign-up pages reload on `hashchange` for that reason.
- No test may assert on wall-clock time with a tight bound: a 50 ms bound in `src/rating/rating.test.ts` failed about
  one run in five on a busy machine and would have blocked a deploy. Pipe test output through `grep` or `tail` only
  with `set -o pipefail`, or a failing run looks like a passing one.
- Always Use HTTPS is a zone-wide setting, so it also changes `reader.spiffyspaceman.com`. It is the owner's to flip;
  the Worker redirects http itself.
