# guard-irreversible.sh — the guards row's hook (#729): every spelling of an action that cannot be
# undone exits 2, and an ordinary command passes.
#
# A Bash deny rule matches the command as written, so `Bash(git push --force *)` does not stop
# `git -C . push --force` (core/claude-code.js, permission.bash.other-spelling-unmatched). This hook is
# what does, and only if it reads the command the way it will run. So each bypass form is run through
# the real script, with jq and without it, and the hook fails CLOSED like the Tester's fence: input it
# cannot read exits 2. Claude Code treats any other exit as a non-blocking error and lets the call
# through, so exit 2 is the only answer that refuses anything.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

SRC="$REPO_ROOT/templates/loop/guard-irreversible.sh"
G="$WORK/guard"
mkdir -p "$G"
cp "$SRC" "$G/hook-default.sh"
sed 's/if command -v jq >\/dev\/null 2>&1; then/if false; then/' "$SRC" > "$G/hook-nojq.sh"
assert_eq "" "$(diff "$G/hook-default.sh" "$G/hook-nojq.sh" >/dev/null && echo same)" "the no-jq copy really skips jq"

# The JSON Claude Code sends for a Bash call, with the command escaped as JSON escapes it.
bash_json() {
  local esc
  esc=$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | awk 'NR > 1 { printf "\\n" } { printf "%s", $0 }')
  printf '{"tool_name":"Bash","tool_input":{"command":"%s","description":"run it"}}' "$esc"
}
# guard_exit <mode> <raw-input>
guard_exit() { printf '%s' "$2" | bash "$G/hook-$1.sh" >/dev/null 2>&1; echo "$?"; }

refused=(
  'git push --force'
  'git push -f origin main'
  'git -C . push --force'
  'git -c push.default=current push -f'
  'git push origin +main'
  'git push origin +HEAD:main'
  'git push --force-with-lease=main:abc123'
  'git push -uf origin main'
  'git push --forc origin main'
  'git reset --har'
  'git clean --f'
  'rm --rec --forc .git'
  'git commit -m "x" && git push --force'
  'sh -c '"'"'git push -f'"'"''
  'git push origin ${BRANCH} --force'
  'git push origin "$(git branch --show-current)" --force'
  'git -C "$(git rev-parse --show-toplevel)" push --force'
  'C:\Program Files\Git\bin\git.exe push -f'
  'git reset --hard'
  'git reset --hard HEAD~3'
  'git clean -f'
  'git clean -fdx'
  'rm -rf /'
  'rm -fr ~'
  'rm -r -f .'
  'rm -Rf ..'
  'rm --recursive --force /*'
  'rm -r ${DIR} -f'
  '/bin/rm -rf /'
  'cd app && rm -rf $HOME'
  'bash -c "rm -rf ~/projects"'
  'rm -rf ../sibling'
  'rm -rf /tmp/elsewhere'
  'rm -rf -- *'
  'git status && rm -rf /'
  'npx prisma migrate reset --force'
  'terraform destroy -auto-approve'
  'terraform apply -destroy'
  'bin/rails db:drop'
  'python manage.py flush --no-input'
  # Everything in .git, or in the repo, is the same loss as the directory itself.
  'rm -rf .git/*'
  'rm -rf ./.git/.'
  'rm -rf .*'
  'rm -rf ./.'
  'rm -rf .//'
  'rm -rf ./*/'
  'rm -rf .>/dev/null'
  'rm -rf *>/dev/null'
  'rm -rf *>$null'
  "cmd //c 'rd /q/s .git'"
)
allowed=(
  'git push'
  'git push origin main'
  'git push -u origin feature-f'
  'git push --follow-tags'
  'git status'
  'git log --oneline | head -5'
  'git reset --soft HEAD~1'
  'git clean -n'
  'rm file.txt'
  'rm -f file.txt'
  'rm -r build'
  'rm -rf node_modules'
  'rm -rf ./dist build coverage'
  'cd app && rm -rf node_modules'
  'git rm -rf build'
  'git rm -r --cached -f secrets.txt'
  'git log --format=%h -5'
  'git push --follow-tags origin main'
  'ls -la 2>&1'
  'npx prisma migrate dev'
  'terraform plan'
  'python manage.py migrate'
  'rm -rf dist/*'
  'rm -rf ./.cache/'
  'rm -rf dist > /dev/null 2>&1'
)

for mode in default nojq; do
  for c in "${refused[@]}"; do
    assert_eq "2" "$(guard_exit "$mode" "$(bash_json "$c")")" "guard ($mode): refuses: $c"
  done
  for c in "${allowed[@]}"; do
    assert_eq "0" "$(guard_exit "$mode" "$(bash_json "$c")")" "guard ($mode): allows: $c"
  done
  # A line break ends one command and starts the next.
  assert_eq "2" "$(guard_exit "$mode" "$(bash_json "$(printf 'git status\ngit push -f')")")" "guard ($mode): a force push on the second line"
  assert_eq "0" "$(guard_exit "$mode" "$(bash_json "$(printf 'git push origin main\necho -f')")")" "guard ($mode): a flag on the next line belongs to the next command"

  # Fail closed on every input the guard cannot read.
  assert_eq "2" "$(guard_exit "$mode" '')" "guard ($mode): empty input is refused"
  assert_eq "2" "$(guard_exit "$mode" '{"tool_input":{"command":')" "guard ($mode): input that is not JSON is refused"
  assert_eq "2" "$(guard_exit "$mode" '{"tool_name":"Bash","tool_input":{}}')" "guard ($mode): no command at all is refused"
  assert_eq "2" "$(guard_exit "$mode" '{"tool_name":"Bash","tool_input":{"command":42}}')" "guard ($mode): a command that is not a string is refused"
done

# The PowerShell tool sends the same fields. Remove-Item is `rm`, `ri`, `del`, `rd` and `rmdir` there, takes
# its flags on either side of the target and by any prefix, and deletes for good without -Force too.
ps_json() { bash_json "$1" | sed 's/"tool_name":"Bash"/"tool_name":"PowerShell"/'; }
ps_refused=(
  'git push --force'
  '& git.exe push -f origin main'
  'git push origin "+main"'
  'git reset --hard'
  'git clean -fdx'
  'Remove-Item -Recurse -Force .git'
  'Remove-Item .git -Recurse -Force'
  'remove-item -Path .\.git -Force -Recurse'
  'Remove-Item -LiteralPath:.git -Recurse'
  'Remove-Item -Recurse .'
  'Remove-Item ..\ -r -fo'
  'Remove-Item -Rec -Fo ~'
  'Remove-Item -Recurse -Force $HOME'
  'Remove-Item -Recurse -Force $env:USERPROFILE'
  'Remove-Item -Recurse -Force C:\'
  'Remove-Item -Recurse -Force C:'
  'Remove-Item -Recurse -Force *'
  'Remove-Item -Recurse -Force .\*'
  'Remove-Item -Recurse -Force dist,.git'
  'Remove-Item (Get-Location) -Recurse -Force'
  'ri -r -fo .git'
  'rm -r -fo ..'
  'rm -Recurse .git'
  'rmdir .git -Recurse'
  'del -Recurse ~'
  'cmd /c rd /s /q .git'
  'cmd /c rmdir /S /Q C:\'
  'Get-ChildItem . | Remove-Item -Recurse -Force'
  'if ($x) { Remove-Item -Recurse -Force .git }'
  'npx prisma migrate reset --force'
  'terraform destroy -auto-approve'
  'git push --fo`rce'
  'Remove-Item .git\* -Recurse -Force'
  'Remove-Item .\.git\* -Recurse -Force'
  'Remove-Item .\.\ -Recurse -Force'
  'Remove-Item . -Recurse -Force -Confirm:$false'
  'Remove-Item .git -Recurse -Force 2>$null'
  'Remove-Item -Recurse -ErrorAction SilentlyContinue -Force .git'
  'cmd /c "rd /s/q .git"'
  'cmd /c "del /f/s/q *"'
  'Remove-Item HKCU:\Software\Example -Recurse'
)
ps_allowed=(
  'git push origin main'
  'git status; Get-ChildItem -Force'
  'Remove-Item notes.txt'
  'Remove-Item -Force notes.txt'
  'Remove-Item -Recurse -Force node_modules'
  'Remove-Item .\dist -Recurse -Force -ErrorAction SilentlyContinue'
  'Remove-Item -Recurse -Force dist, build'
  'rm -r -fo node_modules'
  'cmd /c rd /s /q dist'
  'Get-ChildItem -Recurse -Filter *.log | Remove-Item'
  'npm test'
  # A switch's value and a stream sent to nothing are not targets, nor is what -Exclude lists.
  'Remove-Item dist -Recurse -Force -Confirm:$false'
  'Remove-Item dist -Recurse -Force:$true'
  'Remove-Item dist -Recurse -Force 2>$null'
  'Remove-Item dist -Recurse -Force *>$null'
  'Remove-Item dist -Recurse -Force *> $null'
  'Remove-Item -Recurse dist -Exclude keep, .git'
  'cmd /c "rd /s/q dist"'
)
for mode in default nojq; do
  for c in "${ps_refused[@]}"; do
    assert_eq "2" "$(guard_exit "$mode" "$(ps_json "$c")")" "guard ($mode, PowerShell): refuses: $c"
  done
  for c in "${ps_allowed[@]}"; do
    assert_eq "0" "$(guard_exit "$mode" "$(ps_json "$c")")" "guard ($mode, PowerShell): allows: $c"
  done
  # A command carried over a line break is one command, in each shell's own way of writing it.
  assert_eq "2" "$(guard_exit "$mode" "$(bash_json "$(printf 'git push \\\n  --force')")")" "guard ($mode): a flag after a Bash line continuation"
  assert_eq "2" "$(guard_exit "$mode" "$(ps_json "$(printf 'Remove-Item .git `\n  -Recurse -Force')")")" "guard ($mode): a flag after a PowerShell line continuation"
  # A Windows jq doubles the CR of a CRLF inside the command.
  assert_eq "2" "$(guard_exit "$mode" '{"tool_name":"PowerShell","tool_input":{"command":"git push origin main `\r\n  --force"}}')" "guard ($mode): a PowerShell continuation over CRLF"
  assert_eq "2" "$(guard_exit "$mode" '{"tool_name":"Bash","tool_input":{"command":"git push \\\r\n  --force"}}')" "guard ($mode): a Bash continuation over CRLF"
done
# A Bash call may use Remove-Item only through pwsh, and `rmdir build` there is not a tree delete.
assert_eq "2" "$(guard_exit default "$(bash_json 'pwsh -c "Remove-Item -Recurse -Force .git"')")" "guard: Remove-Item handed to pwsh from Bash"
assert_eq "0" "$(guard_exit default "$(bash_json 'rmdir build')")" "guard: a plain rmdir passes"

msg="$(bash_json 'git -C . push --force' | bash "$G/hook-default.sh" 2>&1 >/dev/null)"
assert_contains "$msg" "git push --force" "guard: the block names what it refused"
assert_contains "$msg" "rewrites the remote's history" "guard: and why"
assert_contains "$msg" "run it yourself" "guard: and the way past it"

# An absolute rm target is placed against the project directory: inside it passes, outside or the
# repo itself is refused, and Windows spellings of both sides compare equal.
in_proj() { printf '%s' "$(bash_json "$2")" | CLAUDE_PROJECT_DIR="$1" bash "$G/hook-default.sh" >/dev/null 2>&1; echo "$?"; }
assert_eq "0" "$(in_proj /work/app 'rm -rf /work/app/dist')" "guard: an absolute path inside the repo may be deleted"
assert_eq "2" "$(in_proj /work/app 'rm -rf /work/app')" "guard: the repo itself may not"
assert_eq "2" "$(in_proj /work/app 'rm -rf /work/app/*')" "guard: nor everything in it"
assert_eq "2" "$(in_proj /work/app 'rm -rf /work/app/./')" "guard: nor the repo spelled with a trailing dot"
assert_eq "0" "$(in_proj /work/app 'rm -rf /work/app/dist/*')" "guard: everything in a build directory may go"
assert_eq "2" "$(in_proj /work/app 'rm -rf /work/other/dist')" "guard: nor a path beside it"
assert_eq "0" "$(in_proj 'C:\Work\App' 'rm -rf /c/work/app/build')" "guard: a drive-letter project and a /c/ path compare equal"
assert_eq "2" "$(in_proj '' 'rm -rf /work/app/dist')" "guard: with no project directory, an absolute path cannot be placed"
# A relative target is inside the repo only while the command still is (#778).
for mode in default nojq; do
  at() { printf '%s' "$(bash_json "$1")" | CLAUDE_PROJECT_DIR=/work/app bash "$G/hook-$mode.sh" >/dev/null 2>&1; echo "$?"; }
  for c in 'cd / && rm -rf home' 'cd .. && rm -rf other' 'cd && rm -rf x' 'cd ~ && rm -rf x' 'cd - && rm -rf x' 'cd "$DIR" && rm -rf x' \
    'pushd /tmp; rm -rf x' 'cd /work/other && rm -rf dist' 'cd src/../.. && rm -rf app' 'cd /tmp && cd x && rm -rf y' "sh -c 'cd / && rm -rf home'" \
    'cd -P / && rm -rf home' 'cd /work/app-old && rm -rf dist' 'cd /work/app/.. && rm -rf app'; do
    assert_eq "2" "$(at "$c")" "guard ($mode): refuses after leaving the repo: $c"
  done
  for c in 'cd src && rm -rf dist' 'cd packages/web && npm ci && cd ../.. && rm -rf dist' 'cd /work/app && rm -rf dist' 'cd /work/app/src && rm -rf dist' \
    'cd "$CLAUDE_PROJECT_DIR" && rm -rf dist' 'cd "$CLAUDE_PROJECT_DIR/src" && rm -rf dist' 'cd "$(git rev-parse --show-toplevel)" && rm -rf dist' 'cd /tmp && ls' \
    'cd /tmp && rm -rf /work/app/dist' 'cd /tmp; cd /work/app; rm -rf dist' 'cd / && rm -f x'; do
    assert_eq "0" "$(at "$c")" "guard ($mode): allows: $c"
  done
done
ps_at() { printf '%s' "$(ps_json "$1")" | CLAUDE_PROJECT_DIR='C:\Work\App' bash "$G/hook-default.sh" >/dev/null 2>&1; echo "$?"; }
assert_eq "2" "$(ps_at 'Set-Location C:\; Remove-Item -Recurse -Force Users')" "guard (PowerShell): refuses after Set-Location out of the repo"
assert_eq "2" "$(ps_at 'Set-Location -Path:C:\; Remove-Item -Recurse -Force Users')" "guard (PowerShell): and with -Path:"
assert_eq "0" "$(ps_at 'Set-Location C:\Work\App\src; Remove-Item -Recurse -Force dist')" "guard (PowerShell): allows inside the repo"

# Letter case tells two folders apart on Linux, and one folder nowhere else. bash keeps an OSTYPE it is given.
on() { printf '%s' "$(bash_json "$3")" | OSTYPE="$1" CLAUDE_PROJECT_DIR="$2" bash "$G/hook-default.sh" >/dev/null 2>&1; echo "$?"; }
assert_eq "2" "$(on linux-gnu /work/app 'rm -rf /work/APP/x')" "guard: on Linux another letter case is another folder"
assert_eq "0" "$(on linux-gnu /work/App 'rm -rf /work/App/dist')" "guard: on Linux the repo's own spelling passes"
assert_eq "2" "$(on linux-gnu /work/App 'cd /work/app && rm -rf dist')" "guard: on Linux a cd is compared the same way"
assert_eq "0" "$(on msys /work/app 'rm -rf /work/APP/x')" "guard: on Windows it is the same folder"
assert_eq "2" "$(on linux-gnu /work/app 'cmd /c rd /S /Q .git')" "guard: cmd's switches are read in any case on Linux too"
assert_eq "2" "$(on linux-gnu /work/app 'GIT push --force')" "guard: a verb is read in any case on Linux too"

# A repo whose path has a space in it.
for mode in default nojq; do
  sp() { printf '%s' "$(bash_json "$1")" | CLAUDE_PROJECT_DIR='/work/my app' bash "$G/hook-$mode.sh" >/dev/null 2>&1; echo "$?"; }
  for c in 'rm -rf "/work/my app/build"' "rm -rf '/work/my app/build'" 'rm -rf /work/my\ app/build' 'cd "/work/my app/src" && rm -rf dist'; do
    assert_eq "0" "$(sp "$c")" "guard ($mode): a space in the repo's path: allows $c"
  done
  for c in 'rm -rf "/work/my app"' 'rm -rf /work/my app/build' 'rm -rf "/work/my other/build"' 'rm -rf "/work/my app/../x"'; do
    assert_eq "2" "$(sp "$c")" "guard ($mode): a space in the repo's path: refuses $c"
  done
done

# What sed cannot read without jq is refused, not guessed.
assert_eq "2" "$(guard_exit nojq '{"tool_name":"Bash","tool_input":{"command":"git push \u002d\u002dforce"}}')" "guard (nojq): a \\u escape is refused"
assert_eq "2" "$(guard_exit nojq '{"tool_name":"Bash","tool_input":{"command":"ls"')" "guard (nojq): input cut short is refused"
assert_eq "0" "$(guard_exit nojq "$(bash_json 'printf "a\u0041"')")" "guard (nojq): a backslash and a u in the command itself pass"

rmsg="$(bash_json 'rm -rf ~' | bash "$G/hook-default.sh" 2>&1 >/dev/null)"
assert_contains "$rmsg" "home directory" "guard: an rm block names why the target is refused"

# bash 3.2 (macOS) has no mapfile, and reads "${arr[@]}" of an empty array as unset under `set -u`
# and dies with exit 1 — which lets the call through. This bash cannot reproduce that, so the guard
# is on the form.
for s in "$REPO_ROOT"/templates/loop/*.sh "$REPO_ROOT"/templates/team/*.sh; do
  assert_eq "" "$(grep -nE "^[^#]*(\\$'\\\\001'|declare -A|readarray|[$][{][A-Za-z_]+(,,|\\^\\^)|sed -i|grep -[a-zA-Z]*P|readlink -f)" "$s")" "${s##*/}: nothing bash 3.2 or macOS's own tools lack"
done
# macOS's tr drops what follows an invalid byte in a UTF-8 locale, so the script sets its own.
assert_contains "$(grep -n '^export LC_ALL=C' "$SRC")" "LC_ALL=C" "guard: it reads bytes, so an invalid one cannot hide the rest of a command"
if grep -qE '^[^#]*\bmapfile\b' "$SRC"; then
  _fail "guard: no mapfile, which bash 3.2 lacks" "read the words with a while-read loop"
else
  _pass "guard: no mapfile, which bash 3.2 lacks"
fi
if grep -qE '(^|[^+])"\$\{(ARGS|w|rest|targets)\[@\]\}"' "$SRC"; then
  _fail "guard: every array loop survives an empty array on bash 3.2" 'use ${arr[@]+"${arr[@]}"}'
else
  _pass "guard: every array loop survives an empty array on bash 3.2"
fi

# The command the settings block runs, run as Claude Code runs it (`sh -c`), with the script stamped
# where the block says. `|| exit 2` is what makes a missing or crashing script block.
cmd="$(sed -n 's/^ *"command": "\(.*\)",\{0,1\}$/\1/p' "$REPO_ROOT/templates/loop/settings.guards.json" | sed 's/\\"/"/g')"
assert_contains "$cmd" '.claude/hooks/guard-irreversible.sh' "settings.guards.json: the hook runs the stamped guard"
P="$G/proj"
mkdir -p "$P/.claude/hooks"
cp "$SRC" "$P/.claude/hooks/guard-irreversible.sh"
set_exit() { printf '%s' "$2" | CLAUDE_PROJECT_DIR="$1" sh -c "$cmd" >/dev/null 2>&1; echo "$?"; }
assert_eq "0" "$(set_exit "$P" "$(bash_json 'git push origin main')")" "settings.guards.json: the command lets a plain push through"
assert_eq "2" "$(set_exit "$P" "$(bash_json 'git -C . push --force')")" "settings.guards.json: the command blocks a force push in another spelling"
rm "$P/.claude/hooks/guard-irreversible.sh"
assert_eq "2" "$(set_exit "$P" "$(bash_json 'git status')")" "settings.guards.json: with the script missing, every Bash call is blocked"
