# AGENTS.md

Instructions for coding agents working in this repository. Cross-tool
convention, so Cursor, Codex, Copilot and Claude Code all get the same rules.

**`CLAUDE.md` is the full reference. Read it.** This file is the short version
plus the things that get broken by agents who did not.

## What this project is

A local-first Chrome extension and FastAPI server that labels manipulative
content in a feed. Classification runs on local hardware via Ollama. No external
API calls and no telemetry.

**The claim is the measured mechanism, not the benefit.** Say "here is the
false-positive rate and here is what it costs", never "this protects your
attention". The Chrome Web Store submission was halted in August 2026 over a
measured false-positive rate, and that decision is the model for how claims work
here.

## The four things agents get wrong here

**1. There are TWO evals. Do not confuse them.**

| set | size | purpose | gate |
|---|---|---|---|
| `eval/test_set.yaml` via `eval/run_eval.py` | 105 | the benchmark, for comparing models | none, exits 0 |
| `tests/eval/ground_truth.yaml` via `tests/eval/run_eval.py` | 46 | the CI eval | macro-F1 >= 0.70, **exits 1 below it** |

A non-zero exit from the CI eval is the gate firing, not a crash. Use the
105-example set for model benchmarks and never quote one set's number as the
other's.

**2. Accuracy and the false-positive rate are separate measurements, and the
second one is the honest half.**
The 105-example set measures loud manipulation only. It does not test benign
content, which is where the classifier is weak: 30 of 74 ordinary posts were
flagged, 41%, with 10 of those blurred or hidden rather than merely labelled
(`llama3.1:8b`, 2026-10-22; the first measurement was 10 of 27, 37%, on
`gemma3:12b`, and that is the figure the store submission was halted on).
Never publish an accuracy figure without the false-positive rate beside it.
`KNOWN_LIMITS.md` is the authoritative record and is not a draft.

**3. Do not raise recall by widening the classifier's reach.**
The open direction for this project is *narrowing*: tag-only output instead of
blur-and-hide. A change that catches more manipulation by flagging more content
is moving the wrong way until the false-positive rate comes down.

**4. Counts come from the data, never from a grep or from another document.**
`scripts/check_docs.py` derives the eval set sizes and the test count and
compares them to every current-state document. It found `CLAUDE.md` claiming 93
tests when there were 111.

## Before you open a pull request

```bash
venv/bin/python -m pytest tests/              # 111 tests, Ollama mocked
cd extension && npm test                      # the extension suite, as CI runs it
black server/ && ruff check server/
python scripts/check_version.py               # version strings in step
python scripts/check_docs.py                  # documents agree with the repo
```

The package is pip-installed into `venv`, so run the evals and
`intentkeeper-server` through `venv/bin/python`.

`MERGE_CHECKLIST.md` lists what else to update for your change type. The PR
description needs a non-empty `## Summary` and a `## Testing` section or CI
fails.

**Numbers in documentation are checked.** A figure is either current or marked
`<!-- historical -->`; for an archived table, wrap it in
`<!-- historical:start -->` and `<!-- historical:end -->`. Measured figures that
cannot be recomputed live in `scripts/measurements.json`, the one authoritative
record - update it there first, then let the checker name the documents still
carrying the old number.

**Credit external contributors.** `(@username, #PR)` on the CHANGELOG line
describing their change, and the same in the release body. Not for bots.

## Things that will fail the build

- Editing `MANIFESTO.md`. It is maintainer-owned and has a CI guard.
- Anything that profiles the user. The manifesto says the tool does not track,
  and a stats dashboard was deferred in July 2026 for exactly this reason: usage
  statistics plus the Living Clause amount to user profiling. If a feature needs
  per-user history to work, raise it as a manifesto question first.

## Scope

Touch only what the task requires. Do not reformat adjacent code, improve
comments you did not need to change, or remove imports your own change did not
make unused. If you notice an unrelated problem, say so in the PR rather than
fixing it.
