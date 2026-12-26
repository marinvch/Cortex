# /set-profile's status command answers what Cortex itself would, from any folder.
#
# It imported ./core/profile.js relative to the current folder, so everyone but a contributor got
# ERR_MODULE_NOT_FOUND from the ritual that says what the firewall refuses. The skill also ships in
# the lead's role pack, where there is no plugin and no checkout, so the command may need neither.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

SKILL="$REPO_ROOT/skills/set-profile/SKILL.md"
cmd="$(tr -d '\r' < "$SKILL" | awk '/^## 1\./ { s = 1 } s && /^```/ { if (on) exit; on = 1; next } on')"
if [ -n "$cmd" ]; then _pass "the skill prints a status command"; else _fail "the skill prints a status command"; fi

mkdir -p "$WORK/elsewhere"
for want in "" home work lab WORK " lab "; do
  said="$(cd "$WORK/elsewhere" && export CORTEX_PROFILE="$want" && eval "$cmd" 2>&1)"
  real="$(cd "$REPO_ROOT" && CORTEX_PROFILE="$want" node --input-type=module -e \
    'import { resolveProfile } from "./core/profile.js"; const r = resolveProfile({ env: process.env }); console.log(r.profile + (r.source === "default" ? " (default)" : ""));')"
  assert_eq "$real" "$said" "CORTEX_PROFILE='$want' is reported as Cortex resolves it"
done

# Cortex refuses to start on a typo. Repeating it back would report a firewall that is not there.
said="$(cd "$WORK/elsewhere" && export CORTEX_PROFILE=works && eval "$cmd" 2>&1)"
assert_contains "$said" "not a profile" "a value Cortex refuses is not reported as the profile"
