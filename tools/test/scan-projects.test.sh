# cortex-scan-projects.sh keeps work repos out of a personal vault — the employer firewall.
#
# The firewall is one `grep -qE` on each repo's path, and a false "no match" registers a work repo's
# name and path in a home vault. That line used to be `echo "$repo" | grep -qE` under the script's
# own pipefail, the pattern issue #433 was about; it takes a here-string now, and until this file
# nothing ran it at all. The script finds its vault from its own location, so the fixture copies
# it (and the lib it sources) into a throwaway vault rather than running it where it ships.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

CODE="$WORK/code"
mkdir -p "$CODE/vault/tools" "$CODE/vault/projects"
cp "$REPO_ROOT/tools/cortex-scan-projects.sh" "$REPO_ROOT/tools/_cortex-lib.sh" "$CODE/vault/tools/"
mkrepo "$CODE/mine/side-app"
mkrepo "$CODE/Work/job-api"
# A stub left by an earlier scan, before the repo moved under Work/: the firewall purges it.
printf 'stale\n' > "$CODE/vault/projects/job-api.md"

out="$(bash "$CODE/vault/tools/cortex-scan-projects.sh" "$CODE" 2>&1)"; rc=$?
assert_eq 0 "$rc" "the scan finishes"
assert_contains "$out" "1 work-firewalled" "and reports the work repo it skipped"
[ -f "$CODE/vault/projects/side-app.md" ] && _pass "a personal repo is registered" \
                                          || _fail "a personal repo is registered" "$out"
[ -e "$CODE/vault/projects/job-api.md" ] && _fail "a work repo's earlier stub is purged, not kept" \
                                         || _pass "a work repo's earlier stub is purged, not kept"
assert_not_contains "$(cat "$CODE/vault/projects/projects-map.md" 2>/dev/null)" "job-api" \
  "and the work repo is not named anywhere in the projects map"

# --- whose page a scan may write over or delete ----------------------------------------------------
#
# A page is found by the slug of a folder's name. The old rule kept a-z0-9 alone, so `Mixed Име` was
# `mixed`, another project's page, and a name in Cyrillic was the empty slug: projects/.md, where notes
# captured by an older Cortex are. `api` under Work/ and `api` at home are one slug too.

vault() { # name -> a vault with the scanner, and slug.js beside it as in a clone
  local v="$WORK/$1/vault"
  mkdir -p "$v/tools" "$v/projects" "$v/mcp/lib"
  cp "$REPO_ROOT/tools/cortex-scan-projects.sh" "$REPO_ROOT/tools/_cortex-lib.sh" "$v/tools/"
  cp "$REPO_ROOT/mcp/lib/slug.js" "$v/mcp/lib/"
  cp "$REPO_ROOT/mcp/package.json" "$v/mcp/"
}
exists() { if [ -e "$1" ]; then _pass "$2"; else _fail "$2" "missing: $1"; fi; }
gone() { if [ -e "$1" ]; then _fail "$2" "still there: $1"; else _pass "$2"; fi; }

vault names; C="$WORK/names"; P="$C/vault/projects"
mkrepo "$C/Work/Mixed Име"
mkrepo "$C/Work/Тайна"
mkrepo "$C/Лични Финанси"
printf 'my notes\n' > "$P/mixed.md"
printf 'old notes\n' > "$P/.md"
printf 'stale\n' > "$P/тайна.md"
out="$(bash "$C/vault/tools/cortex-scan-projects.sh" "$C" 2>&1)"
exists "$P/mixed.md" "a work repo named 'Mixed Име' does not take mixed.md with it"
exists "$P/.md" "a work repo named in Cyrillic does not take the nameless page with it"
gone "$P/тайна.md" "its own page is purged"
exists "$P/лични-финанси.md" "a personal repo named in Cyrillic gets the page the MCP server reads"
assert_contains "$(cat "$P/projects-map.md")" "[[лични-финанси]]" "and the projects map links it"

# Without node or without slug.js the name cannot be turned into the same file name, so it is skipped aloud.
vault nonode; C="$WORK/nonode"; P="$C/vault/projects"; rm -r "$C/vault/mcp"
mkrepo "$C/Work/Mixed Име"
mkrepo "$C/Лични Финанси"
mkrepo "$C/plain"
printf 'my notes\n' > "$P/mixed.md"
out="$(bash "$C/vault/tools/cortex-scan-projects.sh" "$C" 2>&1)"; rc=$?
assert_eq 0 "$rc" "a scan that cannot name a repo still finishes"
exists "$P/mixed.md" "and deletes nobody's page"
exists "$P/plain.md" "and registers the repos it can name"
assert_contains "$out" "Лични Финанси" "and names the repo it skipped"
assert_not_contains "$out" "Mixed" "but never a work repo"

vault twins; C="$WORK/twins"; P="$C/vault/projects"
mkrepo "$C/apps/api"
mkrepo "$C/work/api"
bash "$C/vault/tools/cortex-scan-projects.sh" "$C" >/dev/null 2>&1
exists "$P/api.md" "a work repo with a personal repo's name does not delete the personal page"

# A page from before this rule, for the same repo, under the old name.
vault moved; C="$WORK/moved"; P="$C/vault/projects"
mkrepo "$C/Mixed Име"
printf -- '---\nid: mixed\npath: %s\n---\n' "$C/Mixed Име" > "$P/mixed.md"
bash "$C/vault/tools/cortex-scan-projects.sh" "$C" >/dev/null 2>&1
exists "$P/mixed-име.md" "a mixed name gets its own page"
gone "$P/mixed.md" "and the page an older scan wrote for that repo is not left beside it"

# `capture` appends to the same file: a scan must not cost anybody a note.
vault notes; C="$WORK/notes"; P="$C/vault/projects"
mkrepo "$C/shop"; mkrepo "$C/Work/job"; mkrepo "$C/old"
GIT_COMMITTER_DATE='2020-01-01T00:00:00' git -C "$C/old" commit -q --amend --allow-empty --no-edit --date='2020-01-01T00:00:00'
bash "$C/vault/tools/cortex-scan-projects.sh" "$C" >/dev/null 2>&1
printf '\n- 2026-01-02 — keep this\n  and its second line\n' >> "$P/shop.md"
printf -- '---\ntype: brain-note\ncreated: 2026-01-02\n---\n\n- 2026-01-02 — job note\n' > "$P/job.md"
printf -- '---\ntype: brain-note\ncreated: 2026-01-02\n---\n\n- 2026-01-02 — old note\n' > "$P/old.md"
out="$(bash "$C/vault/tools/cortex-scan-projects.sh" "$C" 2>&1)"
bash "$C/vault/tools/cortex-scan-projects.sh" "$C" >/dev/null 2>&1
assert_contains "$(cat "$P/shop.md")" "keep this
  and its second line" "a note captured into a project's page survives a refresh"
assert_eq 1 "$(grep -c 'keep this' "$P/shop.md")" "once, however often the scan runs"
assert_contains "$(cat "$P/shop.md")" "Recent activity" "and the page is still refreshed"
assert_contains "$(cat "$P/old.md" 2>/dev/null)" "old note" "a dormant repo's page with a note in it is kept"
assert_contains "$(cat "$P/job.md" 2>/dev/null)" "job note" "and so is a work repo's"
assert_contains "$out" "projects/job.md" "which the scan names, because it does not belong in this vault"

# A page nobody but its owner wrote: no `path:` line, and text that is not a captured note.
vault byhand; C="$WORK/byhand"; P="$C/vault/projects"
mkrepo "$C/shop"; mkrepo "$C/quiet"
GIT_COMMITTER_DATE='2020-01-01T00:00:00' git -C "$C/quiet" commit -q --amend --allow-empty --no-edit --date='2020-01-01T00:00:00'
printf '# Shop\nWhy I started it.\n\n- 2026-01-02 — a captured note\n' > "$P/shop.md"
printf '# Quiet\nEverything I know about it.\n' > "$P/quiet.md"
cp "$P/shop.md" "$WORK/byhand/shop.before"
out="$(bash "$C/vault/tools/cortex-scan-projects.sh" "$C" 2>&1)"
assert_eq "$(cat "$WORK/byhand/shop.before")" "$(cat "$P/shop.md")" "a page written by hand is not written over"
assert_contains "$(cat "$P/quiet.md" 2>/dev/null)" "Everything I know" "nor deleted when its repo goes quiet"
assert_contains "$out" "projects/shop.md" "and the scan names the page it left alone"
assert_contains "$(cat "$P/projects-map.md")" "[[shop]]" "which the projects map still links"

# One repo, its path written two ways: the page is still its own.
vault twoways; C="$WORK/twoways"; P="$C/vault/projects"
mkrepo "$C/quiet"
GIT_COMMITTER_DATE='2020-01-01T00:00:00' git -C "$C/quiet" commit -q --amend --allow-empty --no-edit --date='2020-01-01T00:00:00'
printf -- '---\nid: quiet\npath: %s\n---\n# quiet\n' "$C/./quiet" > "$P/quiet.md"
bash "$C/vault/tools/cortex-scan-projects.sh" "$C" >/dev/null 2>&1
gone "$P/quiet.md" "a page naming its repo by another spelling of the path is that repo's page"
