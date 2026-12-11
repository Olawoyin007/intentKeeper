#!/usr/bin/env python3
"""
Documentation integrity checker for intentKeeper.

`check_version.py` keeps the version strings in step. This does the same job for
the project's numbers: eval set sizes, test counts and measured rates.

Two kinds of fact:

  DERIVED   counted from the files themselves (eval sets, tests). Documents are
            checked against these, so they cannot drift.
  MEASURED  came out of a run and cannot be recomputed. These live in
            scripts/measurements.json, the single authoritative record.

A historical figure is legitimate and is not an error, but a line quoting one
must say so by carrying the marker:

    <!-- historical -->

For an archived table, wrap it in <!-- historical:start --> / <!-- historical:end -->.

Usage:
    python scripts/check_docs.py              # from repo root
    python scripts/check_docs.py --no-tests   # skip test collection (faster)

Exit codes:
    0 — every document agrees with the repo
    1 — one or more disagreements
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FACTS = ROOT / "scripts" / "measurements.json"

# Documents describing the project as it is NOW. CHANGELOG.md is deliberately
# absent: every figure in it is correct as the record of a release.
CURRENT_STATE_DOCS = [
    "README.md",
    "ROADMAP.md",
    "CLAUDE.md",
    "AGENTS.md",
    "KNOWN_LIMITS.md",
    "MERGE_CHECKLIST.md",
    "THREAT_MODEL.md",
    "CONTRIBUTING.md",
    "PRIVACY.md",
    "docs/model-benchmark.md",
]

HISTORICAL = "<!-- historical -->"
HISTORICAL_START = "<!-- historical:start -->"
HISTORICAL_END = "<!-- historical:end -->"

SCORE = re.compile(r"\b(\d{1,4})\s*/\s*(\d{2,4})\b")


# ---------------------------------------------------------------------------
# Derived facts
# ---------------------------------------------------------------------------


def derive_eval_sizes():
    """Sizes of the three eval sets, counted from the YAML.

    The two accuracy sets are easy to confuse: `eval/test_set.yaml` is the
    105-example benchmark with no gate, and `tests/eval/ground_truth.yaml` is
    the smaller gated CI eval. They are different sets for different jobs.
    """
    import yaml

    def flat(path):
        data = yaml.safe_load((ROOT / path).read_text())
        if isinstance(data, list):
            return len(data)
        return sum(len(v) for v in data.values() if isinstance(v, (list, dict)))

    sizes = {
        "benchmark": flat("eval/test_set.yaml"),
        "ci_eval": flat("tests/eval/ground_truth.yaml"),
    }
    fp = yaml.safe_load((ROOT / "eval/false_positive_set.yaml").read_text())
    sizes["fp_benign"] = sum(len(v) for v in fp["benign"].values())
    sizes["fp_groups"] = len(fp["benign"])
    sizes["fp_controls"] = len(fp["controls"])
    return sizes


def derive_pytest_count():
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "tests/", "-q", "--collect-only"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    match = re.search(r"(\d+)/(\d+) tests collected", result.stdout) or re.search(
        r"(\d+) tests collected", result.stdout
    )
    return int(match.group(1)) if match else None


def derive_jest_count():
    """Jest assertions, if node is available. Returns None when it is not."""
    result = subprocess.run(
        ["npx", "jest", "--listTests"],
        cwd=ROOT / "extension",
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return None
    return len([line for line in result.stdout.splitlines() if line.strip().endswith(".js")])


# ---------------------------------------------------------------------------
# Scanning
# ---------------------------------------------------------------------------


def iter_lines():
    for relative in CURRENT_STATE_DOCS:
        path = ROOT / relative
        if not path.exists():
            continue
        inside_block = False
        for number, text in enumerate(path.read_text().splitlines(), start=1):
            if HISTORICAL_START in text:
                inside_block = True
                continue
            if HISTORICAL_END in text:
                inside_block = False
                continue
            if inside_block or HISTORICAL in text:
                continue
            yield relative, number, text


def check_declared_score(label, correct, total, only_on=None):
    """Any N/<total> in a current-state doc must be the declared figure.

    `only_on` narrows the check to lines containing one of those words. The
    benchmark table legitimately scores ten models out of 105, so an unnarrowed
    check calls nine of them wrong; narrowing to lines that claim a *baseline*
    keeps the finding that mattered - several files disagreeing about the
    current one.
    """
    problems = []
    for relative, number, text in iter_lines():
        if only_on and not any(word.lower() in text.lower() for word in only_on):
            continue
        for found in SCORE.finditer(text):
            numerator, denominator = int(found.group(1)), int(found.group(2))
            if denominator != total or numerator > denominator:
                continue
            if numerator != correct:
                problems.append(
                    f"{relative}:{number}: {label} reads {numerator}/{total}, "
                    f"but the authoritative figure is {correct}/{total} "
                    f"(scripts/measurements.json). Re-measured? Update that file "
                    f"first. Quoting history? Mark the line {HISTORICAL}"
                )
    return problems


def check_count(label, truth, patterns):
    problems = []
    for relative, number, text in iter_lines():
        for pattern in patterns:
            for found in re.finditer(pattern, text):
                stated = int(found.group(1).replace(",", ""))
                if stated != truth:
                    problems.append(
                        f"{relative}:{number}: {label} stated as {stated}, actual is {truth}"
                    )
    return problems


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main():
    parser = argparse.ArgumentParser(description="Check intentKeeper documentation integrity")
    parser.add_argument("--no-tests", action="store_true", help="Skip test collection")
    args = parser.parse_args()

    if not FACTS.exists():
        print(f"ERROR: {FACTS.relative_to(ROOT)} not found")
        return 1
    facts = json.loads(FACTS.read_text())

    sizes = derive_eval_sizes()
    print("Derived from the repo:")
    for name, count in sizes.items():
        print(f"  {name:16} {count}")

    pytest_count = jest_count = None
    if not args.no_tests:
        pytest_count = derive_pytest_count()
        jest_count = derive_jest_count()
        print(f"  pytest           {pytest_count if pytest_count else 'could not collect'}")
        print(f"  jest suites      {jest_count if jest_count is not None else 'node unavailable'}")
    print()

    accuracy = facts["accuracy"]
    fp = facts["false_positives"]
    print("Authoritative measured figures (scripts/measurements.json):")
    print(
        f"  accuracy         {accuracy['correct']}/{accuracy['total']}"
        f"  ({accuracy['model']}, {accuracy['date']})"
    )
    print(
        f"  false positives  {fp['flagged']}/{fp['total']} = {fp['percent']}%"
        f"  ({fp['model']}, {fp['date']})"
    )
    print()

    problems = []
    problems += check_declared_score(
        "accuracy baseline",
        accuracy["correct"],
        accuracy["total"],
        only_on=["baseline", "current"],
    )
    problems += check_declared_score("false-positive rate", fp["flagged"], fp["total"])
    problems += check_count(
        "false-positive percentage",
        fp["percent"],
        [r"(\d{1,2})% of (?:ordinary|benign)", r"- \*\*(\d{1,2})%"],
    )
    problems += check_count(
        "benchmark eval size",
        sizes["benchmark"],
        [
            r"(\d{2,4})-example",
            r"(\d{2,4}) examples used to measure",
            r"labeled test set of (\d{2,4})",
        ],
    )
    problems += check_count(
        "false-positive benign items",
        sizes["fp_benign"],
        [r"(\d{2,3}) benign items", r"(\d{2,3}) benign posts"],
    )
    problems += check_count("false-positive groups", sizes["fp_groups"], [r"(\d{1,3}) groups"])
    if pytest_count:
        problems += check_count(
            "pytest count",
            pytest_count,
            [
                r"\((\d{2,4}) tests",
                r"# (\d{2,4}) tests:",
                r"(\d{2,4}) unit tests",
                r"pytest \((\d{2,4})\)",
            ],
        )

    if not problems:
        print("Every current-state document agrees with the repo.")
        return 0

    print(f"{len(problems)} disagreement(s):\n")
    for problem in problems:
        print(f"  {problem}")
    print()
    print(f"A figure is either current, or marked {HISTORICAL}. If you")
    print("re-measured something, update scripts/measurements.json first.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
