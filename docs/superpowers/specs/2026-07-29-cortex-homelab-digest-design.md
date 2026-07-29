---
type: spec
date: 2026-07-29
status: approved
tags: [cortex, homelab, cadence]
---

# Cortex: make the daily digest a real homelab health record

## Problem

Cortex is installed, its rituals run correctly, and it is empty.

- `context/` contains only `.gitkeep` — `/onboard` was never run.
- `daily/`, `notes/`, `projects/`, `areas/`, `inbox/` contain only `README.md` / `.gitkeep`.
- `home.md` is byte-identical to `home.example.md`.
- `team/cortex/` holds 7 auto-generated files, each exactly 10 lines.

Every digest the cron has produced since 2026-07-25 reads:

```markdown
## Files changed (last: 24 hours ago)
- (nothing changed)
```

The plumbing works flawlessly: `cortex-cron.sh` fires at 06:00, commits, and pushes to
`~/git/cortex-brain.git`. It is a machine faithfully filing reports about an empty room.

Meanwhile the knowledge that *does* exist — 23 entries covering the RAID mirror divergence, the
Home Assistant shutdown grace period, the USB-hub freeze, the memory limits — lives in Claude
Code's auto-memory at `~/.claude/projects/-home-casaos/memory/`, a separate system with no
structure, no graph, and (since restic broke on 2026-07-11) no working offsite backup.

Two brains: one with all the content and no rituals, one with all the rituals and no content.

## Decisions

Four decisions were taken during design, each recorded with its rejected alternatives.

**1. Cortex's purpose is the homelab brain**, not a general personal second brain. The homelab
content already exists, which makes the loop provable rather than aspirational. Rejected: the full
PARA vision — it depends on daily manual feeding, which is precisely what has not happened.

**2. Auto-memory stays the index; cortex becomes the archive.** Auto-memory loads into every
session for free and must stay one-line-per-entry — that is a hard design ceiling. Depth lives in
cortex, linked from the pointer. Rejected: making cortex the single source (costs an MCP
round-trip every session and fails when the server is down), and one-way sync (creates two copies
that drift).

**3. Notes ride the existing team-brain path.** Verified in `mcp/lib/`: `recall` walks the entire
vault root and `team/` is absent from `.cortexignore`, so `team/` is fully searchable;
`capture(root, {team})` writes to `team/<slug>/projects/<slug>/<date>-<id>.md` **and commits and
pushes**. The backed-up, searchable, auto-committing path already exists and ran successfully at
06:00 today. Rejected: vault-native `areas/homelab/` (semantically tidier, but has no auto-commit
and would require rebuilding push machinery that already works) and a dedicated collector service
(three new moving parts on a machine that hard-locks every ~19 hours).

**4. Scope is narrowed to the digest plus one seed note.** The 23-entry migration is explicitly
deferred. The digest is the only piece that produces *new* information rather than relocating
existing information, and it is also the cheapest and lowest-risk. If cortex goes unread for two
weeks, the cost was about an hour and the health record remains independently useful.

## Non-goals

- Migrating the 23 auto-memory entries. Deferred pending evidence the loop is used.
- Alerting. `healthcheck.sh` owns alerting and does it well; duplicating that logic would create
  two things to keep in sync and a second source of false alarms. This is a **record**, not a
  monitor.
- Running `/onboard`, populating PARA folders, or personalising `home.md`.
- Any change to Docker, RAID, networking, or `healthcheck.sh`.

## Architecture

One new file, one small edit. No new cron entry, no new service, no `sudo`.

```
tools/server/homelab-health.sh   [NEW]   emits a markdown block to stdout; nothing else
tools/server/cortex-cron.sh      [EDIT]  splices that block into the digest (~3 lines)
```

`homelab-health.sh` is a pure function: no arguments, no state, no writes, no network. It reads the
system and prints markdown to stdout. It can therefore be run by hand to see exactly what the
digest will say, and tested without touching cron, git, or the brain.

`cortex-cron.sh` keeps its existing responsibility — pull, gather, write, commit, push — and gains
no knowledge of what health *means*. It splices in an opaque block.

Separation is load-bearing, not stylistic: `cortex-cron.sh` performs the only working automatic
backup on this machine, so every line added to it is risk to that backup. Out-of-process
collection means a bug in health collection cannot corrupt the ritual.

`tools/` is listed in `.cortexignore`, so neither script enters the knowledge graph.

### Privileges

Verified on 2026-07-29: group `adm` grants journal reads, `docker` grants `docker ps`, `video`
grants `vcgencmd`, and `/sys/block/md0/md/mismatch_cnt` is world-readable.
**The cron job requires no `sudo`.**

One exception, found during implementation: `/sys/module/brcmfmac/parameters/roamoff` is mode
`0400 root:root` and is *not* readable unprivileged — the original check had read it via `sudo`
and the result was generalised too far. Rather than grant the cron job privileges for a single
value, the collector falls back to `/etc/modprobe.d/99-brcmfmac-roamoff.conf` (world-readable) and
labels the result `1 (cfg)` so a reader can tell the configured value from the running one. The two
can only diverge across a reboot, which the `unclean_boot` field already records.

## Collected signals

Seven signals, each answering a question that has actually been asked on this machine this month.

| Signal | Source | Question it answers |
|---|---|---|
| Uptime + clean/unclean boot | `journalctl --list-boots` | "did it freeze again?" — the roamoff verdict |
| `brcmf`/SDIO error count (24h) | `journalctl -k` | WiFi firmware degrading before it wedges |
| `roamoff` value | `/sys/module/brcmfmac/parameters/roamoff` | the mitigation is still applied |
| RAID state + `mismatch_cnt` | `/proc/mdstat`, `/sys/block/md0/md/` | silent-corruption early warning |
| Containers up | `docker ps -q` | the 23 → 22 drift that otherwise goes unnoticed |
| Temp + `throttled` | `vcgencmd measure_temp`, `get_throttled` | thermal budget on a passively-cooled box |
| Disk free, `/` and RAID | `df` | SD card filling |

Rendered as a plain markdown table under a `## Homelab` heading, placed above the existing file
change list — greppable, diffable, and readable in a git log a year from now.

Digest frontmatter gains three YAML fields: `mismatch_cnt`, `unclean_boot`, `brcmf_errors`. A later
question such as "how many unclean boots in August?" becomes one `grep` over `digests/*.md` instead
of a fresh investigation.

Baseline captured at design time: `mismatch_cnt=0`, RAID `[UU]`, `throttled=0x0`, 56.0 °C,
23 containers up.

## Failure isolation

`cortex-cron.sh` runs under `set -euo pipefail`. Any command that fails kills the whole script,
including the concluding `git commit` and `git push`. That is harmless today, when the script runs
only git commands. Once it touches `vcgencmd`, `docker`, and `journalctl` on a box that hard-locks
and drops its USB bus, a single non-zero exit would silently kill the only automatic backup — and
the symptom would be *no digest at all*, indistinguishable from cron not running.

The collector is therefore invoked exactly one way:

```bash
health="$(bash "$(dirname "$0")/homelab-health.sh" 2>/dev/null || echo '- (health collection failed)')"
```

Three guarantees in one line: `|| echo` absorbs any non-zero exit, `2>/dev/null` keeps stderr out
of the note, and command substitution cannot abort the parent. **The ritual commits and pushes
whether or not health collection succeeded.**

Within the collector, the same discipline per probe: every probe is `cmd 2>/dev/null || echo n/a`.
If `vcgencmd` disappears, that row reads `n/a` and the other six still report. Degraded beats
absent — a digest missing only the temperature is still evidence.

The collector deliberately does **not** set `-e`: partial data is the desired outcome, not an error.

## Testing

The collector is a pure stdout function, so the tests are real and fast:

1. `bash tools/server/homelab-health.sh` — inspect the emitted block directly.
2. `BRAIN_DIR=~/ai-os/team/cortex bash tools/server/cortex-cron.sh --daily` — full dry run.
3. Degraded path: run with `PATH` stripped of `vcgencmd`; confirm the row reads `n/a`, the other
   six signals still render, and the script exits 0.
4. Confirm the committed result with `git show` in `team/cortex` — verify the digest content, not
   merely that the script exited successfully.

## Seed note

One note, written through the existing capture path so it lands in
`team/cortex/projects/homelab/` and inherits the automatic commit and push:

**`2026-07-29 — WiFi firmware wedge; roamoff=1 mitigation`**

Contents: the `-110` / `sdpcm_shared` signature and its roughly 45-minute warning window; why
`feature_disable` was the fatal option on this driver build (absent from
`/sys/module/brcmfmac/parameters/`, and an unknown module parameter makes `brcmfmac` refuse to
load, stranding a WiFi-only box) and `roamoff` the viable one; the loop-proof rollback guard and
why its `[ -f ]` check prevents a reboot loop; the post-reboot verification; and the open question
with its deadline.

The open question is the point of the exercise: **baseline is 10 unclean reboots in 8 days; a clean
run past 2026-08-08 means the mitigation worked.** That is a falsifiable claim with a date, which
the daily digest then answers on its own.

Auto-memory receives a one-line pointer to this note, not a copy.

## Risks

- **Cron regression.** Mitigated by the failure isolation above and by dry-running before the
  next 06:00 firing.
- **Another unread system.** Accepted deliberately, and bounded: roughly one hour of work, with
  the health record useful even if no cortex note is ever opened. Reviewed after two weeks.
- **Repository fragility.** `/home/casaos/ai-os` holds 494 commits of a codebase that upstream
  force-pushed out of existence on 2026-07-27, and it has no offsite backup. This work only adds
  files. `git pull`, `git reset --hard origin/master`, and `git clean -fd` remain forbidden in
  this repository; `team/` is untracked and `git clean -fd` would delete the live brain.

## Success criteria

1. `bash tools/server/homelab-health.sh` prints all seven signals from live system state.
2. The 06:00 digest on 2026-07-30 contains a populated `## Homelab` section and the three new
   frontmatter fields.
3. The commit-and-push step still succeeds when health collection is forced to fail.
4. The seed note exists in `team/cortex/projects/homelab/`, is returned by `recall`, and is
   pushed to `cortex-brain.git`.
5. On 2026-08-08, the unclean-boot count is answerable by grepping `digests/*.md` alone.
