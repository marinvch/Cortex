#!/usr/bin/env bash
# Shared Cortex helpers, sourced by the vault-root tools (cortex.sh, cortex-rm.sh,
# cortex-scan-projects.sh). cortex-init.sh deliberately does NOT source this — it is a standalone
# installer with zero runtime deps — so it keeps its own copy of the slug rule, pinned by
# mcp/test/slug-parity.test.js.
#
# cortex:no-root-guard — this file DEFINES resolve_in_root and cannot route through itself. Its
# one deletion is the mktemp scratch file knowledge_files() created a few lines earlier; no
# caller-supplied path reaches it.

# The ASCII half of the Cortex slug rule: lowercase, every run of non-alphanumerics becomes one `-`,
# and leading/trailing `-` are trimmed. Older versions gave it to every name, losing its other letters.
slug_ascii(){ printf '%s' "$1" | LC_ALL=C tr 'A-Z' 'a-z' | LC_ALL=C sed -E 's/[^a-z0-9]+/-/g; s/^-+|-+$//g'; }

# is_ascii <name> — no byte of it is above 0x7f.
is_ascii(){ [ -z "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\177')" ]; }

# slugify <name> — the file a project is called by, the same one mcp/lib/slug.js names, or NOTHING.
#
# An ASCII name with a letter or digit in it is answered here. Any other name is slug.js's own answer:
# folding Cyrillic and hashing a dropped symbol are not things tr can do. With no node, or no mcp/
# beside this folder (a vault can hold a copy of tools/ alone), it prints nothing, and a caller must
# skip the name aloud. A guess was the old behaviour, and it deleted another project's page.
#
# The name goes in on stdin, because Git Bash re-encodes an argument. The answer is checked before it is
# printed: callers put it in a path they delete, so nothing but a letter, a digit, `-` or a non-ASCII
# byte may come out. mcp/test/slug-parity.test.js pins it to slug.js over both kinds of name.
slugify(){
  local s js
  s="$(slug_ascii "$1")"
  if [ -n "$s" ] && is_ascii "$1"; then printf '%s' "$s"; return 0; fi
  js="$(cd "$(dirname "${BASH_SOURCE[0]}")/../mcp/lib" 2>/dev/null && pwd)/slug.js"
  if [ ! -f "$js" ] || ! command -v node >/dev/null 2>&1; then return 0; fi
  s="$(printf '%s' "$1" | node -e '
    const { pathToFileURL } = require("node:url");
    const name = require("node:fs").readFileSync(0, "utf8");
    import(pathToFileURL(process.argv[1]).href).then((m) => process.stdout.write(m.slugify(name)), () => {});
  ' "$js" 2>/dev/null)"
  if [ -z "$(printf '%s' "$s" | LC_ALL=C tr -d 'a-z0-9\200-\377-')" ]; then printf '%s' "$s"; fi
}

# A note id is a slug of a filename with a trailing `.md` dropped first, so `Note.MD`, `note.md`
# and a bare `[[note]]` wikilink all resolve to the same graph node. The viewer emits an identical
# slug() into the generated HTML, and mcp/lib/slug.js holds the reference noteId(); the parity test
# pins all three.
#
# It differs from slugify() in one way: every byte of a non-ASCII character is kept (#745). The old
# rule kept only [a-z0-9], so `първа.md` got an empty id and the navigator dropped the note without
# a word. The rule is bytewise and runs in the C locale, so it gives the same id under any locale and
# any tr or sed: ASCII is lowercased and every run of ASCII that is not [a-z0-9] becomes one `-`;
# bytes 0x80-0xff pass through untouched. The browser's twin keeps every code point from U+0080 up,
# which is the same set of characters. Only ASCII is case-folded, on both sides, so `Първа` and
# `първа` are two ids: a shell in the C locale cannot fold Cyrillic, and an id that folds in the page
# but not here would draw a link the graph calls dead. For an ASCII name it equals slugify().
note_id(){ printf '%s' "$1" | LC_ALL=C tr 'A-Z' 'a-z' | LC_ALL=C sed -e 's/\.md$//' \
  | LC_ALL=C tr -cs 'a-z0-9\200-\377' '-' | LC_ALL=C sed -e 's/^-*//' -e 's/-*$//'; }

# The wall clock, taken in one place — the shell counterpart of core/date.js.
#
# Local time, deliberately. A note is filed under the day the person filing it is living in, which
# is what core/date.js stamp() answers and what mcp/server.js got wrong by asking UTC: at 01:00 in
# UTC+3 those are two different days, and a capture landed in yesterday's daily note.
#
# No `|| echo <literal>` fallback. The two that were here wrote `created: 2026-07-01` into project
# frontmatter and set an epoch of 0 that made age_days go negative, so every dormant repo read as
# active. Both are plausible wrong values a reader cannot spot, where a hard failure is one they
# cannot miss. There is no system Cortex runs on without `date`.
#
# cortex-init.sh and tools/server/cortex-cron.sh cannot source this file — the first is a
# zero-dependency installer (see the header above), the second lands on a server beside only
# server-setup.sh — so they keep their own copy, pinned by tools/test/date-parity.test.sh. Same
# arrangement as slugify(), and for the same reason.
cortex_today(){ date +%Y-%m-%d || { echo "cortex: cannot read the date" >&2; return 1; }; }
cortex_timestamp(){ date +%Y%m%d-%H%M%S || { echo "cortex: cannot read the date" >&2; return 1; }; }
cortex_epoch(){ date +%s || { echo "cortex: cannot read the date" >&2; return 1; }; }

# cortex_root — echo the root the environment names, or return 1 when it names none.
#
# The shell counterpart of rootFromEnv() in core/paths.js, and the one place this half puts the two
# names in order. CORTEX_ROOT is the name to set. AI_OS_ROOT is what an install made before #552
# carries and is still read, with no warning and no removal date. CORTEX_ROOT wins when both are
# set; when they name different paths that is said once, on stderr, so the line never becomes part
# of the path a caller captures. An empty or blank value is an unset one, so an empty CORTEX_ROOT
# does not shadow a set AI_OS_ROOT.
#
# It never guesses and never checks the disk: a caller that gets 1 stops, and a root that is set
# and wrong is the caller's error to report, not a reason to try the other name.
#
# tools/server/cortex-cron.sh cannot source this file and carries a copy of this function, held
# identical by tools/test/cortex-root.test.sh. Change one, change both.
cortex_root(){
  local new="${CORTEX_ROOT:-}" old="${AI_OS_ROOT:-}"
  new="${new#"${new%%[![:space:]]*}"}"; new="${new%"${new##*[![:space:]]}"}"
  old="${old#"${old%%[![:space:]]*}"}"; old="${old%"${old##*[![:space:]]}"}"
  if [ -n "$new" ]; then
    if [ -n "$old" ] && [ "$old" != "$new" ]; then
      echo "cortex: CORTEX_ROOT and AI_OS_ROOT are both set and differ. Using CORTEX_ROOT ($new); AI_OS_ROOT ($old) is ignored." >&2
    fi
    printf '%s\n' "$new"
    return 0
  fi
  [ -n "$old" ] || return 1
  printf '%s\n' "$old"
}

# resolve_in_root <root> <path> — echo the absolute path, or exit non-zero if it escapes <root>.
#
# The shell counterpart of core/paths.js. ADR 0007 made mcp/lib/vault.js the only door onto a vault
# root because a caller-supplied path can escape it; the bash tools kept a bare `$(pwd)` and would
# happily archive a file they were never pointed at. This lives here, not in cortex-rm.sh, so the
# next destructive tool inherits it instead of re-deriving it — "five modules had to remember" is
# the exact failure ADR 0007 was written about.
#
# No `realpath`: it is not present on macOS by default. `cd` + `pwd -P` is POSIX and resolves
# symlinks, which a string-prefix comparison does not — `<root>/link/x` where `link` points outside
# passes any prefix check and is still an escape.
#
# What the walk up steps over is checked on the way, because the folder it ends at says nothing about
# it. A `..` left behind a missing folder climbs once that folder exists. A link to a target that does
# not exist is not a missing folder: a write through it lands at the target. Both are refused, the first
# even where core/paths.js would work out that it stays inside. A dangling link as the LAST segment
# passes, since removing it removes the link; a tool that CREATES a file must test for one itself.
resolve_in_root(){
  local root="$1" rel="$2" rroot parent base cand rparent abs
  rroot="$(cd "$root" 2>/dev/null && pwd -P)" || return 1
  case "$rel" in
    /*) cand="$rel" ;;
    *)  cand="$rroot/$rel" ;;
  esac
  # Walk up to the deepest ancestor that exists, so a target that does not exist yet still resolves
  # — the guard runs before a create, not only before a read.
  parent="$(dirname "$cand")"; base="$(basename "$cand")"
  while [ ! -d "$parent" ] && [ "$parent" != "/" ] && [ "$parent" != "." ]; do
    [ -L "$parent" ] && return 1
    base="$(basename "$parent")/$base"
    parent="$(dirname "$parent")"
  done
  case "/$base/" in */../*) return 1 ;; esac
  rparent="$(cd "$parent" 2>/dev/null && pwd -P)" || return 1
  abs="$rparent/$base"
  case "$abs" in
    "$rroot"|"$rroot"/*) printf '%s\n' "$abs" ;;
    *) return 1 ;;
  esac
}

# knowledge_files <root> lists the real knowledge notes — everything NOT matched by
# <root>/.cortexignore. This is the single source of truth for "what is noise".
knowledge_files(){
  local root="${1:-.}"
  ( cd "$root" 2>/dev/null || return
    local pf; pf="$(mktemp)"
    if [ -f .cortexignore ]; then
      while IFS= read -r pat; do
        pat="${pat%%#*}"; pat="$(printf '%s' "$pat" | sed -e 's/[[:space:]]*$//' -e 's/^[[:space:]]*//')"
        [ -z "$pat" ] && continue
        case "$pat" in
          */)    d="$(printf '%s' "${pat%/}" | sed 's/\./\\./g')"; printf '(^|/)%s/\n' "$d" >> "$pf" ;;
          *\**)  g="$(printf '%s' "$pat" | sed -e 's/\./\\./g' -e 's@\*@[^/]*@g')"; printf '(^|/)%s$\n' "$g" >> "$pf" ;;
          *)     n="$(printf '%s' "$pat" | sed 's/\./\\./g')"; printf '(^|/)%s$\n' "$n" >> "$pf" ;;
        esac
      done < .cortexignore
    fi
    find . -type f -name '*.md' 2>/dev/null | sed 's#^\./##' \
      | { if [ -s "$pf" ]; then grep -vEf "$pf"; else cat; fi; } | LC_ALL=C sort
    rm -f "$pf" )
}
