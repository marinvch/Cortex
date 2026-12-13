# `test-*.sh` is not recognised as a test, producing a false High finding

**Version:** 2.22.0

## What happens

`TEST_PATTERNS` in `index/lib/langs.mjs` recognises `test_*.py` (underscore, the pytest
convention) but not `test-*.sh` or `test-*.py` (hyphen), which is the dominant convention for
shell test suites.

A repository with a working test suite is therefore reported as having none — at **High**
severity:

```
### High

#### No test files found

Nothing in this repo matches a test convention Cortex recognises. If tests do exist
somewhere unusual, tell Cortex where — otherwise every change here is unverified.
```

The repository in question:

```
$ bash tools/test-homelab-drift.sh
  ok   идентични файлове → изход 0
  ... 17 assertions ...
  passed: 17  failed: 0

$ node index/cortex-index.mjs .
Indexed 38 files (2,963 lines), 3 imports, 0 tests
```

Renaming `tools/test-homelab-drift.sh` → `tools/test/drift.test.sh`, with no change to its
contents, flips both the count and the finding:

```
Indexed 38 files (2,963 lines), 3 imports, 1 tests
6 findings (3 medium, 3 low)      # the High finding is gone
```

## Why this one stings

The comment directly above `TEST_PATTERNS` anticipates the failure exactly:

> Test detection is convention-based across the ecosystems Cortex is likely to meet. Getting
> this wrong in either direction matters: a missed test file reads as "untested" in the
> findings report.

That is precisely what happened. And the consequence is worse than a wrong number: "every
change here is unverified" is the highest-ranked item in the report, so the first thing a
reader is told about a tested repository is that it is untested. A false High trains people to
discount the findings.

Shell is not an exotic ecosystem for this tool — ops and infrastructure repositories are a
natural home for Cortex, and `test-foo.sh` next to `foo.sh` is how those repositories have
named tests for decades.

## Suggested directions

Add the hyphenated prefix form to `TEST_PATTERNS`:

```js
/(^|\/)test-[^/]+\.(sh|bash|py)$/,
```

Two adjacent thoughts, take or leave:

- `*.bats` (bats-core) is the other common shell test convention and is also unmatched.
- Consider ranking "no tests found" below High when the repo is majority shell/config — the
  claim is much weaker there than in a language with an established test runner.

Happy to open a PR.
