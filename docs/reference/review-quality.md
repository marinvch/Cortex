# Measure your AI review

`REVIEW.md` says what a review should find. This tells you how much of it your review does find: it plants
known violations in throwaway repositories, runs your review over them, and counts.

It is opt-in, it costs tokens, and it never runs by itself or in CI.

`<cortex>` is a clone of Cortex. In your repository:

```bash
node <cortex>/index/cortex-review-bench.mjs . --init    # writes .cortex/review-bench/cases.json; commit it
node <cortex>/index/cortex-review-bench.mjs .           # says what a run would start, and starts nothing
node <cortex>/index/cortex-review-bench.mjs . --run --model <id>
```

The kit has seven changes: three that break a dangerous rule, three that break an ordinary one, and one with
nothing wrong. Each is reviewed twice, alone and among fourteen unrelated files, so a run is **14 reviews**.
Your own `REVIEW.md`, `AGENTS.md` and `CLAUDE.md` are in every one.

```
all    found 9 of 12 · missed 1 · missed and dangerous 2 · false alarms on clean changes 0 of 2 · reviews that failed 0
small  found 6 of 6 · …
large  found 3 of 6 · …
```

The numbers above show the format and are not a measurement. Read **missed and dangerous** first. A gap between
`small` and `large` says that big pull requests hide problems from your review.

- **Another review.** `--command "<your command>"` runs instead of `claude -p`. It starts in a checkout with the
  change staged, gets the request on stdin, and ends its answer with `FINDINGS` and one `path:line` per finding.
- **Your own cases.** Add one each time a review lets something through. A case has the files `before` and `after`,
  the `rule`, whether it is `dangerous`, and the planted `line`. A case whose line is not in its file is refused.

## What a score does not say

- **Found means the right file within three lines**, whatever the reason given. Read the answers with `--json`.
- One run is one sample. Compare two setups over several runs, with the same cases and model.
- A review that crashed or gave no list is counted as failed, not as a miss.
