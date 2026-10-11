#!/usr/bin/env bash
# offsite-sync-main.sh — keep `main` on the offsite mirror equal to what this Pi runs.
#
# Why this exists: all work is committed on feat/homelab-digest, but GitHub's front
# page shows `main`. Until 2026-10-11 nothing moved `main`, so the mirror looked three
# months stale while the working branch was pushed daily.
#
# What it does: pushes the committed HEAD to the working branch and to `main`.
# Fast-forward only — no force. If `main` ever gains a commit this tree lacks, the
# push is refused and logged, and a person sorts it out. Uncommitted changes are
# never touched or pushed.
#
# `main` must keep .github/workflows/pi4-deadman.yml: its schedule only runs from the
# default branch. It lives in this tree since the 11.10 merge, so a plain push keeps it.
#
# Cron: 44 6,18 * * *  bash /home/casaos/ai-os/homelab/scripts/offsite-sync-main.sh
set -uo pipefail

REPO="${OFFSITE_SYNC_REPO:-/home/casaos/ai-os}"
REMOTE="${OFFSITE_SYNC_REMOTE:-offsite}"
BRANCH="${OFFSITE_SYNC_BRANCH:-feat/homelab-digest}"
TARGET="${OFFSITE_SYNC_TARGET:-main}"

log(){ logger -t offsite-sync-main -- "$*" 2>/dev/null || true; echo "$*"; }

cd "$REPO" 2>/dev/null || { log "няма репо $REPO"; exit 0; }

# Само от работния клон: по време на ръчна работа на друг клон не пипаме main.
CUR="$(git branch --show-current 2>/dev/null)"
if [ "$CUR" != "$BRANCH" ]; then
  log "пропускам — текущият клон е '${CUR:-?}', не $BRANCH"
  exit 0
fi

# Недовършен merge/rebase: HEAD още е старият commit, но по-добре да изчакаме.
GITDIR="$(git rev-parse --git-dir 2>/dev/null)" || exit 0
if [ -e "$GITDIR/MERGE_HEAD" ] || [ -d "$GITDIR/rebase-merge" ] || [ -d "$GITDIR/rebase-apply" ]; then
  log "пропускам — има недовършен merge или rebase"
  exit 0
fi

if [ ! -f .github/workflows/pi4-deadman.yml ]; then
  log "ОТКАЗ — pi4-deadman.yml липсва в дървото; push към $TARGET би спрял dead-man проверката"
  exit 1
fi

HEAD_SHA="$(git rev-parse --short HEAD)"
if OUT="$(git push -q "$REMOTE" "HEAD:refs/heads/$BRANCH" "HEAD:refs/heads/$TARGET" 2>&1)"; then
  log "$BRANCH и $TARGET са на $HEAD_SHA"
else
  log "push не мина ($HEAD_SHA): $(printf '%s' "$OUT" | tail -1)"
  exit 1
fi
