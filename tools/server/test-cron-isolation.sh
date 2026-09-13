#!/usr/bin/env bash
# test-cron-isolation.sh — proves the ritual still commits and pushes when
# health collection fails outright. This is the guarantee that protects the
# only working automatic backup on this machine.
# Run: bash tools/server/test-cron-isolation.sh
#
# cortex:no-root-guard — the one deletion here is `rm -rf "$ROOT"`, a mktemp -d this
# script created itself and never lets escape; no caller-supplied path is ever resolved.

HERE="$(cd "$(dirname "$0")" && pwd)"
PASS=0; FAIL=0
ROOT="$(mktemp -d)"

ok()   { PASS=$((PASS+1)); echo "  ok   $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL $1"; }

# A throwaway brain: a bare origin plus a clone, so pull and push both work.
git init -q --bare "$ROOT/origin.git"
git clone -q "$ROOT/origin.git" "$ROOT/brain" 2>/dev/null
cd "$ROOT/brain" || exit 1
git config user.email t@t; git config user.name t
git config push.default current
mkdir -p digests && echo seed > digests/.keep
git add digests/.keep && git commit -qm seed
git push -q -u origin HEAD 2>/dev/null

# Sabotage: a collector that fails hard, exactly as a wedged box would.
printf '#!/usr/bin/env bash\necho "boom" >&2\nexit 1\n' > "$ROOT/homelab-health.sh"

# Run the REAL cron script, with the broken collector sitting beside it.
cp "$HERE/cortex-cron.sh" "$ROOT/cortex-cron.sh"
BRAIN_DIR="$ROOT/brain" bash "$ROOT/cortex-cron.sh" --daily >"$ROOT/out" 2>&1
code=$?

today="$(date +%F)"
digest="$ROOT/brain/digests/$today.md"

[ "$code" = "0" ] && ok "ritual exits 0 despite collector failure" \
                  || { bad "ritual exited $code"; cat "$ROOT/out"; }

[ -f "$digest" ] && ok "digest was still written" || bad "no digest written"

git -C "$ROOT/brain" log --oneline -1 2>/dev/null | grep -q "Daily digest" \
  && ok "digest was still committed" || bad "digest not committed"

git -C "$ROOT/brain" status -sb 2>/dev/null | head -1 | grep -q "ahead" \
  && bad "commit was not pushed" || ok "digest was pushed to origin"

grep -q "health collection failed" "$digest" 2>/dev/null \
  && ok "the failure is recorded in the note" || bad "failure not recorded"

# The frontmatter must stay valid YAML even with no health fields: exactly
# two `---` fences and nothing malformed between them.
[ "$(grep -c '^---$' "$digest" 2>/dev/null)" = "2" ] \
  && ok "frontmatter still has exactly two fences" || bad "frontmatter fences broken"

# ── Regression: a RELATIVE invocation must still find the collector ─────
# cortex-cron.sh does `cd "$BRAIN_DIR"` early, so `dirname "$0"` computed
# after that cd resolves inside the brain instead of the tools dir. Cron
# happens to use an absolute path, which hid this bug once already.
git init -q --bare "$ROOT/origin2.git"
git clone -q "$ROOT/origin2.git" "$ROOT/brain2" 2>/dev/null
( cd "$ROOT/brain2" && git config user.email t@t && git config user.name t \
  && git config push.default current && mkdir -p digests && echo seed > digests/.keep \
  && git add digests/.keep && git commit -qm seed && git push -q -u origin HEAD ) 2>/dev/null

# A WORKING collector this time, invoked via a relative path from elsewhere.
mkdir -p "$ROOT/rel"
cp "$HERE/cortex-cron.sh" "$ROOT/rel/cortex-cron.sh"
printf '#!/usr/bin/env bash\necho "## Homelab"\necho "| ok | yes |"\nexit 0\n' \
  > "$ROOT/rel/homelab-health.sh"
( cd "$ROOT" && BRAIN_DIR="$ROOT/brain2" bash rel/cortex-cron.sh --daily ) >/dev/null 2>&1

grep -q "## Homelab" "$ROOT/brain2/digests/$today.md" 2>/dev/null \
  && ok "relative invocation still finds the collector" \
  || bad "relative invocation lost the collector"

cd /; rm -rf "$ROOT"
echo; echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
