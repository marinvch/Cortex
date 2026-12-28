#!/usr/bin/env bash
# Refuses shell commands that cannot be undone: a force push, `git reset --hard`, `git clean -f`, a
# recursive forced `rm` of /, ~, ., .., .git, a variable or a path outside the repo (a named build directory
# such as node_modules passes) or a relative path after a `cd` that may have left the repo, a recursive
# `Remove-Item` of the same targets, and the database and infrastructure resets of common stacks (`prisma
# migrate reset`, `terraform destroy`, `rails db:drop`, `manage.py flush`). `git rm` is git's subcommand and
# is not judged as `rm`. It runs before every Bash and PowerShell call, from the PreToolUse hook /setup-repo
# merged into .claude/settings.json when the developer said yes to it. While that hook is there, a /ship or
# /steward watch does not start in this repo: Claude Code starts none where a project hook could approve
# shell commands. Removing the hook entry undoes that.
#
# The deny rules beside it in settings.json stop the spelling Claude usually writes. They match the command
# text, so `git -C . push --force`, `/bin/rm -rf build` or `sh -c 'git push -f'` gets past them
# (https://code.claude.com/docs/en/permissions, "What a Bash rule doesn't match"). This script reads the
# whole command instead: every word in it, quotes and all, wherever the verb sits. So a command that only
# MENTIONS one of these actions, in an echo or a commit message, is refused too. That is the price of not
# parsing shell, and the message says how to go ahead.
#
# A block explains itself. Exit 2 refuses the call and sends stderr to Claude, so the reason and the way
# past it are in the message.
#
# Fail CLOSED. Claude Code treats any exit other than 2 as a non-blocking error, so input this script cannot
# read is refused rather than waved on. jq is preferred; without it the command is read with sed -E, which
# follows escaped quotes. A \u escape, or input that does not end like an object, is refused there, because
# sed cannot read the one and cannot tell what the other lost.
#
# Not covered: a script that runs one of these commands from a file Claude wrote first, a delete that walks
# the tree another way (`find . -delete`, `gci -Recurse | Remove-Item`), a delete made while the
# session's own directory is outside the repo from an earlier call, and a delete made without a delete
# command, such as .NET's `[IO.Directory]::Delete` or an encoded command. The sandbox is the boundary for
# those on macOS, Linux and WSL2. It does not run on native Windows, where a container, a VM or WSL2 is the
# boundary. On Windows this script needs Git Bash.
set -uo pipefail
# Bytes, not characters. macOS's tr and sed can stop at a byte that is not valid UTF-8 and drop the rest of
# the line, so a command holding one would be judged by its first half. [a-z] is also only a to z here.
export LC_ALL=C

refuse() {
  echo "guard-irreversible: $1" >&2
  echo "It cannot be undone, so Claude does not run it. If it is what you want, run it yourself in a terminal." >&2
  echo "To change what is refused, edit .claude/hooks/guard-irreversible.sh and the deny rules in .claude/settings.json." >&2
  exit 2
}

input=$(cat)
[ -n "$input" ] || refuse "the hook input was empty, so the command could not be read and is blocked."
if command -v jq >/dev/null 2>&1; then
  printf '%s' "$input" | jq -e 'type == "object"' >/dev/null 2>&1 \
    || refuse "the hook input is not a JSON object, so the command could not be read and is blocked."
  cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty | strings' 2>/dev/null)
  tool=$(printf '%s' "$input" | jq -r '.tool_name // empty | strings' 2>/dev/null)
else
  # The value of the last "command" key, escaped quotes included, then the JSON escapes undone.
  cmd=$(printf '%s' "$input" | tr '\n' ' ' \
    | sed -nE 's/.*"command"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' | head -n 1)
  # An escaped backslash first, parked on a byte no command holds (not \001, which bash 3.2 uses itself), so `\\n` stays a backslash and an n.
  cmd=${cmd//\\\\/$'\002'}
  cmd=${cmd//\\r/}
  cmd=${cmd//\\n/$'\n'}
  cmd=${cmd//\\t/ }
  cmd=${cmd//\\\"/\"}
  case "$cmd" in *\\u*) refuse "the command holds a \\u escape, which cannot be read without jq." ;; esac
  cmd=${cmd//$'\002'/\\}
  case "$(printf '%s' "$input" | tr -d ' \t\r\n')" in
    '{'*'}') ;;
    *) refuse "the hook input is cut short, so the command could not be read and is blocked." ;;
  esac
  case "$input" in
    *'"tool_name"'*'"PowerShell"'*) tool=PowerShell ;;
    *) tool=Bash ;;
  esac
fi
[ -n "$cmd" ] || refuse "could not read a command from the hook input, so it is blocked."
# A Windows jq ends its lines with CRLF, so a CRLF inside the command arrives with two CRs.
tool=${tool%$'\r'}
cmd=${cmd//$'\r\r\n'/$'\n'}
cmd=${cmd//$'\r\n'/$'\n'}
# A command carried over a line break is one command: a backslash does it in Bash, a backtick in PowerShell.
# Elsewhere in PowerShell a backtick escapes the next letter and is no part of the word.
if [ "$tool" = PowerShell ]; then cmd=${cmd//\`$'\n'/ }; cmd=${cmd//\`/}; else cmd=${cmd//\\$'\n'/}; fi

# A space in the repo's own path would cut that path in two, so inside a quoted or escaped mention of it the
# space becomes a byte no command holds. An unquoted mention is left alone: the shell cuts it there too.
root=${CLAUDE_PROJECT_DIR:-}
root=${root%/}
case "$root" in
  *' '*)
    # Each side is a variable: bash 3.2 keeps a backslash written in the replacement itself.
    joined=${root// /$'\003'}
    esc='\ '
    esc=${root// /$esc}
    for q in '"' "'"; do
      from=$q$root to=$q$joined
      cmd=${cmd//"$from"/$to}
    done
    cmd=${cmd//"$esc"/$joined}
    root=$joined
    ;;
esac

# On Linux `/work/App` and `/work/app` are two folders, so there a word keeps its case from its first slash
# on. Elsewhere, and for a drive-letter path, they are one. cmd's switches, as in `rd /S /Q`, start with a
# slash and are no path.
fold() { tr '[:upper:]' '[:lower:]'; }
case "${OSTYPE:-}:$root" in
  linux*:[A-Za-z]:*) ;;
  linux*) fold() { awk '{ i = index($0, "/"); if (i && $0 !~ /^\/\/?[A-Za-z](\/[A-Za-z])*$/) print tolower(substr($0, 1, i - 1)) substr($0, i); else print tolower($0) }'; } ;;
esac

# One word per line, lowercased once. Quotes, backslashes, brackets and backticks go, so
# `sh -c 'rm -rf x'`, `C:\Git\bin\git.exe` and `"$(git rev-parse --show-toplevel)"` are read as their
# words, and `${DIR}` or a `$(...)` inside an argument list does not cut it short. Only a line break,
# `;`, `&&`, `||`, `|` and `&` end a command, so a flag after `&&` belongs to the next one. Lowercase
# costs nothing: `-R` and `-r` both recurse, and every verb below is lowercase. One pipeline rather
# than a subshell per word, because a fork costs tens of milliseconds on Windows and this runs before
# every Bash call. Known gap: a separator inside quotes, as in `rm -r "a;b" -f`, splits the command.
words=$(printf '%s' "$cmd" | tr '\\\r\n' '/;;' | tr "\"'(){}\`" '       ' \
  | sed -E 's/(&&|\|\||[;&|])/ ; /g' | tr -s ' \t' '\n\n' | fold)

[ -n "$words" ] || refuse "the command could not be split into words, so it is blocked."

# A short-option cluster carrying letter $2: `-f`, `-rf`, `-xdf`. Never a long option.
has_short() {
  case "$1" in
    --*) return 1 ;;
    -*"$2"*) return 0 ;;
  esac
  return 1
}

# Into an array with a read loop: mapfile is bash 4, and macOS still ships 3.2.
w=()
while IFS= read -r line; do
  [ -n "$line" ] && w+=("$line")
done <<<"$words"
n=${#w[@]}

# The arguments of the command starting at $1, up to the next separator, in ARGS.
args_from() {
  ARGS=()
  local j=$1
  while [ "$j" -lt "$n" ] && [ "${w[$j]}" != ";" ]; do
    ARGS+=("${w[$j]}")
    j=$((j + 1))
  done
}

# The project directory in the words' own form — lowercase, forward slashes, `c:/x` as `/c/x` — so an
# absolute rm target can be placed inside or outside the repo. One fork, here, not one per target.
drive() { # c:/x -> /c/x
  case "$1" in
    [a-z]:/*) printf '/%s%s' "${1%%:*}" "${1#?:}" ;;
    *) printf '%s' "$1" ;;
  esac
}
project=$(printf '%s\n' "$root" | tr '\\' '/' | fold)
project=$(drive "${project%/}")

# Where a `cd` leaves the command: how many folders below the repo's root it is, and whether it may have left
# the repo. The directory it starts in is taken to be the root, so `cd ..` alone counts as leaving. A
# subshell's `cd` counts too, though it ends with the subshell: refusing one delete too many is the safe side.
depth=0 moved=0
step_through() { # walks a relative path, one part at a time
  local rest=$1/ part
  while [ -n "$rest" ]; do
    part=${rest%%/*}
    rest=${rest#*/}
    case "$part" in
      '' | .) ;;
      ..) depth=$((depth - 1)); [ "$depth" -lt 0 ] && moved=1 ;;
      *) depth=$((depth + 1)) ;;
    esac
  done
}
follow_cd() { # the arguments are in ARGS
  local a to= seen=0
  case " ${ARGS[*]-} " in
    ' $ git rev-parse --show-toplevel '*) depth=0 moved=0; return ;;
  esac
  for a in ${ARGS[@]+"${ARGS[@]}"}; do
    case "$a" in
      -) moved=1; return ;;
      -*:?*) a=${a#*:} ;;
      -*) continue ;;
    esac
    to=$a seen=1
    break
  done
  to=$(drive "$to")
  case "$to" in
    '$claude_project_dir' | '$env:claude_project_dir') depth=0 moved=0; return ;;
    '$claude_project_dir/'* | '$env:claude_project_dir/'*) to=${to#*/}; depth=0 moved=0 ;;
    /*)
      [ -n "$project" ] || { moved=1; return; }
      case "$to/" in
        "$project"/*) to=${to#"$project"}; depth=0 moved=0 ;;
        *) moved=1; return ;;
      esac
      ;;
  esac
  case "$to" in *'$'* | '~'*) moved=1; return ;; esac
  [ "$seen" = 1 ] || { moved=1; return; }
  step_through "$to"
}

# Why a recursive forced delete of this target cannot be allowed, or nothing. A named directory in
# the repo — node_modules, dist, build — is the everyday case and passes. What is refused is a target
# nobody deletes on purpose, one this script cannot place, and anything outside the repo.
rm_target_risk() {
  local t=$1 s=/ dd=//
  # Not targets: a stream sent to nothing, and a switch's value, as in `-Confirm:$false`.
  case "$t" in
    '$true' | '$false' | '$null' | /dev/null) return ;;
  esac
  t=${t%%>*}
  case "$t" in '' | [0-9]) return ;; esac
  # One spelling per place: `.git/*`, `./.git/` and `.git/.` all empty .git, and `repo/*` the repo.
  while :; do
    case "$t" in
      *//*) t=${t//$dd/$s} ;;
      ./?*) t=${t#./} ;;
      ?*/.) t=${t%.} ;;
      ?*/'*') t=${t%'*'} ;;
      ?*/) t=${t%/} ;;
      *) break ;;
    esac
  done
  case "$t" in
    *'$'*) echo "a variable could expand to anything, including / or the home directory." ; return ;;
    / | /'*' | '*' | '**' | . | '.*' | .. | '~' | '~/'* | [a-z]:) echo "that is the whole filesystem, the home directory or the repo." ; return ;;
    .git | '.git*' | */.git | */'.git*') echo "that is the repository's history." ; return ;;
    '~'*) echo "that is outside the repo, in the home directory." ; return ;;
    .. | ../* | */.. | */../*) echo "that steps out of the repo." ; return ;;
  esac
  local abs
  abs=$(drive "$t")
  case "$abs" in
    /*)
      if [ -z "$project" ]; then echo "an absolute path, and CLAUDE_PROJECT_DIR is not set to place it." ; return; fi
      case "$abs" in
        "$project" | "$project/.*") echo "that is the repo itself." ;;
        "$project"/*) ;;
        *) echo "that is outside the repo." ;;
      esac
      ;;
    *) [ "$moved" = 1 ] && echo "a \`cd\` before it may have left the repo, so this path cannot be placed. Give the full path." ;;
  esac
}

# PowerShell's Remove-Item under any of its names, and cmd's `rd /s`, whose arguments are in ARGS. The
# flags sit on either side of the target and by any prefix. -Force is not asked for: without it the
# files are gone just the same.
check_remove_item() {
  local a t why r=0 skip=0
  local list=()
  for a in ${ARGS[@]+"${ARGS[@]}"}; do
    # The value of a flag that takes one. A comma at its end carries it on: `-Exclude a, b`.
    if [ "$skip" = 1 ]; then
      case "$a" in *,) ;; *) skip=0 ;; esac
      continue
    fi
    case "$a" in
      -r*:*false) ;;
      -r*) r=1 ;;
      -in* | -ex* | -fi* | -ea | -er* | -ev | -st* | -cr*) case "$a" in *:*) ;; *) skip=1 ;; esac ;;
      -p*:?* | -l*:?*) list+=("${a#*:}") ;;
      -*) ;;
      # cmd's switches, which may be written together: `rd /s/q`.
      /[a-z] | //[a-z] | /[a-z]/[a-z] | //[a-z]/[a-z] | /[a-z]/[a-z]/[a-z] | //[a-z]/[a-z]/[a-z])
        case "$1:$a" in
          remove-item:* | ri:* | rm:*) list+=("$a") ;;
          */s | */s/*) r=1 ;;
        esac
        ;;
      *) list+=("$a") ;;
    esac
  done
  [ "$r" = 1 ] || return 0
  [ "${#list[@]}" -gt 0 ] || refuse "\`$1\` that recurses over whatever the pipeline hands it: this script cannot see what that is."
  for a in "${list[@]}"; do
    # `dist,.git` is a list of two targets.
    while [ -n "$a" ]; do
      t=${a%%,*}
      case "$a" in *,*) a=${a#*,} ;; *) a= ;; esac
      [ -n "$t" ] || continue
      case "$t" in
        # PowerShell's way to send every stream to nothing. In Bash the same `*` is every file here.
        '*>' | '*>$null') why= ;;
        get-location | gl | pwd) why="that is the directory it runs in." ;;
        [a-z][a-z]*:/*) why="that is on another PowerShell drive, such as the registry." ;;
        *) why=$(rm_target_risk "$t") ;;
      esac
      [ -n "$why" ] && refuse "\`$1\` with a recursive flag on $t: $why"
    done
  done
  return 0
}

i=0
seg_git=0
while [ "$i" -lt "$n" ]; do
  # A separator ends the command, and with it whether `git` came first in it.
  [ "${w[$i]}" = ";" ] && seg_git=0
  # The program a word names: its last path part, without .exe.
  p=${w[$i]##*/}
  p=${p%.exe}
  case "$p" in
    git)
      seg_git=1
      args_from $((i + 1))
      # The verb anywhere in the invocation, not at a computed position: `git -C "$(git rev-parse
      # --show-toplevel)" push --force` hides its subcommand from any parse of git's own options.
      push=0 reset=0 clean=0
      for a in ${ARGS[@]+"${ARGS[@]}"}; do
        case "$a" in
          push) push=1 ;;
          reset) reset=1 ;;
          clean) clean=1 ;;
        esac
      done
      # Long options by prefix, because git and GNU rm both take any unambiguous one: `--forc` is
      # `--force`, `--har` is `--hard`, `--rec` is `--recursive`.
      for a in ${ARGS[@]+"${ARGS[@]}"}; do
        if [ "$push" = 1 ]; then
          # `--forc` and longer: `--for` alone is ambiguous to git, and `--format` is not a force.
          case "$a" in
            --forc* | --mirr*) refuse "\`git push $a\` rewrites the remote's history." ;;
            +?*) refuse "\`git push ... $a\` force-pushes that ref (a leading + overrides the remote)." ;;
          esac
          has_short "$a" f && refuse "\`git push $a\` force-pushes and rewrites the remote's history."
        fi
        if [ "$reset" = 1 ]; then
          case "$a" in
            --ha*) refuse "\`git reset $a\` throws away uncommitted work." ;;
          esac
        fi
        if [ "$clean" = 1 ]; then
          case "$a" in
            --f*) refuse "\`git clean $a\` deletes untracked files, which git cannot bring back." ;;
          esac
          has_short "$a" f && refuse "\`git clean $a\` deletes untracked files, which git cannot bring back."
        fi
      done
      ;;
    rm)
      # `git rm` is git's subcommand: it removes files from the index, and git keeps the history.
      [ "$seg_git" = 1 ] && { i=$((i + 1)); continue; }
      args_from $((i + 1))
      # In PowerShell `rm` is Remove-Item; `-rec` is its flag and never GNU rm's.
      case "$tool: ${ARGS[*]-} " in
        PowerShell:* | *" -rec"*) check_remove_item rm; i=$((i + 1)); continue ;;
      esac
      r=0 f=0 opts=1
      targets=()
      for a in ${ARGS[@]+"${ARGS[@]}"}; do
        if [ "$opts" = 1 ]; then
          case "$a" in
            --) opts=0; continue ;;
            --r*) r=1; continue ;;
            --f*) f=1; continue ;;
            --*) continue ;;
            -?*)
              has_short "$a" r && r=1
              has_short "$a" f && f=1
              continue
              ;;
          esac
        fi
        targets+=("$a")
      done
      if [ "$r" = 1 ] && [ "$f" = 1 ]; then
        for t in ${targets[@]+"${targets[@]}"}; do
          why=$(rm_target_risk "$t")
          [ -n "$why" ] && refuse "\`rm\` with recursive and force flags on $t: $why"
        done
      fi
      ;;
    cd | chdir | pushd | set-location | push-location | sl)
      args_from $((i + 1))
      follow_cd
      ;;
    remove-item | ri | rd | rmdir | del | erase)
      args_from $((i + 1))
      check_remove_item "$p"
      ;;
    prisma)
      args_from $((i + 1))
      case " ${ARGS[*]-} " in
        *" migrate reset "*) refuse "\`prisma migrate reset\` drops the database and every row in it." ;;
        *" db push "*"--force-reset"*) refuse "\`prisma db push --force-reset\` drops the database and every row in it." ;;
      esac
      ;;
    terraform | tofu)
      args_from $((i + 1))
      case " ${ARGS[*]-} " in
        *" destroy "* | *" -destroy "* | *" --destroy "*) refuse "\`$p destroy\` tears down the infrastructure it manages." ;;
      esac
      ;;
    rails | rake)
      args_from $((i + 1))
      for a in ${ARGS[@]+"${ARGS[@]}"}; do
        case "$a" in
          db:drop* | db:reset* | db:purge* | db:schema:load* | db:migrate:reset*)
            refuse "\`$p $a\` drops or wipes the database." ;;
        esac
      done
      ;;
    manage.py | django-admin)
      args_from $((i + 1))
      for a in ${ARGS[@]+"${ARGS[@]}"}; do
        case "$a" in
          flush | reset_db) refuse "\`$p $a\` deletes every row in the database." ;;
        esac
      done
      ;;
  esac
  i=$((i + 1))
done
exit 0
