# tools/cortex.sh inlines every note into the page as `const DATA={...}`. One note that quoted a
# shell command with \" in it ended the JSON string early, the page's whole script failed to parse,
# and the map came up blank with "Invalid or unexpected token" in the console. Nothing tested the
# generator, so it shipped that way. These assertions build a page from notes holding the
# characters that break hand-rolled escaping and check that the data parses as JSON and as script.
# The old escaping broke under mawk (Debian, Raspberry Pi OS and Ubuntu's default awk) and held under
# gawk, so a gawk-only machine cannot see the bug; CI's Ubuntu runner has mawk.

. "$(dirname "${BASH_SOURCE[0]}")/_helpers.sh"   # $WORK or refuse — see the gate there

V="$WORK/vault"; mkdir -p "$V/notes" "$V/projects" "$V/daily" "$V/audits"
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

# ── implicit links ──────────────────────────────────────────────────────────────────────────────
# A vault is mostly dated notes nobody wikilinks. The generator adds two kinds of implicit link —
# `chain` (the next dated note in the same folder) and `mention` (a dated note naming a project or
# area note as a whole word) — and the page draws them apart from real [[links]]. Fixture: three
# dailies and two audits, one audit sharing a daily's date, and a project note named "Harbor Lights".
printf -- '---\ntitle: Harbor Lights\n---\nA project.\n' > "$V/projects/harbor-lights.md"
printf -- '# Monday\nWorked on Harbor Lights all morning.\n' > "$V/daily/2026-03-02.md"
printf -- '---\nproject: harbor-lights\n---\nRead about harborlightsmith and harbor-lightsaber.\n```\nharbor lights\n```\n' > "$V/daily/2026-03-03.md"
printf -- 'Linked for real: [[harbor-lights]]. Also harbor lights.\n' > "$V/daily/2026-03-04.md"
# Boilerplate is not prose: a health-table row and a quoted line name the project and are no mention.
printf -- '| note | status |\n|---|---|\n| harbor lights | ok |\n> harbor lights said hi\n' > "$V/daily/2026-03-05.md"
# A bare [[2026-03-02]] names both the daily and the audit; it must open the daily. The links after it
# exercise the reader's scheme filter.
printf -- 'See [[2026-03-02]] and [[audits/2026-03-02]].\n[bad](javascript:alert(1)) [data](data:text/html,x) [ok](https://example.org) [rel](./x.md) [mail](mailto:a@b.c)\n' > "$V/notes/linker.md"
printf -- 'Weekly audit.\n' > "$V/audits/2026-03-02.md"
printf -- 'Weekly audit.\n' > "$V/audits/2026-03-09.md"

rm -f "$V/cortex.html"
( cd "$V" && bash "$REPO_ROOT/tools/cortex.sh" "$V" ) >/dev/null 2>&1 </dev/null
imp="$(node -e '
const fs = require("fs"), vm = require("vm");
const h = fs.readFileSync(process.argv[1], "utf8");
const start = h.indexOf("const DATA=") + "const DATA=".length;
const d = JSON.parse(h.slice(start, h.indexOf("\n", start)).replace(/;\s*$/, ""));
const has = (s, t, k) => d.edges.some((e) => e.source === s && e.target === t && e.kind === k);
const out = [];
const daily = d.nodes.find((n) => n.file === "daily/2026-03-02.md") || {};
const auditId = (d.nodes.find((n) => n.file === "audits/2026-03-02.md") || {}).id;
// The daily owns the plain id whatever the walk order; the audit is keyed by its path.
if (daily.id === "2026-03-02" && auditId === "audits-2026-03-02") out.push("both-dated-notes-kept");
if (has("linker", "2026-03-02", "link") && has("linker", "audits-2026-03-02", "link")) out.push("bare-date-opens-daily");
if ((d.stats.collisions || []).some((c) => c.id === "2026-03-02" && c.owner === "daily/2026-03-02.md"
  && c.file === "audits/2026-03-02.md" && c.as === "audits-2026-03-02")) out.push("collision-listed");
if (!d.edges.some((e) => e.source === "2026-03-05" && e.kind === "mention")) out.push("no-table-or-quote-mention");
// The markdown of the reader: only http(s), mailto and relative links become anchors.
const fns = h.slice(h.indexOf("function esc("), h.indexOf("const fmt="));
const mdSrc = h.slice(h.indexOf("function md(t)"), h.indexOf("const chip="));
const md = new Function(fns + mdSrc + "return md;")();
const html = md(d.nodes.find((n) => n.id === "linker").body);
const hrefs = (html.match(/href="[^"]*"/g) || []).join(" ");
if (!/javascript:|data:/i.test(hrefs) && hrefs.includes("href=\"https://example.org\"") && hrefs.includes("href=\"./x.md\"")
  && hrefs.includes("href=\"mailto:a@b.c\"")) out.push("safe-hrefs");
if (daily.date === "2026-03-02" && daily.folder === "daily") out.push("date-and-folder");
if (has(daily.id, "2026-03-03", "chain") && has("2026-03-03", "2026-03-04", "chain")) out.push("daily-chain");
if (has(auditId, "2026-03-09", "chain")) out.push("audit-chain");
if (!d.edges.some((e) => e.kind === "chain" && [e.source, e.target].includes(auditId) && [e.source, e.target].includes(daily.id))) out.push("no-cross-folder-chain");
if (has(daily.id, "harbor-lights", "mention")) out.push("mention");
if (!d.edges.some((e) => e.source === "2026-03-03" && e.target === "harbor-lights")) out.push("no-partial-word-or-frontmatter-or-code");
if (has("2026-03-04", "harbor-lights", "link") && !has("2026-03-04", "harbor-lights", "mention")) out.push("real-link-wins");
if (d.edges.every((e) => ["link", "chain", "mention"].includes(e.kind))) out.push("kinds");
const s = d.stats;
if (s.implicit === d.edges.filter((e) => e.kind !== "link").length && s.chain + s.mention === s.implicit) out.push("stats-implicit");
if (s.links === d.edges.filter((e) => e.kind === "link").length) out.push("stats-links-real-only");
if (s.isolated < s.orphans.length) out.push("isolated-drops");
if (/^\d{8}-\d{6}$/.test(s.generated)) out.push("generated");
const blocks = [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
try { for (const b of blocks) new vm.Script(b); out.push("script"); } catch (e) { out.push("script-error:" + e.message); }
process.stdout.write(out.join(" "));
' "$V/cortex.html" 2>&1)"

assert_contains "$imp" "both-dated-notes-kept" "a daily and an audit of the same date are two notes; the daily keeps the plain id"
assert_contains "$imp" "bare-date-opens-daily" "a bare [[2026-03-02]] opens the daily, and [[audits/2026-03-02]] reaches the audit"
assert_contains "$imp" "collision-listed" "the shared name is listed for the Gaps tab"
assert_contains "$imp" "no-table-or-quote-mention" "a project named only in a table row or a blockquote gets no mention"
assert_contains "$imp" "safe-hrefs" "a javascript: or data: link renders as text; http, mailto and relative links stay links"
assert_contains "$imp" "date-and-folder" "a dated note carries its date and folder"
assert_contains "$imp" "daily-chain" "dailies chain in date order"
assert_contains "$imp" "audit-chain" "audits chain in date order, in their own folder"
assert_contains "$imp" "no-cross-folder-chain" "a daily never chains to an audit"
assert_contains "$imp" "mention" "a daily naming a project as a whole word links to it as a mention"
assert_contains "$imp" "no-partial-word-or-frontmatter-or-code" "part of a word, frontmatter and fenced code are not mentions"
assert_contains "$imp" "real-link-wins" "a pair a real [[link]] joins gets no implicit link"
assert_contains "$imp" "kinds" "every edge has a kind: link, chain or mention"
assert_contains "$imp" "stats-implicit" "the implicit counts match the edges"
assert_contains "$imp" "stats-links-real-only" "the link count is real links only"
assert_contains "$imp" "isolated-drops" "implicit links leave fewer isolated notes than there are orphans"
assert_contains "$imp" "generated" "the page records when it was generated"
assert_contains "$imp" "script" "the page's scripts parse with implicit links in the data"

# A keyed id can itself be taken: a real note called audits-2026-03-02.md. The audit then gets the
# next free suffix, and neither the walk order nor the locale changes who owns what.
V3="$WORK/vault3"; mkdir -p "$V3/daily" "$V3/audits"
printf -- 'daily\n' > "$V3/daily/2026-03-02.md"; printf -- 'audit\n' > "$V3/audits/2026-03-02.md"
printf -- 'a real note with that name\n' > "$V3/audits-2026-03-02.md"
( cd "$V3" && LC_ALL=en_US.UTF-8 bash "$REPO_ROOT/tools/cortex.sh" "$V3" ) >/dev/null 2>&1 </dev/null
ids="$(node -e '
const h = require("fs").readFileSync(process.argv[1], "utf8"), s = h.indexOf("const DATA=") + 11;
const d = JSON.parse(h.slice(s, h.indexOf("\n", s)).replace(/;\s*$/, ""));
process.stdout.write(d.nodes.map((n) => n.file + "=" + n.id).sort().join(" "));
' "$V3/cortex.html" 2>&1)"
assert_eq "audits-2026-03-02.md=audits-2026-03-02 audits/2026-03-02.md=audits-2026-03-02-2 daily/2026-03-02.md=2026-03-02" "$ids" "a keyed id that is already a note's id gets the next free suffix"

# ── quiet implicit links ────────────────────────────────────────────────────────────────────────
# Mentions fan from every dated note to a few projects; drawn at full strength they buried the map.
# The page's default state is "quiet": run its script against a stub canvas (navigator-draw.mjs) and
# read the first frame's mention strokes in each of the three states.
draw="$(node "$REPO_ROOT/tools/test/navigator-draw.mjs" "$V/cortex.html" 2>&1)"
verdict="$(printf '%s' "$draw" | node -e '
let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
  const out = [];
  try { const o = JSON.parse(s), d = o.draw, alpha = (st) => +((st.match(/,([\d.]+)\)$/) || [])[1]);
    if (o.imp === "quiet") out.push("default-quiet");
    const q = o.strokes.quiet, a = o.strokes.all;
    if (q.length && q.every((x) => alpha(x.style) === d.mentionQuiet && x.width === d.mentionQuietWidth) && d.mentionQuiet <= 0.05) out.push("quiet-level");
    if (!o.strokes.off.length) out.push("off-draws-none");
    if (a.length && a.every((x) => alpha(x.style) === d.mentionAll) && d.mentionAll > d.mentionQuiet * 4) out.push("all-level");
  } catch (e) { out.push("error:" + e.message + " " + s.slice(0, 200)); }
  process.stdout.write(out.join(" "));
});')"
assert_contains "$verdict" "default-quiet" "the page opens with implicit links set to quiet"
assert_contains "$verdict" "quiet-level" "quiet draws mentions thin and nearly invisible"
assert_contains "$verdict" "off-draws-none" "off draws no mention at all"
assert_contains "$verdict" "all-level" "all draws mentions well above the quiet level"
