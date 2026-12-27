# tools/cortex-plugin-build.mjs — does the slim plugin hold what an install needs, and nothing it does not?
#
# The plugin's source is the whole repository, so an install copies the tests, the evals and a
# changelog over 256 KiB. The build assembles only what runs. The risk is the reverse: a file left out
# that a ritual reads only on a user's machine. So the claims here are about the built folder itself —
# its limits, that every path the skills, agents and server name is in it, and that the server and the
# CLIs run from it with this checkout out of reach.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

TOOL="$REPO_ROOT/tools/cortex-plugin-build.mjs"
cd "$WORK" || exit 1

out="$(node "$TOOL" --out slim 2>&1)"; rc=$?
assert_eq "0" "$rc" "the build exits 0"
assert_contains "$out" "slim" "and says where it wrote"

# --- the limits the plugin directory holds a plugin for (claude.com/docs/plugins/pre-submission-checklist)
count="$(find slim -type f | wc -l | tr -d ' ')"
[ "$count" -lt 512 ] && [ "$count" -gt 100 ] && _pass "it holds under 512 files ($count)" || _fail "it holds under 512 files" "$count"
assert_eq "" "$(find slim -type f -size +262143c)" "no file is 256 KiB or more"
assert_eq "" "$(find slim -type l)" "and there is no symbolic link"
assert_eq "" "$(find slim -type d \( -name test -o -name evals -o -name .git -o -name .github -o -name node_modules \))" "no test, eval or CI folder is in it"
assert_eq "no" "$([ -e slim/CLAUDE.md ] && echo yes || echo no)" "nor the root CLAUDE.md, which an installed plugin never loads"

# --- every path that is named is there -------------------------------------------------------------------
# Read independently of the tool's own check, so a hole in that check does not hide one here.
missing="$(node -e '
  const fs = require("fs"), path = require("path");
  const [slim, repo] = process.argv.slice(1);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(d + "/" + e.name) : [d + "/" + e.name]);
  const bad = [], seen = { root: 0, link: 0, js: 0 };
  for (const f of walk(slim)) {
    const rel = f.slice(slim.length + 1);
    if (!/\.(md|json|m?js|sh|yml)$/.test(rel)) continue;
    const text = fs.readFileSync(f, "utf8");
    const need = (p, kind) => { seen[kind]++; if (!fs.existsSync(path.join(slim, p))) bad.push(rel + " -> " + p); };
    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]*\w)/g)) if (/^(skills|agents|templates|references|\.claude-plugin)\//.test(rel)) need(m[1], "root");
    if (/^(skills|agents|references)\/.*\.md$/.test(rel)) for (const m of text.matchAll(/\]\(([^)\s#:<{$]+)(?:#[^)]*)?\)/g)) {
      const p = path.posix.join(path.posix.dirname(rel), m[1]);
      if (!p.startsWith("..") && fs.existsSync(path.join(repo, p))) need(p, "link");
    }
    if (/\.m?js$/.test(rel)) for (const m of text.matchAll(/^\s*(?:import|export)\b[^;"]*?from "(\.[^"]+)"|\bimport\("(\.[^"]+)"\)|new URL\("(\.\.?\/[^"]+)", import\.meta\.url\)/gm)) need(path.posix.join(path.posix.dirname(rel), m[1] ?? m[2] ?? m[3]), "js");
  }
  if (seen.root < 50 || seen.link < 20 || seen.js < 100) bad.push("the scan found too little to mean anything: " + JSON.stringify(seen));
  process.stdout.write(bad.join("\n"));
' slim "$REPO_ROOT")"
assert_eq "" "$missing" "every path the skills, agents, templates and code name exists in the build"

# README and docs/ are read by a person: a link to a file that stayed behind goes to the release.
readme="$(cat slim/README.md)"
assert_contains "$readme" "/blob/v$(tr -d '\r\n' < "$REPO_ROOT/VERSION")/CHANGELOG.md" "a README link to a file left out points at the release"
assert_contains "$readme" "](docs/reference/install.md)" "and a link to one that shipped is left alone"

# --- it runs, from the build alone -----------------------------------------------------------------------
proj="$WORK/proj"
mkrepo "$proj"
printf '{ "name": "p", "scripts": { "test": "node --test" } }\n' > "$proj/package.json"
printf 'import { b } from "./b.js";\nexport const a = b;\n' > "$proj/a.js"
printf 'export const b = 1;\n' > "$proj/b.js"
( cd "$proj" || exit 1; git add -A && git commit -qm init ) || exit 1

rpc='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
answer="$(cd "$proj" && printf '%s\n' "$rpc" | env -u AI_OS_ROOT CORTEX_ROOT="$proj/.cortex" node "$WORK/slim/mcp/server.js" 2>&1)"
assert_contains "$answer" '"recall_memory"' "the MCP server starts from the build and lists its tools"
assert_eq "0" "$(cd "$proj" && node "$WORK/slim/index/cortex-index.mjs" . >/dev/null 2>&1; echo $?)" "the indexer runs"
assert_eq "0" "$(cd "$proj" && node "$WORK/slim/index/cortex-findings.mjs" . >/dev/null 2>&1; echo $?)" "the findings report runs"
assert_eq "0" "$(cd "$proj" && node "$WORK/slim/index/cortex-loop.mjs" . >/dev/null 2>&1; echo $?)" "the loop runs"
assert_eq "0" "$(cd "$proj" && node "$WORK/slim/tools/cortex-preflight.mjs" >/dev/null 2>&1; echo $?)" "preflight runs"
assert_eq "0" "$(node slim/mcp/cortex.js setup-plugins --status --plugins-dir "$WORK" >/dev/null 2>&1; echo $?)" "the plugin bundle's status runs"

# A stamped CI workflow clones the release and compares its code with this digest (ADR 0028). A build
# that dropped or changed one file under core/ or index/ would stamp a digest no clone can match.
digest() { node --input-type=module -e 'import { pathToFileURL } from "node:url"; const m = await import(pathToFileURL(process.argv[1] + "/index/lib/cortex-digest.mjs").href); process.stdout.write(m.cortexDigest());' "$1"; }
assert_eq "$(digest "$REPO_ROOT")" "$(digest "$WORK/slim")" "the build's code digest is the repository's, so a workflow it stamps verifies"

# --- reproducible -------------------------------------------------------------------------------------------
node "$TOOL" --out again >/dev/null 2>&1
assert_eq "" "$(diff -r slim again 2>&1)" "two builds are byte for byte the same"
crlf="$(node -e 'const fs=require("fs");for(const e of fs.readdirSync("slim",{recursive:true,withFileTypes:true})){if(!e.isFile())continue;const f=e.parentPath+"/"+e.name;const b=fs.readFileSync(f);if(!b.includes(0)&&b.includes("\r\n"))console.log(f)}')"
assert_eq "" "$crlf" "and text is LF whatever the checkout's line endings are"

# --- refusals ------------------------------------------------------------------------------------------------
mkdir -p taken && printf 'mine\n' > taken/notes.txt
assert_exit 1 "a folder that already holds something is refused" -- node "$TOOL" --out taken
assert_eq "notes.txt" "$(ls taken)" "and is left as it was"
assert_exit 1 "an output inside the repository is refused" -- node "$TOOL" --out "$REPO_ROOT/slim-out"
assert_exit 2 "an unknown flag is a bad argument" -- node "$TOOL" --ouput slim2
assert_exit 0 "--check builds in memory and writes nothing" -- node "$TOOL" --check
assert_contains "$(node "$TOOL" --list 2>&1)" "mcp/server.js" "--list names what would ship"

# The tool's own check must fail when a named file is left out, not only pass when none is.
gap="$(node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const { brokenReferences, collect } = await import(pathToFileURL(process.argv[2]).href);
  const files = collect(process.argv[1]);
  files.delete("index/cortex-loop.mjs"); files.delete("core/scrub.js"); files.delete("mcp/server.js");
  process.stdout.write(brokenReferences(files, process.argv[1]).join("\n"));
' "$REPO_ROOT" "$TOOL")"
assert_contains "$gap" "index/cortex-loop.mjs" "a script a skill runs that is missing is reported"
assert_contains "$gap" "core/scrub.js" "so is a module the code imports"
assert_contains "$gap" ".claude-plugin/plugin.json names mcp/server.js" "and so is the server the manifest starts"

# --- hosted from its own repository ----------------------------------------------------------------------------
# docs/reference/administrators.md tells an organisation to commit the build and install from there. Git
# for Windows checks text out as CRLF by default, and a CRLF script or template is broken wherever it is
# stamped, so the line-ending rules have to travel with the files.
cp -r slim hosted
( cd hosted && git init -q . && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm build ) >/dev/null 2>&1 || exit 1
git -c core.autocrlf=true clone -q hosted onwindows 2>/dev/null
broken="$(cd onwindows && git ls-files --eol -- '*.sh' templates | grep 'w/crlf' | head -3)"
assert_eq "yes" "$([ -f onwindows/templates/loop/run-tests.sh ] && echo yes)" "a clone of a hosted build holds the scripts"
assert_eq "" "$broken" "and a Windows checkout of it keeps scripts and templates LF"

# --- what it was built from --------------------------------------------------------------------------------------
# The same small tree, with the tool in it, stands in for a checkout: outside git, clean, then edited.
cp -r slim checkout && cp "$TOOL" checkout/tools/
out="$(GIT_CEILING_DIRECTORIES="$WORK" node checkout/tools/cortex-plugin-build.mjs --check 2>&1)"; rc=$?
assert_eq "1" "$rc" "a folder that is not a git checkout is refused"
assert_contains "$out" "needs a git checkout" "with a sentence that says what it needs"
assert_not_contains "$out" "node:internal" "and not a stack trace"
( cd checkout && git init -q . && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm x ) >/dev/null 2>&1 || exit 1
out="$(node checkout/tools/cortex-plugin-build.mjs --check 2>&1)"; rc=$?
assert_eq "0" "$rc" "a clean checkout builds"
assert_not_contains "$out" "uncommitted" "with no warning"
printf '\n// edited\n' >> checkout/core/scrub.js
assert_contains "$(node checkout/tools/cortex-plugin-build.mjs --check 2>&1)" "uncommitted" "an edited one says the build is not that commit's"
rm checkout/core/scrub.js
out="$(node checkout/tools/cortex-plugin-build.mjs --check 2>&1)"; rc=$?
assert_eq "1" "$rc" "a tracked file missing from disk is refused"
assert_contains "$out" "core/scrub.js" "and named"
assert_not_contains "$out" "node:internal" "without a stack trace"
git -C checkout checkout -q -- core/scrub.js
assert_exit 1 "an output inside the checkout whose name starts with two dots is refused" -- node checkout/tools/cortex-plugin-build.mjs --out checkout/..slim
