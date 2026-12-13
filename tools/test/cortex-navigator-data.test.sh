# tools/cortex.sh inlines every note into the page as `const DATA={...}`. One note that quoted a
# shell command with \" in it ended the JSON string early, the page's whole script failed to parse,
# and the map came up blank with "Invalid or unexpected token" in the console. Nothing tested the
# generator, so it shipped that way. These assertions build a page from notes holding the
# characters that break hand-rolled escaping and check that the data parses as JSON and as script.
# The old escaping broke under mawk (Debian, Raspberry Pi OS and Ubuntu's default awk) and held under
# gawk, so a gawk-only machine cannot see the bug; CI's Ubuntu runner has mawk.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

V="$WORK/vault"; mkdir -p "$V/notes" "$V/projects"
cat > "$V/notes/shell.md" <<'EOF'
---
title: Shell quoting
---
psql -tAc \
  "select \"deviceType\" from session"
A Windows path C:\Users\x and a double \\ backslash, and	a tab.
EOF
cat > "$V/notes/html.md" <<'EOF'
---
title: Raw HTML
---
A note that quotes </script><b>bold</b> and links [[shell]].
EOF
printf -- '---\ntitle: "Quoted \\"title\\""\n---\nplain\n' > "$V/projects/quoted.md"

( cd "$V" && bash "$REPO_ROOT/tools/cortex.sh" "$V" ) >/dev/null 2>&1 </dev/null
assert_eq "yes" "$([ -s "$V/cortex.html" ] && echo yes || echo no)" "the navigator page is written"

check="$(node -e '
const fs = require("fs"), vm = require("vm");
const h = fs.readFileSync(process.argv[1], "utf8");
const start = h.indexOf("const DATA=") + "const DATA=".length;
const line = h.slice(start, h.indexOf("\n", start)).replace(/;\s*$/, "");
let out = [];
try { const d = JSON.parse(line); out.push("json");
  const body = (id) => (d.nodes.find((n) => n.id === id) || {}).body || "";
  if (body("shell").includes("\"select \\\"deviceType\\\" from session\"")) out.push("quotes");
  if (body("shell").includes("C:\\Users\\x") && body("shell").includes("\\\\ backslash")) out.push("backslashes");
  if (body("html").includes("</script><b>bold</b>")) out.push("html");
} catch (e) { out.push("json-error:" + e.message.slice(0, 60)); }
const m = h.match(/<script>([\s\S]*?)<\/script>/);
try { new vm.Script(m ? m[1] : ""); out.push("script"); } catch (e) { out.push("script-error:" + e.message); }
process.stdout.write(out.join(" "));
' "$V/cortex.html" 2>&1)"

assert_contains "$check" "json" "the inlined data is valid JSON"
assert_contains "$check" "quotes" "a note quoting \\\" in a shell command keeps its text"
assert_contains "$check" "backslashes" "backslashes, single and double, survive"
assert_contains "$check" "html" "a note quoting </script> keeps its text"
assert_contains "$check" "script" "the page's script parses, so the map can draw"
