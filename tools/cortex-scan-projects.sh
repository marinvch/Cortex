#!/usr/bin/env bash
# cortex-scan-projects.sh — register + auto-refresh the vault's knowledge of your code projects.
#
# Walks a code root (default: the parent of the vault, or $1), finds every git repo, and writes a
# metadata + last-commit stub to projects/<slug>.md — then wires them all into a Projects MOC so
# they're connected in the graph. Re-run any time (or on a schedule) to auto-update from the latest
# commit. Metadata + git log only — never opens source files (privacy firewall).
#
# Usage: bash tools/cortex-scan-projects.sh [CODE_ROOT]
#
# cortex:no-root-guard — every deletion is in drop_page(): "$VAULT/projects/$slug.md", where $slug comes
# from slugify() or slug_ascii(), which cannot emit `/`, `.` or `..`, and is never empty. There is no
# caller-supplied path to resolve, and $VAULT is taken from this script's own location.
set -uo pipefail

LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_cortex-lib.sh"
# shellcheck source=/dev/null
. "$LIB" || { echo "cortex: cannot load $LIB" >&2; exit 1; }

VAULT="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="${1:-$(cd "$VAULT/.." && pwd)}"          # default: the folder containing the vault
# A vault parked in a "personal" subfolder is a hint that the sibling folder is the whole code tree,
# so scan one level up instead of only the personal half. Named generically on purpose: this file is
# public, and a worked example using someone's real directory layout discloses their machine.
case "$ROOT" in */Personal|*/personal) ROOT="$(cd "$ROOT/.." && pwd)";; esac
TODAY="$(cortex_today)"
mkdir -p "$VAULT/projects"

# slugify() comes from _cortex-lib.sh. The local copy this replaced deleted non-alphanumerics
# instead of collapsing them to `-`, so `my.app` slugged to `myapp` here and `my-app` everywhere
# else — which made the firewall purge below delete a filename no writer ever produced.

# Repos with no commit in this many days are collapsed into a Projects Map row instead of
# getting their own stub page. Override: DORMANT_DAYS=365 bash tools/cortex-scan-projects.sh
DORMANT_DAYS="${DORMANT_DAYS:-180}"
NOW_EPOCH="$(cortex_epoch)"

# ── Employer firewall (AGENTS.md) ──────────────────────────────────────────
# A personal vault never registers work repos — not even name/path metadata.
# Override the folder list with: WORK_DIRS='Work|Employer|ClientX'
WORK_DIRS="${WORK_DIRS:-Work|work|Employer|employer|Clients|clients}"

SEEN=$'\n'    # slugs, one a line: macOS ships bash 3.2, which has no associative arrays
UNNAMED=""; KEPT=""; BYHAND=""
MOC_PERSONAL=""; MOC_BRAIN=""; MOC_OTHER=""; MOC_DORMANT=""; COUNT=0; SKIP=0; DORMANT=0; WORKSKIP=0

# ── Whose page is it? ──────────────────────────────────────────────────────
# projects/<slug>.md is shared with `capture`, which appends the user's notes to it, and with any other
# repo whose folder has the same name. So a page is looked at before it is written over or deleted.

# The notes in a page: from the first line `capture` wrote to the end, since a note can run over lines.
captured_notes() {
  awk '/^- [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] — / { on = 1 } on' "$1" 2>/dev/null
}

# by_hand <page> — the user wrote this page: no `path:` line, which every page Cortex registers has, and
# text above the first captured note. A page `capture` made holds nothing but notes, and may be filled in.
by_hand() {
  [ -f "$1" ] && ! grep -q '^path: ' "$1" && awk '
    NR == 1 && /^---/ { fm = 1; next }
    fm { if (/^---/) fm = 0; next }
    /^- [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] — / { exit }
    /[^[:space:]]/ { text = 1; exit }
    END { exit !text }' "$1"
}

is_work() { grep -qE "/($WORK_DIRS)/" <<<"$1"; }

# drop_page <repo> <slug> — delete the page an earlier scan wrote for <repo>. Left alone: the page of
# another repo that is still there and may have one, and a page holding notes, which is reported.
drop_page() {
  local repo="$1" slug="$2" page owner
  [ -n "$slug" ] || return 0        # projects/.md is nobody's: every nameless project once shared it
  page="$VAULT/projects/$slug.md"
  [ -f "$page" ] || return 0
  owner="$(sed -n 's/^path: //p' "$page" | head -1 | tr -d '\r')"
  if [ -n "$owner" ] && ! [ "$owner" -ef "$repo" ] && [ -e "$owner/.git" ] && ! is_work "$owner"; then return 0; fi
  if [ -n "$(captured_notes "$page")" ]; then KEPT="$KEPT projects/$slug.md"; return 0; fi
  # A work repo's page goes whoever wrote it: the firewall is about what it names.
  if ! is_work "$repo" && by_hand "$page"; then BYHAND="$BYHAND projects/$slug.md"; return 0; fi
  rm -f "$page"
}

detect_stack() {
  local repo="$1" fw="" lang="app"
  if [ -f "$repo/package.json" ]; then
    local dep; dep="$(cat "$repo/package.json")"
    case "$dep" in
      *'"next"'*) fw="Next.js";; *'"react-native"'*) fw="React Native";;
      *'"expo"'*) fw="Expo";; *'"@remix-run'*) fw="Remix";;
      *'"vue"'*) fw="Vue";; *'"svelte"'*) fw="Svelte";;
      *'"express"'*) fw="Express";; *'"react"'*) fw="React";; *) fw="Node";;
    esac
    { [ -f "$repo/tsconfig.json" ] || case "$dep" in *'"typescript"'*) true;; *) false;; esac; } && lang="TypeScript" || lang="JavaScript"
  elif [ -f "$repo/pubspec.yaml" ]; then fw="Flutter"; lang="Dart"
  elif [ -f "$repo/requirements.txt" ] || [ -f "$repo/pyproject.toml" ]; then fw="Python"; lang="Python"
  elif [ -f "$repo/go.mod" ]; then fw="Go"; lang="Go"
  else fw="—"; lang="—"; fi
  echo "$fw · $lang"
}

while IFS= read -r gitdir; do
  repo="$(dirname "$gitdir")"
  # skip the vault itself and the Flutter SDK clone
  [ "$repo" = "$VAULT" ] && continue
  url="$(git -C "$repo" remote get-url origin 2>/dev/null || echo '')"
  case "$url" in *flutter/flutter*) SKIP=$((SKIP+1)); continue;; esac
  name="$(basename "$repo")"; slug="$(slugify "$name")"
  # A name with other letters in it was once filed under what was left of it: `Mixed Име` as `mixed`.
  # That page is this repo's only when it says so.
  old="$(slug_ascii "$name")"
  if [ -n "$old" ] && [ "$old" != "$slug" ] && grep -qxF "path: $repo" "$VAULT/projects/$old.md" 2>/dev/null; then
    drop_page "$repo" "$old"
  fi
  if is_work "$repo"; then
    SKIP=$((SKIP+1)); WORKSKIP=$((WORKSKIP+1))
    drop_page "$repo" "$slug"   # purge any prior registration
    continue
  fi
  if [ -z "$slug" ]; then UNNAMED="$UNNAMED$name"$'\n'; SKIP=$((SKIP+1)); continue; fi
  case "$SEEN" in *$'\n'"$slug"$'\n'*) SKIP=$((SKIP+1)); continue;; esac   # dedup by slug (first wins)
  SEEN="$SEEN$slug"$'\n'
  [ -z "$url" ] && url="—"
  brain="no"; { [ -f "$repo/AGENTS.md" ] || [ -d "$repo/.claude/skills/plan-feature" ]; } && brain="yes"
  stack="$(detect_stack "$repo")"
  recent="$(git -C "$repo" log -5 --format='- %ad `%h` %s' --date=short 2>/dev/null | cut -c1-100)"
  last1="$(git -C "$repo" log -1 --format='%ad · %s' --date=short 2>/dev/null | cut -c1-70)"
  tags="[project, codebase]"; [ "$brain" = "yes" ] && tags="[project, codebase, brain]"

  # ── Dormancy gate ────────────────────────────────────────────────────────
  # A repo untouched for DORMANT_DAYS gets a ROW in the Projects Map, not a page of its own.
  # Empty stub pages are pure graph noise: one node + one edge, zero knowledge. Rows keep the
  # metadata discoverable at a fraction of the cost. Reactivate simply by committing to the repo.
  lastepoch="$(git -C "$repo" log -1 --format='%at' 2>/dev/null || echo 0)"
  age_days=$(( ( NOW_EPOCH - ${lastepoch:-0} ) / 86400 ))
  if [ "${lastepoch:-0}" -gt 0 ] && [ "$age_days" -gt "$DORMANT_DAYS" ]; then
    MOC_DORMANT="$MOC_DORMANT| $name | $stack | ${last1%% ·*} | ${age_days}d | \`$repo\` |"$'\n'
    drop_page "$repo" "$slug"      # collapse a previously-generated stub
    DORMANT=$((DORMANT+1)); continue
  fi

  if by_hand "$VAULT/projects/$slug.md"; then
    BYHAND="$BYHAND projects/$slug.md"
  else
  notes="$(captured_notes "$VAULT/projects/$slug.md")"
  cat > "$VAULT/projects/$slug.md" <<EOF
---
id: $slug
title: $name
type: project
status: active
domain: personal
stack: $stack
path: $repo
created: $TODAY
updated: $TODAY
last_compiled: $TODAY
tags: $tags
---
# $name

- **Local path:** \`$repo\`
- **Repo:** $url
- **Stack:** $stack
- **Codebase brain:** $brain
- **Last commit:** $last1

## Recent activity (auto — refreshed from last commits)
$recent

_Auto-managed by \`tools/cortex-scan-projects.sh\` — re-run to update from the latest commit._

## Outcome / notes
_Auto-generated stub — regenerated on each refresh, except the notes \`capture\` adds below. Keep durable per-project knowledge in the repo's own \`AGENTS.md\`, or \`capture\` it into the vault._

Part of [[projects-map]].
EOF
  if [ -n "$notes" ]; then printf '\n%s\n' "$notes" >> "$VAULT/projects/$slug.md"; fi
  fi

  line="- [[$slug]] — $stack — _${last1}_"
  if [ "$brain" = "yes" ]; then MOC_BRAIN="$MOC_BRAIN$line"$'\n'
  elif case "$repo" in */Personal/*) true;; *) false;; esac; then MOC_PERSONAL="$MOC_PERSONAL$line"$'\n'
  else MOC_OTHER="$MOC_OTHER$line"$'\n'; fi
  COUNT=$((COUNT+1))
done < <(find "$ROOT" -maxdepth 3 -type d -name .git -not -path '*/node_modules/*' 2>/dev/null | sort)

# Projects Map of Content — connects every project stub into the graph
cat > "$VAULT/projects/projects-map.md" <<EOF
---
id: projects-map
title: Projects Map
type: hub
created: $TODAY
updated: $TODAY
last_compiled: $TODAY
tags: [moc, projects]
---
# 🗂️ Projects Map

## Executive Context
Every personal code project Cortex tracks, auto-registered from \`$ROOT\` (metadata + git log only —
never source). Active repos get a page; repos dormant >${DORMANT_DAYS}d are rows here instead.

## High-Density Knowledge
- Refresh with \`bash tools/cortex-scan-projects.sh\`. Tune with \`DORMANT_DAYS=365\`.
- Active: $COUNT · Dormant: $DORMANT · Skipped (vault/SDK/dups): $SKIP.
- Work repos are **never** registered here — see the employer firewall in \`AGENTS.md\`.

## With a codebase brain
$MOC_BRAIN
## Personal projects
$MOC_PERSONAL
## Other
$MOC_OTHER
## Dormant (>${DORMANT_DAYS}d — collapsed, no page)

| Project | Stack | Last commit | Age | Path |
|---|---|---|---|---|
$MOC_DORMANT
> Commit to any of these and the next scan restores its page automatically.

## Downstream Connections
- [[home]] · [[about-business]] — what these projects are for
EOF

# Link the MOC from home.md so it's reachable (append once)
if [ -f "$VAULT/home.md" ] && ! grep -q '\[\[projects-map\]\]' "$VAULT/home.md" 2>/dev/null; then
  printf '\n## Projects\n- [[projects-map]] — all code projects Cortex knows (auto-registered).\n' >> "$VAULT/home.md"
fi

echo "✓ registered/refreshed $COUNT project(s), $DORMANT dormant (rows only), skipped $SKIP (vault/SDK/dups${WORKSKIP:+, $WORKSKIP work-firewalled}) from $ROOT"
echo "  → projects/*.md + projects/projects-map.md (linked from home.md)"
if [ -n "$UNNAMED" ]; then
  echo "  ! not registered, because a name like these needs node and Cortex's mcp/ beside tools/ to become a file name:"
  printf '%s' "$UNNAMED" | sed 's/^/      /'
fi
if [ -n "$KEPT" ]; then
  echo "  ! kept, because you captured notes there; move or delete them yourself:$KEPT"
fi
if [ -n "$BYHAND" ]; then
  echo "  ! left as you wrote it, so not refreshed:$BYHAND"
fi
