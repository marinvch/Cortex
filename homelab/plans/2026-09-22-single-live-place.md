# One live place for the homelab — plan

**Date:** 2026-09-22 · **Status:** in progress. Steps 0–4 executed (2026-09-22/23); Step 5 done (all 8 jobs, 2026-09-23 / 2026-09-30); Step 6+ pending.
**Rule for every step:** finding → proposal → risk → explicit "yes" before it runs.

## Goal

Everything that runs on the Pi lives in **one git-tracked place** and is executed **from** that place —
no copies, so nothing can drift. That place is this repo: the Pi's clone of Cortex
(`~/ai-os`, GitHub `marinvch/homelab`). Upstream Cortex (`marinvch/Cortex`) stays the product; the
server-specific parts live under `homelab/`, a directory upstream never touches, so Cortex upgrades
keep merging cleanly.

## Where things are today (checked 2026-09-22)

| What | Runs from | In git? |
|---|---|---|
| Watchdog: `healthcheck.sh`, `notify.sh`, `heartbeat.sh`, `dream-cron.sh`, `publish-metric.sh`, `lib-disk-trend.sh`, `monitor-prompt.md`, `config.env`, `acks.conf` | `~/claude-monitor/` | **no** — history is `*.bak.<date>` files |
| Watchdog runtime: `state/` (14 MB, incl. daily `memory-backup-*.tar.gz`), `logs/` (1.4 MB) | `~/claude-monitor/` | no, and must not be |
| `container-watchdog.sh`, `raid-watchdog.sh`, `qbit-watchdog.sh` | `~/` | no |
| Python helpers: `heal-loop.py`, `heal-stalled.py`, `immich-{dedup,fixdate,sidecar}.py`, `jf-refresh.py`, `qbit-watchdog-decide.py` | `~/` | no |
| `mqtt-host-stats.sh` (+ `ha-creds`, `mqtt-creds.env`, mode 600) | `~/.cortex/` | no |
| Cortex ritual `tools/server/cortex-cron.sh` | `~/ai-os` | yes |
| The brain (daily digests, homelab notes) | `~/ai-os/team/cortex` (nested repo) | yes, own repo |
| Old copy of the watchdog + scripts + `system/` snapshots + tests + `homelab-drift.sh` | `~/homelab` | yes, separate repo, **stale fork from before the 05.09 fixes** |

### Cron

| Crontab | Schedule | Command |
|---|---|---|
| casaos | `1,16,31,46 * * * *` | `~/qbit-watchdog.sh` |
| casaos | `7,22,37,52 * * * *` | `~/claude-monitor/healthcheck.sh` |
| casaos | `9,24,39,54 * * * *` | `~/claude-monitor/heartbeat.sh` |
| casaos | `0 6 * * *` / `10 6 * * 1` | `~/ai-os/tools/server/cortex-cron.sh --daily` / `--weekly` |
| casaos | `20 6 * * *` | `~/claude-monitor/dream-cron.sh` |
| root | `*/5 * * * *` | `~/.cortex/mqtt-host-stats.sh` |
| root | `30 3 * * *` | `/mnt/RAID_Storage/appdata/backup/backup.sh` — **out of scope**, stays with the data |
| root | `5,15,…,55 * * * *` | `~/container-watchdog.sh` |
| root | `3,8,…,58 * * * *` | `~/raid-watchdog.sh` |
| root | `17 5 * * *` | `~/homelab/tools/homelab-drift.sh` |

No systemd unit and no container mount references any of these paths (checked).

### GitHub `marinvch/homelab`

| Ref | Written by | Role |
|---|---|---|
| `main` (default) | nobody since 2026-07-31 | old AI OS tree (528 commits) + **`.github/workflows/pi4-deadman.yml`** |
| `feat/homelab-digest` | `~/ai-os` | the Pi's Cortex — the branch that becomes the live one |
| `master` | `~/ai-os` | upstream mirror |
| `ops`, `brain` | old, manual (Aug) | superseded |
| `ops-backup-2026-09-22` | Step 0 | `~/homelab` `main` @ `fef9faf` |
| `refs/backup/brain` | `cortex-cron.sh` line 166, daily | **the brain's only backup** (restic broken since 2026-07-31) |
| `refs/heartbeat/pi4` | `heartbeat.sh`, every 15 min | read by the dead-man workflow |
| `refs/deadman/last-check` | the dead-man workflow | its own result, readable over SSH |

### The drift right now (`homelab-drift.sh`, 2026-09-22 05:17) — 11 findings

`config.env`, `monitor-prompt.md`, `notify.sh`, `healthcheck.sh`, `dream-cron.sh`, `acks.conf` differ
between `~/claude-monitor` and `~/homelab/monitor`; `netscan.sh`, `netscan-prompt.md`,
`netscan-decide.py` exist only in the repo (never deployed — Task 7); both crontabs differ from
`~/homelab/cron/*.crontab`.

## Target layout

```
~/ai-os                        branch feat/homelab-digest → GitHub default branch
  (upstream Cortex, untouched)
  homelab/                     ← the one live place for server code
    AGENTS.md                  scoped brief: invariants of this box (links to the brain notes)
    monitor/                   healthcheck, notify, heartbeat, dream-cron, publish-metric,
                               lib-disk-trend, monitor-prompt.md, config.env, acks.conf, netscan*
    scripts/                   container/raid/qbit watchdogs, python helpers, mqtt-host-stats.sh
    system/                    snapshots of fstab, mdadm, cmdline, udev, systemd drop-ins
    cron/                      casaos.crontab, root.crontab — the source of truth for both
    tools/                     drift check, tests (tools/test/run.sh)
    plans/                     this file
  team/cortex                  the brain — unchanged, own repo, own backup
  .github/workflows/pi4-deadman.yml   ← carried over from old main

Outside git, on purpose:
~/claude-monitor/state, ~/claude-monitor/logs   runtime (renamed later, see Step 7)
~/.cortex/ha-creds, ~/.cortex/mqtt-creds.env    secrets, mode 600
```

`homelab/AGENTS.md` as a scoped brief is Cortex's own pattern: the root `AGENTS.md` stays the
upstream manual, and a routing-table row sends work under `homelab/` to the brief.

## Constraints that shape every step

1. **Never work in 05:55–06:35.** The ritual (06:00, 06:10 Mon) and `dream-cron` (06:20) must not find a
   half-changed tree.
2. **Never `git clean`, `git reset --hard`, or `git stash -u` in `~/ai-os`** — `team/` is untracked and
   alive. Edits happen in a worktree or on a branch, merged with `--ff-only` or a normal merge.
3. **`refs/backup/brain` must survive.** After any change to this repo, `grep -n 'refs/backup/brain'
   tools/server/cortex-cron.sh` must still find line 166.
4. **The watchdogs keep their state next to the script.** `healthcheck.sh`, `notify.sh`, `dream-cron.sh`
   and `publish-metric.sh` all set `BASE="$(dirname "${BASH_SOURCE[0]}")"` and derive `state/` and
   `logs/` from it. Moving a script as-is **silently resets its memory**: fingerprints
   (`last-escalation.fp`, `notify-last.fp`), debounce counters, `ext4-errors-baseline`,
   `disk-history.tsv`. Chronic findings would re-fire as new, and debounce would restart from zero.
   → Step 3 separates code from runtime before anything moves.
5. **GitHub Actions minutes.** The dead-man check costs ~1490 of the 2000 free private-repo
   minutes/month. The three upstream Cortex workflows (`cortex-init test`, `mcp test`, `hooks-test`)
   are **active on this repo** with an unfiltered `pull_request:` trigger. On the default branch they
   would also fire on every Cortex merge. They must be disabled here (`gh workflow disable` — a repo
   setting, not a file change, so upstream merges don't conflict), or they can starve the dead-man.
6. **Scheduled workflows only run from the default branch.** `pi4-deadman.yml` must exist on the new
   default branch *before* the switch, or the dead-man alarm stops without an error.
7. **Heartbeat moves last.** It is the alarm for everything else.

## Steps

### Step 0 — back up the commits that existed only on the Pi ✅ done 2026-09-22

`~/homelab` `main` (`fef9faf`, 28 commits on no remote) → `offsite/ops-backup-2026-09-22`. Verified:
the remote ref equals the local SHA.

### Step 1 — full backups (nothing changes) ✅ done 2026-09-23 05:07

```bash
umask 077; D=$(date +%Y%m%d)            # the monitor tarball carries .cortex creds + rclone.conf
git -C ~/ai-os bundle create ~/ai-os-backup-$D.bundle --all
git -C ~/ai-os bundle verify ~/ai-os-backup-$D.bundle      # verify must run inside a repo
tar czf ~/ai-os-team-backup-$D.tar.gz -C ~/ai-os team/
sudo tar czf ~/claude-monitor-backup-$D.tar.gz -C ~ claude-monitor .cortex \
    container-watchdog.sh raid-watchdog.sh qbit-watchdog.sh *.py   # sudo: 4 root-owned 600 files in state/
sudo chown casaos:casaos ~/claude-monitor-backup-$D.tar.gz
git -C ~/homelab bundle create ~/homelab-backup-$D.bundle --all
git -C ~/homelab bundle verify ~/homelab-backup-$D.bundle
cp ~/homelab/.gitignore ~/homelab-gitignore-uncommitted-$D.txt  # a bundle carries commits only
crontab -l > ~/crontab-casaos-$D.txt; sudo crontab -l > ~/crontab-root-$D.txt
```

Result: 7 files `~/*-20260923.*`, all mode 600; both bundles verify `okay`. The originally proposed
commands had two defects, fixed above: `git bundle verify` outside a repo fails, and a plain `tar`
skipped `state/{rclone.conf,seerr-compose,flaresolverr-compose}*.bak*` (root, 600) with only a warning.
**Risk:** none. **Rollback:** n/a.

### Step 2 — bring the scripts into `homelab/`, with their history

`git subtree add --prefix=homelab <~/homelab> main` on a branch in a worktree. This imports the 28+
commits of history (tests, netscan, drift tool) under `homelab/` without touching upstream paths.

Then **one commit per file** that adopts the live version from `~/claude-monitor` and `~/`, wherever
the two differ. Default: **live wins**, because `~/homelab` forked before the 05.09 fixes, and deploying
from it would bring back five fixed defects, including the `ack_scan` allowlist regression. Each file
gets a diff reviewed before choosing; `notify.sh` needs the closest look (both sides changed).
`netscan*` comes along as code but is **not deployed** — that stays its own decision (Task 7).

Add `homelab/AGENTS.md` (merge of `~/homelab/AGENTS.md` + `CONTEXT.md`) and a routing row in the root.
**Risk:** none at runtime — nothing executes from `homelab/` yet. **Rollback:** delete the branch.

✅ **Done 2026-09-23** on branch `homelab/import-2026-09-23`:
- `git subtree add` refuses an existing prefix (`homelab/plans/` was already here), so the import is
  the same merge done by hand: `merge -s ours --allow-unrelated-histories` + `read-tree --prefix=homelab/`.
  The `git-subtree-*` trailers are in the commit, so `git subtree pull/split` still work. Tree hashes
  of `monitor/`, `scripts/`, `tools/` equal `fef9faf`'s.
- Differing files: only 6, all in `monitor/`. Everything in `scripts/`, `cmdline.txt` and `fstab` was
  byte-identical to live. Live won for `acks.conf`, `dream-cron.sh`, `monitor-prompt.md`,
  `notify.sh` (a strict superset — the repo side had nothing live lacked), `healthcheck.sh` (every
  repo-only line is an older version of a fixed defect). `config.env` is the one real merge: live +
  the repo's `NET_*` block + `CLAUDE_BIN="${CLAUDE_BIN:-…}"` (same default, needed by the netscan tests).
- Added from live only: `lib-disk-trend.sh`, `publish-metric.sh`; `mqtt-host-stats.sh` →
  `scripts/` (decision 4, creds stay in `~/.cortex`). The live `test-disk-trend.sh` became
  `tools/test/disk-trend.test.sh` so `run.sh` counts it.
- The existing `homelab/AGENTS.md` + `CONTEXT.md` were kept as they are (brief + glossary, the
  Cortex pattern) instead of merged; the brief was updated for its new home. Root `AGENTS.md` got
  one routing row.
- Tests: `homelab/tools/test/run.sh` → 24 files, 314 passed, 0 failed (was 23/300 before; +14 disk-trend).

### Step 3 — split code from runtime (the change that makes moving safe)

In each of `healthcheck.sh`, `notify.sh`, `dream-cron.sh`, `publish-metric.sh` (and `heartbeat.sh` if it
writes state):

```bash
BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"      # code + config (unchanged)
RUNTIME="${HOMELAB_RUNTIME:-$BASE}"                        # state + logs
LOGDIR="$RUNTIME/logs"; STATEDIR="$RUNTIME/state"
```

The default equals today's behaviour, so the copies still in `~/claude-monitor` are unaffected. Add a
test to `homelab/tools/test/`: with `HOMELAB_RUNTIME=$tmp`, a run writes only under `$tmp`, and the
fingerprint files from a previous run are read back (the property, not the symptom). All of
`homelab/tools/test/run.sh` must pass.
**Risk:** low — a default-preserving change, tested before any cron line points at it.

✅ **Done 2026-09-23.** `RUNTIME="${HOMELAB_RUNTIME:-$BASE}"` in `healthcheck.sh`, `notify.sh`,
`dream-cron.sh` and `netscan.sh`; `heartbeat.sh` (state is a git ref) and `publish-metric.sh` (no state)
need nothing. Found on the way: Tier 2's allowlist had only `Read($BASE/**)`, which covered its logs and
state by accident — it now also gets `Read($RUNTIME/**)`. `tools/test/runtime-split.test.sh`: red
before (13 failed), 17/17 after; suite 25 files, 331 passed. Every persistent state file the code
reads exists under the same name in `~/claude-monitor/state` (checked).

**Consequences for Step 5:** every cron line for these four scripts must carry the **same**
`HOMELAB_RUNTIME` — `healthcheck.sh` and `dream-cron.sh` share `state/claude.lock`, and a mismatch
lets two Claude sessions run at once. After the healthcheck switch, `acks.conf` and `config.env` are
read from `homelab/monitor/`: an edit to the old copies in `~/claude-monitor` would silently stop
counting. Rename those old copies (`*.moved-to-repo`) in the same step.

### Step 4 — merge to the live branch

Merge the branch into `feat/homelab-digest` (PR on `marinvch/homelab`), fast-forward `~/ai-os`, push
to `offsite`. Run the Cortex checks from the `cortex-sync` skill plus `homelab/tools/test/run.sh`, and
the `refs/backup/brain` grep.
**Risk:** low — still nothing executes from `homelab/`.

✅ **Done 2026-09-23 05:22** — PR #3, merge `77f6f92`; `~/ai-os` fast-forwarded, `team/` intact,
`refs/backup/brain` at line 166, homelab suite 25 files · 331 passed. **Found:** the Cortex check
*"no tracked file hardcodes an absolute path"* fails on `homelab/` (43 lines, all inside it; it had
already failed on the plan file alone after PR #2, hidden by cancelling CI). Local exclusion
`':!homelab'` in `tools/test/no-private-names.test.sh` plus upstream issue marinvch/Cortex#419 for a
supported mechanism; Cortex shell suite 575 passed · 0 failed. Drop the exclusion when #419 ships.

### Step 5 — switch cron, one job at a time

Per job: run the new path by hand as the cron user with the same env → compare its log and output with
the last run of the old path → change that one crontab line → wait one full cycle → check the log or
journal → only then the next job. The old file stays in place as the fallback.

| Order | Job | New command | Watch |
|---|---|---|---|
| 1 | qbit-watchdog (casaos) | `~/ai-os/homelab/scripts/qbit-watchdog.sh` | one 15-min cycle |
| 2 | container-watchdog (root) | `…/homelab/scripts/container-watchdog.sh` | `journalctl -t container-watchdog` |
| 3 | mqtt-host-stats (root) | `…/homelab/scripts/mqtt-host-stats.sh` (creds stay in `~/.cortex/`) | HA sensors keep updating |
| 4 | healthcheck (casaos) | `HOMELAB_RUNTIME=/home/casaos/claude-monitor …/homelab/monitor/healthcheck.sh` | no re-fire of acked/chronic findings, one full cycle |
| 5 | raid-watchdog (root) | `…/homelab/scripts/raid-watchdog.sh` | `journalctl -t raid-watchdog`; mdstat unchanged |
| 6 | dream-cron (casaos) | `HOMELAB_RUNTIME=… …/homelab/monitor/dream-cron.sh` | switch in the evening, check the next 06:20 run |
| 7 | **heartbeat** (casaos) | `…/homelab/monitor/heartbeat.sh` | `git ls-remote offsite refs/heartbeat/pi4` advances; next dead-man run stays green |
| 8 | homelab-drift (root) | rewritten: compares live crontabs to `homelab/cron/*.crontab` and reports uncommitted changes under `homelab/` — the copy comparison is obsolete | next 05:17 run |

**Progress:** job 1 (qbit-watchdog) switched 2026-09-23 05:26 after a manual run matched the cron
runs (`action=none`, same log format, rc 0).

**2026-09-30 ~08:00 — jobs 2–7 switched** (backups `~/root-crontab.bak.20260930`,
`~/casaos-crontab.bak.20260930`, mode 600). The files were byte-identical to the live copies except
raid-watchdog, whose repo copy was stale (missing the 23.09 PATH fix and the "fsck never under
timeout" change) and was overwritten from the live one first. Instead of `HOMELAB_RUNTIME=` on each
line, the casaos crontab sets it once at the top, so healthcheck, notify and dream-cron cannot
diverge. The first cycle (08:03–08:09) matched the old runs: raid `[UU]`, container 24/24 healthy,
healthcheck kept its debounce/ack state ("непроменена от 45 мин", "тихо до 2026-10-04"), and
`refs/heartbeat/pi4` advanced `00208a0 → 5fd35dd`. The sibling-code fix is done for
qbit-watchdog (`DECIDE` beside the script); grep found no other `/home/casaos/*.py|sh`
sibling references. dream-cron's first real run from the repo is 01.10 06:20.

**2026-09-30 — job 8 done:** `homelab-drift.sh` rewritten (crontabs vs `cron/*.crontab`, cron
running files outside the git tree, uncommitted changes under `homelab/`; copy comparison removed),
root cron points at the repo copy, and `cron/*.crontab` were adopted from live. Found while switching:
under root, bare `crontab -l` read root's own crontab, so the casaos comparison would have been false
every morning; the default is now `crontab -u casaos -l`. Result as root and as casaos: `дрейф: няма`.

**Found at job 1 — switching the cron line is not the whole move:** scripts name their *sibling code*
by absolute path into `~`, e.g. `qbit-watchdog.sh:16 DECIDE=/home/casaos/qbit-watchdog-decide.py`.
After the switch the shell half runs from the repo, the Python half still from `~/` (identical today,
so behaviour is unchanged — but an edit to the repo copy of the `.py` would not take effect). Before
Step 7 retires the loose files: grep every switched script for `/home/casaos/[^.]*\.(py|sh)` and
point sibling code at `$(dirname "$0")`, keeping state/log/secret paths absolute.

After the last switch, `homelab/cron/*.crontab` is updated to match reality and becomes the source
of truth.
**Risk:** medium — a wrong path makes a watchdog go silent. That is why it's one job per cycle, and
why the heartbeat is last. **Rollback:** restore the one crontab line from the Step 1 copy.

### Step 6 — make the Pi's branch the GitHub default

1. `gh workflow disable` the three upstream Cortex workflows on `marinvch/homelab` (Constraint 5).
2. Add `.github/workflows/pi4-deadman.yml` to `feat/homelab-digest`, byte-identical to old `main`.
   Upstream has no file of that name, so no merge conflict.
3. Set the default branch to `feat/homelab-digest`.
4. `gh workflow run "pi4 dead-man's switch"` and confirm `refs/deadman/last-check` updates with
   `stale=false`. Then watch the next two **scheduled** runs, not just the manual one.
5. Keep old `main` as the branch `archive/2026-07-main`. Delete nothing.

Optional, separate "yes": rename `feat/homelab-digest` → `main` (GitHub's rename API keeps the default
setting). That touches the `cortex-sync` skill and memory, which name the branch.
**Risk:** medium — the dead-man is the only out-of-band alarm. **Rollback:** set the default back
to `main`; the file is still there.

### Step 7 — retire the old places (only after a clean week)

- `~/homelab` → `~/homelab.retired-<date>`; its root-cron entry is already gone (Step 5.8).
- Loose scripts in `~/` → `*.retired`; delete after 30 days, on a separate "yes".
- `~/claude-monitor`: code and `.bak` files → one archive tarball; `state/` and `logs/` stay as the
  runtime directory (optionally renamed to `~/.local/state/homelab`, which only needs `HOMELAB_RUNTIME`
  updated in two cron lines).
- GitHub `ops`, `brain`, `ops-backup-2026-09-22`: keep until everything has been stable for a month.

### Step 8 (optional) — rename `~/ai-os` → `~/homelab`

This is the moment the folder name matches the repo name. It's referenced from `~/.claude.json` (the
`ai-os` MCP server's `AI_OS_ROOT`), `~/.claude/settings.json`, the `cortex-sync` and `agent-team`
skills, and the user crontab (`cortex-cron.sh` ×2 plus Step 5's lines). Leave a symlink
`~/ai-os → ~/homelab` for one month. Only after Step 7, because `~/homelab` must be free first.

## Open decisions for the owner

1. Step 6: keep the branch name `feat/homelab-digest`, or rename it to `main`?
2. Step 8: rename the folder at all?
3. Netscan (Task 7): deploy it after the move, or leave it as code only?
4. ~~`mqtt-host-stats.sh` into `homelab/scripts/`?~~ **Yes** (2026-09-23), creds stay in `~/.cortex/`.

## Done when

- [ ] every cron line except `backup.sh` points into `~/ai-os/homelab/` or `~/ai-os/tools/`
- [ ] `homelab-drift.sh` reports 0 findings for 7 consecutive days
- [ ] no acked or chronic finding re-fired because of the move (compare `notify-*.log` before and after)
- [ ] `refs/heartbeat/pi4` advancing; dead-man scheduled runs green from the new default branch
- [ ] `grep -n 'refs/backup/brain' ~/ai-os/tools/server/cortex-cron.sh` → line present; `refs/backup/brain` updated after the next 06:00
- [ ] `homelab/tools/test/run.sh` and the Cortex test suites pass
