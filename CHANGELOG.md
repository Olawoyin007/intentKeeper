# Changelog

All notable changes to IntentKeeper are documented here.

## [Unreleased]

### Added
- **The popup now tells you what the current page can actually see (#160).**
  When a platform renames the selector an adapter hangs off, the page simply
  stops being tagged - which from the feed's side looks exactly like nothing
  worth flagging. A dead adapter could sit unnoticed indefinitely, which is the
  worst failure available to a scraper-based tool.
  Open the popup on a supported page and it reports either
  `No twitter posts recognised on this page` - with the caveat that this is
  normal on settings and profile pages and only suspicious on a feed - or a
  breakdown of what happened to the posts it did find, for example
  `30 posts on this page: 10 classified, 20 media not analysed. Set
  OLLAMA_VISION_MODEL to include the media ones.`
  The breakdown is additive rather than a single verdict. An earlier version
  picked one outcome by precedence, which meant three posts failing during a
  two-second server blip outranked two hundred successes for the life of the
  page, and the vision-model hint could only fire on a feed that was 100% media
  - a dead branch on any real page. Deliberate outcomes are named as such:
  allowlisted authors and thin-text posts read as `skipped`, not as pending.
  It states what was seen rather than diagnosing - a quiet page and a broken
  adapter are indistinguishable from inside the extension.
  **Counted from the DOM when asked, not accumulated.** The first version kept
  running counters and a sticky "has matched" flag, which needed resetting on
  navigation - and only YouTube reports navigation, so Twitter and Reddit
  answered about whichever page matched first, and a restored feed whose posts
  were all already tagged read as blind. The DOM already records the outcome on
  every post, so the answer is a handful of `querySelectorAll` calls at the
  moment you ask. No counters, no reset logic, no navigation hooks.
  Three states that would otherwise read as the feature being broken are now
  named. A page loaded while the extension was switched off is never scanned,
  because `init()` returns early and nothing re-runs it when the toggle flips -
  the panel says `This page has not been scanned. Reload it to start reading
  posts.` rather than going blank. (The underlying inert toggle is pre-existing
  and not fixed here; this change makes it visible and tells you what to do.) With the extension switched off - the state someone is most likely to
  be in when they open the popup to check - the panel says
  `intentKeeper is off. Posts on this page are not being read.` rather than
  going blank. And if the selector code itself throws, which on Reddit is a
  getter that sniffs the DOM, that is reported rather than closing the port and
  looking identical to an unsupported tab. That last one matters because a
  throwing selector *is* adapter breakage, and silence there would be the
  feature failing at its only job.
  Counts are scoped to the adapter's own elements and skip hidden subtrees,
  because YouTube keeps the home feed in the DOM behind `[hidden]` after you
  open a video - counting it reported the previous page. And the content script
  only answers once `init()` is past its enabled and health checks, so a
  disabled extension or an unreachable server produces silence rather than a
  claim about a pipeline that never started.
  Request-response only: the popup asks when you open it, nothing is stored and
  nothing leaves the machine. No new permissions - `tabs.query` returns the id
  without `tabs` access, and the content scripts are already declared for these
  hosts.
  **This deliberately does not live on the status badge.** That was tried first
  and abandoned over eight review rounds. The badge has a fade timer racing a
  3-second rescan, so the message never clears; and because a settings page, a
  Shorts tab and a broken adapter all match nothing, it sat there crying wolf
  about adapters that were working. Every attempt to tell those apart by URL
  grew a longer list of exceptions. The popup has none of those problems,
  because you only see it when you went looking.

### Tests
- 14 tests, taking the extension suite from 118 to 132. Eleven cover the
  popup's reporting - the blind case, a working page, failures not burying
  successes, a mixed media page, deliberate skips, pending items, the extension
  being off, a page that was never scanned, a selector that threw, and a tab
  with no content script. Three cover the `GET_PAGE_SCAN` message contract itself, because
  the popup tests assert against a hand-written mock of the response.
  Both sides of that contract are pinned: renaming the message type in
  `core/classifier.js` fails 2 tests and renaming it in `popup/popup.js` fails
  1, verified by doing each. An earlier version of this entry claimed that and
  was only half right - the popup side failed nothing. The equivalent test in
  the abandoned badge version passed against both the working and the broken
  code, which is why reintroducing the bug is now a step rather than an
  assumption.

### Security
- Pinned `semver` to `^7.8.6` to clear GHSA-rfgr-cjwv-66j6, a moderate ReDoS in
  `node-semver` affecting `6.0.0 - 6.3.1 || 7.0.0 - 7.8.5`. One advisory over
  two dependency paths. `npm audit` goes to 0. Dev-only, as ever: the
  extension's `dependencies` block is empty and it ships no `node_modules`.

### Security
- Cleared **6 advisories** in the extension's dev toolchain - 2 high, 4
  moderate, which `npm audit` reports as 11 because it counts dependency paths
  rather than advisories. Three `overrides` floors raised: `minimatch`
  `^11.0.12` (quadratic compile time on long wildcards, cache retention, and an
  `escape()` mismatch), `glob` `^15.0.3` (two `ignore`-pattern bypasses), and
  `ws` `^8.23.2` (memory-exhaustion DoS via unbounded automatic pong
  responses). `npm audit` goes to 0.
  `minimatch` and `glob` were already pinned in v0.7.1; these advisories are
  newer than the floors set then, which is the normal shape of this rather than
  a regression. `glob` needed a major bump to 15, and npm's own `fixAvailable`
  again suggested downgrading jest, which would not have fixed it.
  `glob` 15 and its `path-scurry` 4 raise the dev toolchain's engine floor to
  Node `20 || >=22`, so Node 18 now fails `npm ci` with EBADENGINE. CI runs
  Node 22 and the repo documents no Node floor, so nothing in it breaks.
  Dev-only throughout: the extension's `dependencies` block is empty and it
  ships no `node_modules`.
- **`picomatch` ReDoS (GHSA-fc5q-39xc-vjpf) was withdrawn upstream on
  2026-11-18** and no longer appears in `npm audit`. It is recorded here
  because #159 documented it as an accepted, unfixable risk - every published
  version was in range and there was nothing to pin to - and that triage is now
  closed by the advisory being retracted rather than by any change on our side.
  `picomatch` is untouched at 4.0.7. Nobody needs to re-open this.
- Dismissed Dependabot alert #22 (`deepmerge`, GHSA-gcqx-w48m-w2h4) as
  inaccurate. The advisory was **withdrawn upstream on 2026-11-16** - there is
  no vulnerability and no patched version because it was retracted.

### Eval
- **A broken run no longer looks like a regression.** `classify()` fails open by
  design - an unreachable Ollama returns `neutral` at confidence 0.0 rather than
  raising - so every failed item silently costs a point. The 2026-11-17 nightly
  scored 92% that way: same model, same dataset, four items fail-opened to
  `neutral` after Ollama errored. Nothing in the recorded verdict distinguished
  that from the classifier genuinely getting worse.
  `eval/run_eval.py` now counts those items and records `errors` and `usable` in
  the verdict JSON, and prints a loud "NOT A CLEAN RUN" line in the summary when
  any occur. Compare runs on `usable` first, then `score_pct`.
  This is the same failure as the model-not-recorded bug fixed in #147: the
  number was being saved without the context needed to read it.

### Tests
- 3 tests covering the error count and the `usable` flag, including that
  `build_result()` still defaults to zero for callers that do not pass it.

## v0.7.1 (2026-11-04) - Honest Numbers & a Quieter Toolchain

> **Eval note.** `MERGE_CHECKLIST` asks for an accuracy run on every release.
> This one did not get a clean pass - Ollama returned 500s mid-run under memory
> pressure on the dev box, twice - so the 96% baseline is carried forward rather
> than re-measured. That is defensible here and would not be for most releases:
> `scenarios/intents.yaml` and `eval/test_set.yaml` are untouched since v0.7.0,
> and the only change to `server/classifier.py` is the `OLLAMA_MODEL` fallback
> used when nothing is set - which the eval never hits, because it pins the
> model. Nothing in this release can move the number.

### Security
- Cleared both moderate advisories in the extension's dev toolchain with
  `overrides` floors: `glob` `^14.0.3` (AbortSignal cancellation bypass allowing
  post-timeout filesystem traversal) and `minimatch` `^11.0.1` (denial of service
  via globparts amplification). `npm audit` goes from 19 findings (3 low, 16
  moderate) to 5 low.
  The 5 that remain are all one advisory - `deepmerge` prototype poisoning,
  **low** - counted across jest's dependency paths. It cannot be fixed: the
  affected range is `>=4.2.0` and 4.3.1 is the latest published version, so
  there is nothing to pin to. Dev-only, as all of these are: the extension's
  `dependencies` block is empty and it ships no `node_modules`.

- Cleared the `braces` advisory (GHSA-vfj7-8cjw-p6xm, **high** - stack exhaustion
  via deeply nested patterns) by moving the extension's dev toolchain to
  `jest` 30. `npm audit` reported 28 high findings, which is the one advisory
  counted across 28 dependency paths under `jest` -> `@jest/core` -> `micromatch`.
  Dev-only: the extension's `dependencies` block is empty, so it ships no
  `node_modules` and nothing reached anyone who installed it.
  An `overrides` pin could not fix this one - the advisory's affected range is
  `*`, so every published version of `braces` is affected and there is nothing to
  pin to. jest 30 drops the dependency entirely. All 118 Jest tests pass
  unchanged, and both browser bundles build.

- Cleared the two open advisories in the extension's dev toolchain: `browserslist`
  (**high** - unbounded memory growth with no cache eviction, leading to eventual
  OOM, plus an uncaught crash / prototype write via an untrusted
  `browserslist-stats.json`) and `baseline-browser-mapping` (moderate - process
  termination on invalid input). Both are transitive under
  `jest` -> `@babel/core` -> `helper-compilation-targets`. The extension's
  `dependencies` block is empty - it ships no runtime npm packages - so neither
  ever reached anyone who installs it. Fixed with `overrides` floors
  (`browserslist` `^4.28.9`, `baseline-browser-mapping` `^2.11.22`) rather than by
  merging the dependabot PRs: #142 and #144 both rewrite `package-lock.json` and
  so conflicted with each other, and an override pins the floor instead of leaving
  the version to whatever the lockfile resolves next time. Same pattern already
  used for js-yaml and brace-expansion in #138. Also raises the `js-yaml` floor to
  `^4.3.2` (#145 - a routine patch, no advisory), so one change supersedes all
  three dependabot PRs. `npm audit` reports 0 vulnerabilities.

### Fixed
- One default model name instead of three. The code fell back to `llama3.2`
  (`server/classifier.py`) while `CLAUDE.md`, `.env.example`, `CONTRIBUTING.md`
  and `docker-compose.yaml` all said `mistral:7b-instruct`, and the README
  already called `llama3.1:8b` "the best all-round default". All five now say
  `llama3.1:8b` - the model the 96% baseline is actually measured on. This is
  why a nightly eval run scored 94% against a 96% baseline and read as a
  regression: nothing stated which model produced a number, and the silent
  fallback was a model no baseline covered. Note this changes the fallback for
  anyone running with no `OLLAMA_MODEL` set at all; the documented path copies
  `.env.example`, which already pinned an 8 GB model.
- `extension/package.json` was still on `0.3.0` while every other
  version-bearing file was on `0.7.0`. `scripts/check_version.py` read four
  files and never looked at it, so the drift was invisible to the check that
  exists to catch exactly this. It is now the fifth checked file, and
  `MERGE_CHECKLIST.md` updated from "all four" to "all five".

- The eval verdict now records the model that produced the score, and the run
  prints it in its header. A score without a model is not comparable: the
  documented baseline is 96% on `llama3.1:8b`, so a nightly run scoring 94% on a
  different model is a model difference, not a regression - which is what issues
  #141 and #143 were reporting, twice. `result.json` gains a `model` field.
  Related trap: `OLLAMA_MODEL` is not exported on the eval box and
  `eval/run_eval.py` deliberately does not read `.env`, so an unpinned run falls
  back to the classifier default `"llama3.2"` (`server/classifier.py`) - a model
  no baseline was measured on. The nightly runner is now pinned to `llama3.1:8b`
  (outside this repo, in `~/eval-runs/run-eval.sh`).
- Committed the `--result-json` flag for `eval/run_eval.py`. The nightly runner
  already invoked it, but it existed only as an uncommitted working-tree change,
  so any run from a clean checkout would have died on an unrecognised argument.

### Changed
- Extension description rewritten. `extension/manifest.json` read "A digital
  bodyguard for your mind - filters content by intent", which was wrong on both
  halves: it is not a bodyguard, and since v0.7.0 it does not filter by default.
  This string is user-facing - it is what the browser shows on the extensions
  page - so it was the last place still promising interception. Now: "Labels
  social media posts by the manipulation patterns they use. Runs locally."
  (78 characters, within the 132 limit.) Carries through to both
  `dist/chrome` and `dist/firefox`.

### Eval
- **False-positive probe grown from 27 benign items to 74, and grouped by kind**
  (issue #125). The 37% figure that drove v0.7.0's tag-only default rested on 27
  items; the groups below give it a wider base and, more usefully, say *which*
  kind of good content fails rather than only how much.
  Nine groups are new ground the probe never covered: `genuine_venting` (real
  frustration, not manufactured outrage), `sincere_strong_opinion` (a firm
  position is not tribe-sorting), `real_urgency` (urgent and specific - the
  opposite of manufactured FOMO), `genuine_warning` (alarming subject, real
  substance), `sincere_question` (asked for an answer, structurally identical to
  engagement bait), `dialect_and_slang` (reads aggressive to a model trained on
  standard English - a fairness problem, not only an accuracy one),
  `dark_humour_about_own_hardship`, `hyperbole_as_ordinary_speech`, and
  `quoting_manipulation_to_criticise_it` (contains the manipulative text, means
  the opposite - flagging the critic is the worst failure available here).
- `run_false_positive_eval.py` reports per-group rates, worst group first. An
  overall rate alone cannot tell you whether a change fixed something or just
  added easier examples, because adding items moves the denominator.
- **No new baseline is recorded yet.** The expanded set has not had a clean run:
  the box ran out of memory mid-probe and Ollama returned 500s for the rest
  (`llama-server` holds pre-allocated unified memory that does not show as
  process RSS). The 37% in `KNOWN_LIMITS.md` therefore still refers to the
  original 27-item set and is left as it stands. Run `run-eval.sh prepare`
  first, then the probe, to get the number on the new set.

### Documentation
- **`KNOWN_LIMITS.md` carries the measurement from the expanded probe.** It had
  been quoting 10 of 27 benign posts (37%) from a set that #155 replaced. The
  74-item, 16-group probe measures **30 of 74 - 41%** (`llama3.1:8b`,
  2026-10-22). The rate went up, not down, which is the expected direction: the
  original 27 items were weighted toward content the tool handles, and the new
  groups went looking for where it does not.
  Two groups fail **every item**, and both are named in the doc rather than
  folded into a percentage. `dialect_and_slang` (4/4) is a fairness problem
  rather than an accuracy one - the posts are ordinary speech that is not
  standard English, and the tool misreads them consistently, against particular
  people. `quoting_manipulation_to_criticise_it` (4/4) inverts the tool's
  purpose: it reads the quoted ragebait, misses the frame around it, and flags
  the person doing the criticising.
  The figure was updated in the six other places that cited it - `CLAUDE.md`,
  `ROADMAP.md` (twice), `docs/architecture.md`, `store/SUBMISSION_CHECKLIST.md`,
  and the comments in `extension/background.js` and its regression test.
- `CLAUDE.md`'s Phase 8 line said the Firefox build was "untested on a real
  Firefox". #146 established that it installs in Firefox 156 and that the popup
  renders with blur and hide off; what remains is the live-timeline check.

- Calmer MANIFESTO, matching the README. It opened "intentKeeper is a digital
  bodyguard for your mind. It sits between you and the content designed to
  hijack your attention" - the same interception promise removed from the README
  and the extension description, and the last place still making it. The
  "On Imperfection" section now points at `KNOWN_LIMITS.md`, so the admission
  that it struggles with sarcasm and irony is backed by the measurement rather
  than left as a general caveat.
  **No principle was weakened.** Every heading, every rule and every absolute
  claim is unchanged - including "none of it leaves your machine. Ever." and
  Principle 3's "false positives are not acceptable". Only phrasing moved. This
  change necessarily fails the `Protect MANIFESTO.md` CI job, which blocks any
  PR touching the file; it was made with maintainer approval.

- Calmer README. The old copy promised interception - "a digital bodyguard for
  your mind", "before it lands", "before they affect you", "before they hook
  you", and a flow diagram reading "Extension intercepts content before you
  read it". Since v0.7.0 it intercepts nothing by default: it labels, and
  withholds nothing. The register now matches what the tool does, and the
  opening says the tag-only default outright instead of leaving it to be
  discovered further down. The "Why this exists" section keeps its argument but
  states it as reasoning rather than proclamation.
- Dropped the bare `accuracy-96%` badge. The number is real but narrow - it is
  measured on loud manipulation only, and says nothing about the 37%
  false-positive rate on ordinary content (`KNOWN_LIMITS.md`). A badge cannot
  carry that qualification; the prose underneath already does, and keeps the
  figure.
- Firefox added to the browser badge, to the architecture diagram's browser
  line, and to the install steps, which now cover the separate `npm run build`
  plus `about:debugging` route and say plainly that the Firefox build has had
  less real-world use than the others. It shipped in v0.7.0 but the README had
  never mentioned it.

- Phase 8.2 (Firefox) moved from `CODE COMPLETE` to `IN PROGRESS` and the
  verification actually done is recorded. A real Firefox loads the build:
  `web-ext run` against a standalone Firefox 156.0 (linux-aarch64), headless,
  installed it as a temporary add-on under
  `intentkeeper@olawoyin007.github.io` with no load errors - clearing the two
  incompatibilities the phase named as the hard parts, the event-page
  `background.scripts` registration and the mandatory `gecko.id`. The popup also
  renders correctly, with **Blur ragebait** and **Hide engagement bait** both
  showing off, confirming v0.7.0's tag-only default visually rather than only in
  a unit test. `web-ext lint` is 0 errors, 6 warnings - five `innerHTML` flags
  the linter cannot see through (every attacker-influenced value is already
  `escapeHtml()`-wrapped, including the LLM `reasoning` string), and one
  AMO-listing field that no longer applies. The visual check on a live timeline
  remains open: it needs a display and signed-in accounts, and the dev box is
  headless ARM64 with no X server.

### Tests
- `tests/test_false_positive_eval.py` - 5 tests pinning the probe-set shape and
  the per-group arithmetic, using a stubbed classifier so no server or model is
  needed.

- Five tests for `build_result()` in `eval/run_eval.py` covering the verdict
  shape - that it carries the model, that an empty set does not divide by zero,
  per-intent accuracy, and failed-check truncation. This harness (the
  105-example set the nightly drives) previously had no tests, distinct from
  `tests/eval/run_eval.py` which `tests/test_eval.py` covers.

## v0.7.0 (2026-09-20) - Firefox, Honest Limits & Tag-Only Defaults

### Changed
- **Blur and hide now ship off by default.** intentKeeper is tag-only on a fresh
  install: it labels what it detects and withholds nothing. Blur (ragebait) and
  hide (engagement bait) remain available and are one toggle away in the popup,
  but the user now opts in rather than out. Existing installs keep whatever they
  had set - this changes the default, it does not revoke a choice already made.

  The reason is the false-positive measurement below. Blur and hide are the only
  two treatments that actually withhold content, and the classifier misreads
  affectionate banter, sarcasm and self-deprecating jokes as `ragebait` /
  `engagement_bait` at 0.85-0.95 confidence. Manifesto Principle 3 states that
  false negatives are acceptable and false positives are not, so the default that
  withholds genuine content had to go. Covered by a regression test in
  `extension/tests/background.test.js` so the default cannot drift back silently.

- Honest handling of media-dominant / low-text posts (issues #124, #136). The
  extension measures a post's *readable* text - metadata brackets
  (`[Author: X]`, `[r/news]`, `[Video tweet]`), URLs, and @handles stripped
  via the new `contentSignal()` helper. Three outcomes now, instead of a bad
  guess from scraped metadata:
  - Enough readable text: classified normally (full text still sent), whether
    or not media is attached.
  - Too little text but the post carries an image/video, and **no** vision
    model is configured: a dim, non-judgemental "Media - not analyzed yet"
    badge instead of a manipulation label. When a vision model is plugged in
    (`OLLAMA_VISION_MODEL`), these posts flow through to be classified with
    image context instead.
  - Too little text and no media: silent skip (nothing to classify).
  Fails open throughout, matching the manifesto - no fabricated verdicts.
  `contentSignal()` covered by 7 Jest tests; `/health.vision` by 2 server tests.
- Removed the unused `activeTab` permission from `extension/manifest.json`. It
  was declared but never used (no `tabs`/`activeTab` call anywhere), and unused
  permissions are a Chrome Web Store review risk and a weaker privacy story. The
  extension now requests only `storage` plus the localhost host permission. No
  behaviour change; build emits it out of both `dist/chrome` and `dist/firefox`.
- Phase 7 (Statistics Dashboard) deferred pending manifesto reconciliation.
  The manifesto commits intentKeeper to "doesn't track or nudge" and its
  Living Clause forbids changes that add tracking; exposure counters sit in
  that grey zone and the 7.3 insights would model the user's browsing rhythm
  outright. Per the project's own rule, the manifesto wins until a discussion
  issue resolves the tension.
- ROADMAP.md now carries an execution contract (test/eval verify commands,
  PR-per-sub-phase, principles gate) and "Done when / Verify / Pitfalls"
  acceptance blocks on the planned phases (7.1-7.3, 8.2), so any work
  session can execute a phase without rediscovering repo constraints.
  Store submissions marked as human tasks. Stale status fixed: priority
  matrix rows (Phase 3, 6, 7), status date, and the eval stat now
  reflecting the 105-example set (~96% on llama3.1:8b).
- Refreshed the stale 98-example eval figures. The set grew to 105 in v0.6.0
  but README, CLAUDE.md, and docs/model-benchmark.md still carried the
  98-example baseline. Re-measured 2026-07-10: `llama3.1:8b` 96% (101/105),
  all four misses `engagement_bait` boundary cases. Added a dated spot-check
  to docs/model-benchmark.md; other models keep their dated 2026-06-14
  numbers until re-measured.

### Added
- Chrome Web Store submission kit (Phase 8.1). `store/CHROME_WEB_STORE.md`
  (listing copy, single-purpose statement, permission justifications,
  data-safety answers, reviewer notes), `PRIVACY.md` (privacy policy), and
  `store/SUBMISSION_CHECKLIST.md`. **Store submission is not planned** - given
  the false-positive rate above, a store listing would put the extension in front
  of an audience that has not read `KNOWN_LIMITS.md`. Manual install remains the
  supported route. The kit is kept rather than deleted: writing it is what forced
  the permission audit that removed the unused `activeTab` permission.
- `intentkeeper-server` now accepts `--host`, `--port`, and `--version` CLI
  flags (issue #117). Host/port precedence is CLI flag > environment variable
  (`INTENTKEEPER_HOST`/`INTENTKEEPER_PORT`) > built-in default; `--version`
  prints the server version and exits. Running with no flags is unchanged.
- Firefox support (Phase 8.2). A new `extension/build.js` (`npm run build`)
  emits per-browser bundles from one source manifest: `dist/chrome` keeps the
  MV3 service worker, `dist/firefox` uses an event-page `background.scripts`
  and the mandatory `browser_specific_settings.gecko.id`. The three files that
  call extension APIs (`background.js`, `core/classifier.js`, `popup/popup.js`)
  now use a one-line `globalThis.browser = globalThis.browser || globalThis.chrome`
  alias and promise-based `browser.*`, so the same code runs on Chromium (where
  `browser` aliases MV3's promise-based `chrome`) and Firefox (native promises).
  Chose the alias over vendoring `webextension-polyfill` - it is lighter and
  keeps the existing `onMessage` `return true`/`sendResponse` pattern, which is
  native on both engines. All 81 Jest tests pass unchanged. Manual Firefox
  Developer Edition smoke test and AMO submission remain (human tasks).
- `/health` now reports `vision: bool` - whether an `OLLAMA_VISION_MODEL` is
  configured on the server. The extension uses this to decide how to handle
  media-dominant posts (see below).

### Documentation
- `KNOWN_LIMITS.md` - an honest account of where the classifier fails, and a
  measured false-positive rate. A 27-item set of ordinary benign content plus 6
  real-manipulation controls (`eval/false_positive_set.yaml`, run with
  `eval/run_false_positive_eval.py`) found **10 of 27 benign posts flagged as
  manipulation (37%)**, 7 of them blurred or hidden, at 0.70-0.95 confidence. All
  6 controls were caught. The failure is structural, not a tuning bug: benign and
  manipulative content draw the same label at the same confidence, so no
  threshold separates them. The 96% headline accuracy is measured on a set of
  loud manipulation only and never tested this. README now says so.

- `docs/model-benchmark.md`: added a 2026-07-13 full sweep (full 105-example
  set, 11 models), superseding the single-model 2026-07-10
  spot-check. Confirms `llama3.1:8b` as the sweet spot (96% at 8 GB);
  `qwen2.5:14b-instruct-q4_K_M` edges it at 97%. `README.md` recommended-models
  table updated to the fresh figures (was the 98-example 2026-06-14 set).

### Tests
- Extension test coverage for the two untested JS surfaces (issue #17). Added
  `extension/tests/background.test.js` (17 tests: API proxy for `/classify` and
  `/classify/batch`, health-check fail-open, correction loading/formatting,
  batch enrichment with user corrections, and the status badge) and
  `extension/tests/popup.test.js` (12 tests: settings load/save round-trip,
  connection-status rendering, correction count, and allowlist add with
  `@`/`u/` normalization). Both files use a small `module.exports` guard added
  to `background.js` and `popup.js` (same pattern already in `core/classifier.js`)
  so their functions are importable under Node; browser behaviour is unchanged.
  `content.js` was not covered - it has been dead code since Phase 3.5 (the
  content script split into `core/classifier.js` + `platforms/*`). Extension suite
  is 118 tests across 7 files after this release.

### Security
- Removed the dead `chrome-extension://*` entry from the CORS `allow_origins` list in `server/api.py`. Starlette matches `allow_origins` by exact string, so the literal never matched a real extension origin - it was misleading config, not an active allowance. No behaviour change: the extension reaches the server via MV3 `host_permissions`, which bypass page CORS, and CORS continues to fail closed for extension origins. Added a comment explaining this and flipped the test that had asserted the dead entry was present (closes #113)
- Fixed the compose-file shadowing left by #95: `docker-compose.yml` (server-only, host Ollama, hardened defaults) was silently dead because Compose prefers `docker-compose.yaml`, so the documented `docker compose up` ran the old bundled stack with the API published on all interfaces (`8420:8420`). The canonical `docker-compose.yaml` now binds `127.0.0.1` by default (`APP_BIND`/`APP_PORT` to override), passes `PUID`/`PGID` through to the #95 entrypoint, and bind-mounts `./data`; the host-Ollama variant is renamed to `docker-compose.host-ollama.yml` and documented in the README (`docker compose -f docker-compose.host-ollama.yml up`)
- Cleared the high-severity npm advisories in the extension's dev toolchain (all transitive under `jest`, dev-only - neither package ships in the extension users install). Final override floors: `js-yaml` -> `4.3.1` (CVE-2026-59870, quadratic CPU in `!!omap` resolution; Dependabot #14, PR #138) and `brace-expansion` -> `5.0.9` (GHSA-rgw5-rvv9-x895, DoS via unbounded intermediate arrays that bypassed the CVE-2026-14257 mitigation; PR #138). `npm audit` reports 0 vulnerabilities and all 88 jest tests pass (Dependabot #11, #12)

## v0.6.0 (2026-07-02) - Long-Form Posts & Eval Depth

### Security
- Cleared all 21 npm audit advisories in the extension dev toolchain (all transitive under `jest`, dev-only - the extension ships content scripts, not `node_modules`, so there was no runtime/user exposure). `npm audit fix` bumped `ws` 8.20.x -> 8.21.0 (high: uninitialized memory disclosure + fragment DoS) and `@babel/core` -> 7.29.7 (low: arbitrary file read via `sourceMappingURL`, #9). Added an `overrides` pin of `js-yaml` `^4.2.0` to clear the quadratic-complexity merge-key DoS (#10) and its 17 dependents - the advisory covers `<=4.1.1`, and `@istanbuljs/load-nyc-config` (the only consumer, used in coverage) tolerates the 4.x API. Verified: `npm audit` 0 vulnerabilities, plain and `--coverage` Jest runs both 81/81

### New
- Twitter Article (Notes) support: classifies long-form posts at `/i/notes/` URLs - extracts title and body via `articleRichTextJobComponent` testid with `<p>` fallback; article elements added to `baseSelector` alongside tweets (#90, closes #16)

### Fixed
- `normalizeWhitespace` helper collapses internal runs of whitespace/newlines (and trims) on extracted post text in `processItems()`, before it is hashed and length-checked. Adapters previously only `.trim()`ed the ends, so multi-line YouTube/Twitter/Reddit blobs produced unstable cache keys (same post, different internal spacing -> cache miss -> redundant classification) and could slip past the `MIN_CONTENT_LENGTH` gate on padding alone (closes #106)

### Removed
- Dropped the unused `CONFIDENCE_HIGH = 0.85` constant from `classifier.js`. The Phase 6.4 spec lists "high confidence: standard treatment", which is the default else-case and needs no branch, so the constant was never read. `CONFIDENCE_LOW` (which gates the "?" uncertainty marker) is retained; ROADMAP 6.4 updated to match

### Tests
- Added `extension/tests/reddit.test.js` - 20 Jest tests covering the Reddit adapter across all three DOM variants (Shreddit, old new Reddit, old Reddit): title/subreddit/flair extraction, unloaded-shell empty-string behaviour, comment extraction, content-element selection, and author extraction (closes #91)
- Fixed two stale `core.test.js` assertions that referenced intents removed in the 9->6 streamlining (`neutral`, `clickbait`, `reaction_farming`) - they now assert the current fall-back-to-raw-string behaviour, so `npm test` is green again (76/76)

### Eval
- Added 12 YouTube and Reddit examples across all intent categories to improve platform coverage in the eval set (#92, closes #87)
- Added 6 fearmongering examples to `eval/test_set.yaml` - YouTube suppressed-truth/personal-danger framing and Reddit r/collapse & r/preppers doom posts, plus two facts-with-source genuine boundary cases - to broaden coverage of the fear/genuine edge; all six classify correctly (fearmongering subset 16/16) (closes #97)
- Added 4 divisive/ragebait boundary few-shot examples to `scenarios/intents.yaml` to sharpen the sort-into-a-tribe (divisive) vs make-you-furious (ragebait) distinction; divisive eval accuracy 100% with no ragebait regression (closes #98)
- Added 6 YouTube hype examples to `eval/test_set.yaml` - shock-word/ALL-CAPS titles, vague-payoff "REAL reason"/"truth they don't want you to see" clickbait, manufactured FOMO ("watch before it gets taken down"), and superlative overload - plus one genuine boundary case (a real benchmark deep-dive that only sounds like clickbait but cites specifics). YouTube titles are the richest clickbait source and were underrepresented in the `hype` set; all six classify correctly (hype subset 19/19 on `llama3.1:8b`) (closes #101)

### Docs
- `THREAT_MODEL.md`: added an "Engineering controls" table mapping each protection (local Ollama only, SSRF allowlist, prompt-injection boundary, correction-injection guard, bounded request bodies, DOM-XSS escaping, extension-talks-only-to-its-own-server, fail-open) to the file that enforces it, so reviewers can verify a change has not weakened a control. Mirrors the same addition in empathySync. Also corrected the `chrome-extension://*` CORS known-gap: it was described as allowing *any* installed extension (over-permissive), but Starlette matches `allow_origins` by exact string, so the literal `chrome-extension://*` matches no real extension origin (verified empirically) and CORS actually fails closed for extension origins - the extension reaches the server via MV3 `host_permissions`, not CORS. Reframed as misleading dead config and cross-linked the cleanup (#113). From a periodic security re-audit (2026-06-30) that found no new exploitable issues
- Refreshed the stale `98%` accuracy claim. That figure was `78/80` on the original 80-example set (2026-04-09); the set has since grown to 98 with harder boundary cases. Re-measured on 2026-06-14: `llama3.1:8b`/`qwen2.5:14b` 96%, `gemma3:12b` 95%, `mistral:7b-instruct` 94%, `llama3.2` 93%. Updated the README badge (98% -> 96%), accuracy paragraph, and recommended-models table; `CLAUDE.md` baseline; and added a dated spot-check to `docs/model-benchmark.md` (the full 80-example table is kept as a labeled snapshot). Note the reversal: on the harder set the 8B+ models now lead the 2 GB `llama3.2`, so `llama3.1:8b` replaces `llama3.2` as the recommended default

### Infrastructure
- CI: the `validate-description` check now skips Dependabot PRs (`if: github.actor != 'dependabot[bot]'`). Dependabot's auto-generated bodies never include our `## Summary`/`## Testing` sections, so the check failed on every dependency bump and required a manual body edit before merge. Dependabot PRs are now mergeable without that friction
- CI now runs the extension Jest suite (`npm ci && npm test` in the `extension-lint` job, gated by the same docs-only skip). Previously only `pytest` and manifest validation ran in CI, so JS test failures were invisible. Fixing that surfaced a jsdom-version bug: the old-Reddit `extractText` tests mocked `window.location` at runtime, which throws under jsdom 26 (non-configurable `location`) on a clean `npm ci`. Moved those into `reddit.oldreddit.test.js` with a file-level `old.reddit.com` URL instead. Full suite now 77/77 under a clean install
- Docker entrypoint hardening: PUID/PGID privilege drop via `gosu`, bind-mount ownership repair on restart, SIGTERM forwarding to uvicorn; adds `docker-compose.yml` with `host.docker.internal` for reaching Ollama on the host (#95)
- CI: docs-only PRs now skip expensive test and lint steps while still reporting a passing check - prevents blocking required status checks on pure documentation changes (#95)
- PR template: fixed stale test count, removed Twitter-only phrasing from manual test checkbox (#94)

---

## v0.5.1 (2026-06-01) - Security Hardening & API Completeness

### New
- `GET /version` endpoint: returns the server version as JSON (#82)
- `GET /config` endpoint: returns current server configuration (model, host, max content length, debug flag) (#82)

### Docs
- `OLLAMA_VISION_MODEL` documented in `.env.example` and `CLAUDE.md` - enables image/thumbnail analysis via a local vision model (e.g. `moondream`, `llava:7b`); was implemented but invisible to contributors (#89, closes #73)
- `CACHE_MAX_SIZE` documented in `.env.example` - was in CLAUDE.md but missing from the config template (#89, closes #86)
- `OLLAMA_SEED` added to `CLAUDE.md` optional vars list - was in `.env.example` only (#89)

### Security
- XSS, SSRF, prompt injection mitigations and content logging fixes from full security audit (#74)
- CORS wildcard narrowed: was `localhost:*`, now restricted to the specific API port only (#76)
- `ollama_host` URL validation added on server startup - rejects malformed or non-HTTP(S) URLs (#76)

---

## v0.5.0 (2026-04-26) - User Control & Platform Reliability

**"You decide what stays. The extension gets out of the way."**

### User-Configurable Sensitivity (Phase 6)

**Per-Intent Kill Switches (Phase 6.1)**
- Every intent (ragebait, engagement_bait, fearmongering, divisive, hype) now has its own toggle in the popup. Disable any intent you don't want filtered without touching the others. Settings persist via `chrome.storage.local`.

**Trusted Accounts / Allowlist (Phase 6.2)**
- Add accounts you trust to an allowlist in the popup. Their content bypasses classification entirely, regardless of what the model would have said. Handles `@username` and `u/username` prefix normalization. In-memory `Set` for O(1) per-item lookup.

**Confidence Disclosure (Phase 6.4)**
- Low-confidence classifications (below threshold) are now shown with a "?" indicator so you know when the model is uncertain. Confidence score exposed in the UI alongside the intent label.

**User Corrections (Phase 6.5)**
- Wrong classification? Click the pencil icon to correct it. Corrections are stored locally and injected as few-shot examples into subsequent classifier prompts, improving accuracy for your specific feed over time.

### Platform Reliability

**YouTube SPA Navigation**
- YouTube's single-page app navigation (pushState/popstate) now correctly triggers re-classification when navigating between videos without a full page reload. Observer hardened against edge cases.

**YouTube Lazy-Load Fix**
- Feed items that load after initial page render (infinite scroll) are now correctly classified. Added lazy-load guard that watches for new DOM nodes.

**Reddit SPA Navigation + Comment Context**
- Reddit's React router navigation handled. Comment context (subreddit, flair) now included in classification text for better accuracy on community-specific content.

**Twitter/Reddit Lazy-Load Guard**
- Applied the same lazy-load guard to Twitter and Reddit adapters. Fixes missed classifications on scroll.

### UI Rebrand
- Extension renamed from working title to **intentKeeper** throughout popup, icons, and manifest. New logo. Popup redesigned with cleaner layout, real branding, and collapsible sections.

### Multi-Browser Support
- **Chrome, Brave, Edge, Opera** all confirmed working. Brave's strict Private Network Access enforcement handled automatically via `PrivateNetworkAccessMiddleware` - no user configuration needed.

### Model Benchmark (new)
- `scripts/benchmark.py` measures classification accuracy and latency across locally installed Ollama models using the 80-example labeled eval set. Results written to `docs/model-benchmark.md` organized by Min VRAM requirement.
- Partial results saved after each model; `--resume` picks up from a crash.

### Stats
- 3 platforms: Twitter/X, YouTube, Reddit
- 4 browsers: Chrome, Brave, Edge, Opera
- 98% eval accuracy (78/80) on 80-example labeled set
- Per-intent kill switches, allowlist, confidence disclosure, user corrections

---

## v0.4.0 (2026-04-12) - Reddit, Brave & Classification Accuracy

**"Three platforms. 98% accuracy. Works in Brave."**

### Reddit Support (Phase 4)
- **Three DOM variants**: Handles Shreddit (web components `<shreddit-post>`), new Reddit (React with `data-testid`), and old Reddit (classic `.thing.link` / `.thing.comment`) - all three are live simultaneously
- **Dynamic selector**: `get baseSelector()` computed property detects variant at runtime rather than static selector string
- **Subreddit context**: Subreddit name and flair extracted and included in classification text for better intent detection
- **Comment truncation**: Comment body capped at 400 characters to keep LLM prompts lean
- **22 structural tests**: `tests/test_reddit_adapter.py` validates interface contract and all three DOM variants

### Brave Support (Phase 8.1)
- **Private Network Access (PNA) middleware**: Brave's strict PNA enforcement requires the server to respond with `Access-Control-Allow-Private-Network: true` on preflight. `PrivateNetworkAccessMiddleware` in `server/api.py` handles this automatically - no user configuration needed
- **3 tests**: `TestPrivateNetworkAccessMiddleware` validates header presence and absence

### Classification Accuracy (Phase 5.1 + 5.2)
- **98% accuracy** (78/80) on 80-example eval set - up from 79% at Phase 5 start
- **Prompt ceiling reached**: 2 remaining cases are at the model's training boundary; fine-tuning (Phase 5.3) would be needed for 100%
- Key improvements: ragebait/divisive boundary, engagement_bait short-form detection, guilt-demand framing, society-level contempt, CTA override rule

### Security
- **CodeQL alerts resolved**: Fixed 3 false-positive "Incomplete URL sanitization" alerts in test code by using exact URL pattern matching instead of substring checks

### Stats
- 98% eval accuracy (78/80)
- 3 platforms supported
- 60+ tests passing

---

## v0.3.0 (2026-02-28) - Distribution & Discoverability

**"Anyone can run it now."**

Docker support, README rewrite, coverage baseline, and open community channels.

### Distribution
- **Docker support**: `docker compose up` starts Ollama + classification server together - no manual setup
- **Auto-pull (non-Docker)**: Server checks `/api/tags` on startup and pulls the configured model automatically if it is not present - no manual `ollama pull` needed
- **Auto model pull**: Ollama container pulls the configured model automatically on first run
- **Any Ollama model**: `OLLAMA_MODEL` env var accepts any model - `mistral:7b-instruct`, `llama3.2`, `phi3`, or whatever you have

### Documentation
- **README rewrite**: Leads with what makes IntentKeeper unique - the only shipped, local-first, intent-classification tool for social media
- **Ollama reframed**: Positioned as a capability, not a prerequisite
- **Quick Start split**: Clear separation between Part 1 (server) and Part 2 (extension)
- **Details blocks**: Philosophy sections collapsible - scannable for skimmers, readable for contributors

### Quality
- **pytest-cov configured**: Coverage reporting enabled, 88% baseline established (30 tests)
- **GitHub topics added**: `ollama`, `local-first`, `humane-tech`, `privacy`, `anti-engagement`, `chrome-extension`, `content-moderation`, `twitter`
- **GitHub Discussions enabled**: Community Q&A channel open

### Stats
- 30 tests passing
- 88% test coverage
- Docker: `docker compose up` - fully working end-to-end

---

## v0.2.0 (2026-02-23) - Hardening & Reliability

**Phase 2 complete.** Production-grade classification pipeline with async processing, batch API, enriched content extraction, and comprehensive test coverage.

### Classification Pipeline

- **Async pipeline**: Replaced synchronous `requests` with `httpx.AsyncClient` and connection pooling
- **Batch classification**: Extension now uses `/classify/batch` instead of individual requests
- **Retry logic**: Automatic 1-retry with 2s backoff on transient Ollama failures
- **Ollama JSON mode**: Uses `format: "json"` to force valid JSON output

### Content Extraction (Extension)

- **Author name**: Extracted for richer context (helps detect quote-tweet mockery)
- **Video tweets**: Detected and classified even without text content
- **Poll options**: Extracted as classification context (often engagement bait)
- **Social context**: "X liked" / "X retweeted" banners included
- **Reprocessing loop**: New tweets that appear during classification are no longer dropped

### Cache & Performance

- **Server-side LRU cache** with configurable TTL (default 300s) and max size
- **Client-side cache** with full content hash keys and LRU eviction
- **200ms debounce** for faster tweet pickup on scroll

### Security & Resilience

- **Prompt injection mitigation**: User content wrapped in `<content>` XML tags
- **Confidence clamping**: Values outside 0.0-1.0 are clamped
- **CORS restricted** to `chrome-extension://` and localhost origins
- **Content length validation** on API endpoints (max 2000 chars)

### Extension UX

- **Tags on all tweets**: Every classified tweet shows its intent label
- **Blur/hide gated by threshold**: Only aggressive treatments respect the sensitivity slider
- **Reactive settings**: `chrome.storage.onChanged` applies settings without page reload
- **Processing lock**: No more duplicate classifications from concurrent observers

### Testing

- **30 tests** covering classifier, API endpoints, cache behavior, edge cases, and batch processing
- Integration tests using `httpx.AsyncClient` with ASGI transport

### Config

- **MIN_CONTENT_LENGTH aligned** between server (20) and extension (20)
- **Default model** updated to `mistral:7b-instruct` in `.env.example`
- **All `.env` variables** wired up (`OLLAMA_TEMPERATURE`, `CACHE_TTL`, `CACHE_MAX_SIZE`)

---

## v0.1.0 (2026-02-06) -Initial Release

**"A digital bodyguard for the mind."**

Phase 1 complete. Core classification engine and Chrome extension for Twitter/X.

### Core Features
- **Intent Classification**: Local LLM-based classification via Ollama
- **7 Intent Categories**: ragebait, fearmongering, hype, engagement_bait, divisive, genuine, neutral
- **FastAPI Server**: Local classification API at `localhost:8420`
- **Chrome Extension**: Manifest V3 extension for Twitter/X
- **YAML Configuration**: Intent definitions and few-shot examples in `scenarios/intents.yaml`

### Classification Engine
- **IntentClassifier class**: Core classification logic with Ollama integration
- **Few-shot learning**: Examples improve accuracy across intent categories
- **Fail-open design**: Classification failures pass content through (never blocks by mistake)
- **Batch classification**: `/classify/batch` endpoint for efficiency

### Browser Extension
- **Content interception**: Intercepts tweets before rendering
- **Visual treatments**: Blur (ragebait), Tag (fearmongering/hype/divisive), Hide (engagement_bait)
- **Sensitivity slider**: User-configurable manipulation threshold (30-90%)
- **Settings popup**: Toggle features on/off, check server status

### API Endpoints
- `POST /classify` -Classify single content
- `POST /classify/batch` -Classify multiple items
- `GET /health` -Server and Ollama status
- `GET /intents` -Current intent definitions

### Stats
- **12 tests passing**
- Local-first, no external API calls
- All processing on user's device

---

*"The content isn't the problem. The intent behind it is."*
