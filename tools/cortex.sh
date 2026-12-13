#!/usr/bin/env bash
# cortex.sh — build ONE self-contained app (cortex.html) to view + navigate the whole vault:
# Map (force graph) · Notes (read rendered markdown, click [[wikilinks]] to navigate) · Repos
# (registered codebase brains) · Gaps (orphan notes + dead links to fix). No server, no runtime —
# everything is embedded; just open the file. Run from the vault root:  bash tools/cortex.sh
#
# It is styled as the vault's half of Cortex View (index/lib/view-html.mjs): same colour tokens,
# same font stacks, same components. Node is not assumed here, so the tokens are a copy, pinned to
# THEMES by index/test/navigator-tokens.test.mjs — change one, change both.
set -u
# Resolve the shared lib against this script, not the cwd — the cd below moves us to the vault.
# Loading it is mandatory: without knowledge_files() the walk finds nothing and we would happily
# write a cortex.html with zero notes and exit 0.
LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_cortex-lib.sh"
# shellcheck source=/dev/null
. "$LIB" || { echo "cortex: cannot load $LIB" >&2; exit 1; }
# cortex:no-root-guard — the one deletion here is `rm -rf "$TMP"`, a mktemp -d this script made
# itself. The vault ($ROOT) is only ever read; no caller-supplied path reaches a delete.
ROOT="${1:-$(pwd)}"; cd "$ROOT" || { echo "no such dir: $ROOT"; exit 1; }
OUT="$ROOT/cortex.html"; TMP="$(mktemp -d)"; NODES="$TMP/n"; EDGES="$TMP/e"; : >"$NODES"; : >"$EDGES"
IMPL="$TMP/i"; : >"$IMPL"
GENERATED="$(cortex_timestamp)" || exit 1

fmval(){ awk -v k="$2" 'BEGIN{f=0} /^---[[:space:]]*$/{f++; next} f==1 && $0 ~ "^"k":"{sub("^"k":[[:space:]]*",""); gsub(/^"|"$/,""); print; exit}' "$1"; }
label_of(){ local t; t="$(fmval "$1" title)"; [ -z "$t" ] && t="$(fmval "$1" name)"; [ -z "$t" ] && t="$(basename "$1" .md)"; printf '%s' "$t"; }
layer_of(){ case "$1" in context) echo Context;; notes) echo Knowledge;; projects) echo Projects;; areas) echo Areas;; references) echo References;; decisions) echo Decisions;; daily) echo Daily;; resources) echo Resources;; inbox) echo Inbox;; .) echo Map;; *) echo "$1";; esac; }
color_of(){ case "$1" in Context) echo '#eab308';; Knowledge) echo '#3b82f6';; Projects) echo '#f97316';; Areas) echo '#a855f7';; References) echo '#14b8a6';; Decisions) echo '#b45309';; Daily) echo '#06b6d4';; Resources) echo '#10b981';; Inbox) echo '#64748b';; Map) echo '#ec4899';; *) echo '#8b97ab';; esac; }
jbody(){ awk 'BEGIN{f=0} NR==1&&/^---[[:space:]]*$/{f=1;next} f==1&&/^---[[:space:]]*$/{f=0;next} f==1{next} {gsub(/\r/,""); gsub(/\\/,"&&"); gsub(/"/,"\\\\&"); gsub(/\t/,"    "); printf "%s\\n",$0}' "$1"; }
# The replacements avoid backslash escapes, which awks read differently: "&&" doubles the matched
# backslash and "\\\\&" puts one backslash before the matched quote, in gawk and mawk alike. The old
# "\\\\" left a backslash single, so a note quoting \" in a shell command ended the JSON string and
# the page's whole script failed to parse, leaving the map blank.
jesc(){ sed -e 's/\\/\\\\/g; s/"/\\"/g'; }

FILES="$(knowledge_files "$ROOT")"

# Nodes: id, label, path, layer, date, folder — tab-separated, and never an empty field: `read`
# collapses a run of tabs, so an empty date would shift the folder into its place. "-" is no date.
# A note's id is the slug of its file name, so a daily and a weekly audit both called 2026-03-02.md
# share one id. Exactly one of them owns the plain id — what a bare [[2026-03-02]] opens — chosen by a
# rule that does not depend on the walk order or the locale:
#   1. a note whose own folder is a daily-notes folder (daily, dailies, journal, days);
#   2. otherwise the note with the fewest path segments;
#   3. ties broken by C-locale path order.
# Every other note with that name is keyed by its whole path, `audits-2026-03-02`. If that keyed id
# is itself taken (a real note called audits-2026-03-02.md), it gets `-2`, `-3`… in path order.
# Gaps lists every collision, so a link that opens the "wrong" one can be made explicit.
RAW="$TMP/raw"; : >"$RAW"; COLL="$TMP/coll"; : >"$COLL"
while IFS= read -r f; do [ -z "$f" ] && continue
  rel="${f#./}"; base="$(basename "$f")"; id="$(note_id "$base")"; [ -z "$id" ] && continue
  lab="$(label_of "$f")"; top="${rel%%/*}"; [ "$top" = "$rel" ] && top="."
  dir="${rel%/*}"; [ "$dir" = "$rel" ] && dir="."
  dt="-"; case "$base" in [0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]*) dt="${base%"${base#??????????}"}";; esac
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$lab" "$rel" "$(layer_of "$top")" "$dt" "$dir" >> "$RAW"
done <<< "$FILES"
# Mark each row that owns its plain id with "1" in a seventh column, the rest with "0".
LC_ALL=C awk -F'\t' -v OFS='\t' '
  function rank(rel, dir,   n, seg) { seg=dir; sub(/.*\//, "", seg)
    n=split(rel, x, "/"); return ((seg=="daily"||seg=="dailies"||seg=="journal"||seg=="days") ? 0 : 1) * 1000 + n }
  { row[NR]=$0; id[NR]=$1; r=rank($3, $6)
    if (!($1 in best) || r < br[$1] || (r == br[$1] && $3 < bp[$1])) { best[$1]=NR; br[$1]=r; bp[$1]=$3 } }
  END { for (i=1; i<=NR; i++) print row[i], (best[id[i]]==i ? 1 : 0) }' "$RAW" > "$RAW.o"
cut -f1 "$RAW" | LC_ALL=C sort -u > "$TMP/taken"
while IFS=$'\t' read -r id lab rel lay dt dir own; do
  if [ "$own" = 0 ]; then plain="$id"; id="$(note_id "$rel")"; k="$id"; n=2
    while grep -qx "$k" "$TMP/taken"; do k="$id-$n"; n=$((n+1)); done
    id="$k"; printf '%s\n' "$id" >> "$TMP/taken"
    owner="$(awk -F'\t' -v p="$plain" '$1==p && $7==1 {print $3; exit}' "$RAW.o")"
    printf '%s\t%s\t%s\t%s\n' "$plain" "$owner" "$rel" "$id" >> "$COLL"
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$lab" "$rel" "$lay" "$dt" "$dir" >> "$NODES"
done < "$RAW.o"
KNOWN="$TMP/k"; cut -f1 "$NODES" | sort -u > "$KNOWN"

while IFS=$'\t' read -r sid _ rel _; do [ -z "$sid" ] && continue
  awk '/^[[:space:]]*```/{fc=!fc;next} fc{next} /<!--/{next}
    { gsub(/`[^`]*`/,""); while(match($0,/\[\[[^]]+\]\]/)){ln=substr($0,RSTART+2,RLENGTH-4);sub(/\|.*/,"",ln);sub(/#.*/,"",ln);print ln;$0=substr($0,RSTART+RLENGTH)} }' "$rel" \
  | while IFS= read -r tgt; do tid="$(note_id "$tgt")"; [ -z "$tid" ]&&continue; [ "$tid" = "$sid" ]&&continue; printf '%s\t%s\n' "$sid" "$tid" >>"$EDGES"; done
done < "$NODES"
sort -u "$EDGES" -o "$EDGES"
ind(){ grep -c "	$1\$" "$EDGES"; }

# ── implicit links ─────────────────────────────────────────────────────────────────────────────
# Most of a vault is dated notes nobody wikilinks, and a map of them is a scatter of unconnected
# dots. Two rules add the links the notes already imply. Both are deterministic and deliberately
# conservative; the page draws them dashed and dotted, never as a [[link]], and the Gaps tab still
# counts orphans by real links only, because only a real link fixes one.
#
#  chain   — a dated note (its file name starts YYYY-MM-DD) links to the next dated note in the
#            same folder, in date order: daily → next daily, audit → next audit. Never across folders.
#  mention — a dated note links to a note under projects/ or areas/ when its prose (frontmatter,
#            fenced code, table rows and blockquotes excluded: boilerplate such as a weekly audit's
#            health table would otherwise name the same note every week) names that note as a whole word, case-insensitively: the file
#            name, the file name with - and _ read as spaces, or its title. A name shorter than four
#            characters, or one of the generic names in GEN below, never matches. "Atlas" matches
#            "worked on atlas today" and not "atlases".
#
# A pair a real [[link]] already joins, in either direction, gets no implicit link. The name and mention
# passes run in the C locale, so tolower() and length() count bytes the same under gawk and mawk: the rule is ASCII.
NAMES="$TMP/names"; DMAP="$TMP/dated"; IRAW="$TMP/iraw"; : >"$IRAW"
awk -F'\t' '$5!="-"{print $6"\t"$5"\t"$3"\t"$1}' "$NODES" | LC_ALL=C sort \
  | awk -F'\t' '{ if ($1==pf) print pid"\t"$4"\tchain"; pf=$1; pid=$4 }' >> "$IRAW"
LC_ALL=C awk -F'\t' '
  function add(n, id){ gsub(/^[ \t]+|[ \t]+$/, "", n); if (length(n) < 4 || (n in GEN)) return
    if (!((n SUBSEP id) in seen)) { seen[n SUBSEP id]=1; print n "\t" id } }
  BEGIN{ split("readme index home overview notes todo inbox projects areas archive untitled", g, " "); for (i in g) GEN[g[i]]=1 }
  ($4=="Projects" || $4=="Areas") && $5=="-" { b=$3; sub(/.*\//, "", b); sub(/\.[mM][dD]$/, "", b); b=tolower(b)
    add(b, $1); s=b; gsub(/[-_]+/, " ", s); add(s, $1); add(tolower($2), $1) }' "$NODES" > "$NAMES"
awk -F'\t' '$5!="-"{print $3"\t"$1}' "$NODES" > "$DMAP"
if [ -s "$NAMES" ] && [ -s "$DMAP" ]; then
  set --; while IFS=$'\t' read -r rel _; do set -- "$@" "$rel"; done < "$DMAP"
  # One pass over every dated note. index() and a look at the neighbouring characters, not a regex:
  # a name can hold regex metacharacters, and mawk has no word boundaries.
  LC_ALL=C awk -F'\t' '
    FNR==1 { fi++ }
    fi==1 { nm[++nn]=$1; nt[nn]=$2; next }
    fi==2 { src[$1]=$2; next }
    FNR==1 { s=src[FILENAME]; fm=0; fc=0; if ($0 ~ /^---[ \t\r]*$/) { fm=1; next } }
    fm { if ($0 ~ /^---[ \t\r]*$/) fm=0; next }
    /^[ \t]*```/ { fc=!fc; next }
    fc { next }
    /^[ \t]*[|>]/ { next }
    { l=tolower($0)
      for (i=1; i<=nn; i++) { t=nt[i]; if (t==s || ((s SUBSEP t) in hit)) continue
        n=nm[i]; off=0; rest=l
        while ((k=index(rest, n)) > 0) {
          b=(off+k>1) ? substr(l, off+k-1, 1) : ""; a=substr(l, off+k+length(n), 1)
          if (b !~ /[a-z0-9]/ && a !~ /[a-z0-9]/) { hit[s SUBSEP t]=1; break }
          off+=k; rest=substr(l, off+1) } } }
    END { for (h in hit) { split(h, p, SUBSEP); print p[1] "\t" p[2] "\tmention" } }' "$NAMES" "$DMAP" "$@" >> "$IRAW"
fi
# The separator line lets an empty edge list through: awk skips an empty file outright, so
# NR==FNR would read the implicit edges as the real ones.
{ cat "$EDGES"; echo "--"; cat "$IRAW"; } | awk -F'\t' '
  !sep { if ($0=="--") { sep=1; next } r[$1 SUBSEP $2]=1; next }
  $1==$2 || (($1 SUBSEP $2) in r) || (($2 SUBSEP $1) in r) || seen[$1 SUBSEP $2]++ || seen[$2 SUBSEP $1] { next }
  { print }' | LC_ALL=C sort > "$IMPL"

# Degrees in one pass, one row per node in node order: real out, real in, implicit.
DEGS="$TMP/d"
{ cat "$EDGES"; echo "--"; cat "$IMPL"; echo "--"; cut -f1 "$NODES"; } | awk -F'\t' '
  sec==0 && $0=="--" { sec=1; next }  sec==1 && $0=="--" { sec=2; next }
  sec==0 { o[$1]++; i[$2]++; next }   sec==1 { m[$1]++; m[$2]++; next }
  { print (o[$1]+0) "\t" (i[$1]+0) "\t" (m[$1]+0) }' > "$DEGS"
paste "$NODES" "$DEGS" > "$TMP/nd"

NODE_JSON=""; ORPH=""; ISO=0
while IFS=$'\t' read -r id lab file lay dt dir o i m; do [ -z "$id" ]&&continue
  c="$(color_of "$lay")"; d=$((o+i)); r=$((4 + (d>8?8:d))); [ "$dt" = "-" ] && dt=""
  body="$(jbody "$ROOT/$file")"; el="$(printf '%s' "$lab"|jesc)"; ef="$(printf '%s' "$file"|jesc)"; ed="$(printf '%s' "$dir"|jesc)"
  NODE_JSON="$NODE_JSON{\"id\":\"$id\",\"label\":\"$el\",\"file\":\"$ef\",\"layer\":\"$lay\",\"color\":\"$c\",\"real\":true,\"r\":$r,\"deg\":$d,\"out\":$o,\"in\":$i,\"ideg\":$m,\"date\":\"$dt\",\"folder\":\"$ed\",\"body\":\"$body\"},"
  [ "$d" -eq 0 ] && ORPH="$ORPH\"$el\","
  [ "$d" -eq 0 ] && [ "$m" -eq 0 ] && ISO=$((ISO+1))
done < "$TMP/nd"
DEAD_JSON=""; DCOUNT=0
for tid in $(cut -f2 "$EDGES"|sort -u); do grep -qx "$tid" "$KNOWN" && continue
  i="$(ind "$tid")"; NODE_JSON="$NODE_JSON{\"id\":\"$tid\",\"label\":\"$tid\",\"file\":\"(missing)\",\"layer\":\"Missing\",\"color\":\"#ef4444\",\"real\":false,\"r\":4,\"deg\":$i,\"out\":0,\"in\":$i,\"ideg\":0,\"date\":\"\",\"folder\":\"\",\"body\":\"\"},"
  DEAD_JSON="$DEAD_JSON\"$tid\","; DCOUNT=$((DCOUNT+1)); done
EDGE_JSON=""; while IFS=$'\t' read -r s t; do [ -z "$s" ]&&continue; EDGE_JSON="$EDGE_JSON{\"source\":\"$s\",\"target\":\"$t\",\"kind\":\"link\"},"; done < "$EDGES"
while IFS=$'\t' read -r s t k; do [ -z "$s" ]&&continue; EDGE_JSON="$EDGE_JSON{\"source\":\"$s\",\"target\":\"$t\",\"kind\":\"$k\"},"; done < "$IMPL"

# repos (registered codebase brains)
REPO_JSON=""; for rf in $(grep -lER '^path:' projects 2>/dev/null|sort -u); do
  nm="$(label_of "$rf"|jesc)"; pth="$(fmval "$rf" path|jesc)"; stk="$(fmval "$rf" stack|jesc)"; st="$(fmval "$rf" status|jesc)"
  REPO_JSON="$REPO_JSON{\"name\":\"$nm\",\"path\":\"$pth\",\"stack\":\"$stk\",\"status\":\"$st\"},"; done

COLL_JSON=""; while IFS=$'\t' read -r pl ow fl as; do [ -z "$pl" ]&&continue
  COLL_JSON="$COLL_JSON{\"id\":\"$pl\",\"owner\":\"$(printf '%s' "$ow"|jesc)\",\"file\":\"$(printf '%s' "$fl"|jesc)\",\"as\":\"$as\"},"; done < "$COLL"
NC=$(wc -l <"$NODES"|tr -d ' '); EC=$(wc -l <"$EDGES"|tr -d ' '); IC=$(wc -l <"$IMPL"|tr -d ' ')
CC=$(grep -c '	chain$' "$IMPL"); MC=$(grep -c '	mention$' "$IMPL")
DATA="{\"nodes\":[${NODE_JSON%,}],\"edges\":[${EDGE_JSON%,}],\"repos\":[${REPO_JSON%,}],\"stats\":{\"notes\":$NC,\"links\":$EC,\"implicit\":$IC,\"chain\":$CC,\"mention\":$MC,\"dead\":$DCOUNT,\"deadList\":[${DEAD_JSON%,}],\"orphans\":[${ORPH%,}],\"isolated\":$ISO,\"collisions\":[${COLL_JSON%,}],\"generated\":\"$GENERATED\"}}"

# The palette and the font stacks below are Cortex View's, character for character — the three
# :root blocks are what view-html.mjs builds from THEMES, and navigator-tokens.test.mjs holds them
# equal. Every text colour there clears 7:1 on every ground, and nothing here is set under 13px.
cat > "$OUT" <<'HTMLA'
<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="color-scheme" content="light dark"/>
<title>Cortex — vault</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23733700'/%3E%3Ccircle cx='16' cy='16' r='8' fill='none' stroke='%23ffffff' stroke-width='3.5'/%3E%3Ccircle cx='16' cy='16' r='2.6' fill='%23ffb05a'/%3E%3C/svg%3E"/>
<script>try{var t=localStorage.getItem("cortex-view-theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}</script>
<style>
:root{color-scheme:light;--bg:#f2f3f5;--surface:#ffffff;--surface-2:#eceef1;--raised:#fbfbfc;--ink:#1b140d;--ink-2:#3a2e22;--ink-3:#4a3b2c;--label:#6b3300;--acc:#733700;--acc-soft:rgba(115,55,0,.09);--on-acc:#ffffff;--ok:#054d2c;--bad:#861726;--warn:#5c3d00;--focus:#733700;--line:rgba(60,40,20,.26);--line-2:rgba(60,40,20,.13);--shadow:0 1px 2px rgba(60,40,20,.08),0 10px 28px -14px rgba(60,40,20,.25);--edge:120,90,60;--band:rgba(60,40,20,.045);--cvshadow:rgba(60,40,20,.16);--edge-rest:.12;--edge-w:.7;--bundle:.3;--glow:184,92,0;--glow-hot:110,46,0;--link:rgba(140,80,20,.16);--blend:source-over;--c-ctx:#a35300;--c-code:#2a62c4;--c-test:#0b7a47;--c-gen:#6c43c9;--t-ctx:#fbead6;--t-code:#e4ecfa;--t-test:#dff3e7;--t-gen:#eee7fb;}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--bg:#17110b;--surface:#1f1710;--surface-2:#2a2016;--raised:#271d14;--ink:#fbf3e8;--ink-2:#eadbc6;--ink-3:#d4bd9e;--label:#ffc98a;--acc:#ffb05a;--acc-soft:rgba(255,176,90,.14);--on-acc:#1a0f04;--ok:#7ee2a8;--bad:#ffaba1;--warn:#ffd479;--focus:#ffd9a8;--line:rgba(255,196,130,.26);--line-2:rgba(255,196,130,.13);--shadow:0 1px 2px rgba(0,0,0,.5),0 14px 36px -18px rgba(0,0,0,.8);--edge:255,190,120;--band:rgba(255,196,130,.05);--cvshadow:rgba(0,0,0,.5);--edge-rest:.24;--edge-w:1;--bundle:.42;--glow:255,150,50;--glow-hot:255,232,196;--link:rgba(255,160,80,.085);--blend:lighter;--c-ctx:#ffb05a;--c-code:#7fb2ff;--c-test:#7ee2a8;--c-gen:#c7a6ff;--t-ctx:#3a2710;--t-code:#1b2a3f;--t-test:#15311f;--t-gen:#2d2140;}}
:root[data-theme=dark]{color-scheme:dark;--bg:#17110b;--surface:#1f1710;--surface-2:#2a2016;--raised:#271d14;--ink:#fbf3e8;--ink-2:#eadbc6;--ink-3:#d4bd9e;--label:#ffc98a;--acc:#ffb05a;--acc-soft:rgba(255,176,90,.14);--on-acc:#1a0f04;--ok:#7ee2a8;--bad:#ffaba1;--warn:#ffd479;--focus:#ffd9a8;--line:rgba(255,196,130,.26);--line-2:rgba(255,196,130,.13);--shadow:0 1px 2px rgba(0,0,0,.5),0 14px 36px -18px rgba(0,0,0,.8);--edge:255,190,120;--band:rgba(255,196,130,.05);--cvshadow:rgba(0,0,0,.5);--edge-rest:.24;--edge-w:1;--bundle:.42;--glow:255,150,50;--glow-hot:255,232,196;--link:rgba(255,160,80,.085);--blend:lighter;--c-ctx:#ffb05a;--c-code:#7fb2ff;--c-test:#7ee2a8;--c-gen:#c7a6ff;--t-ctx:#3a2710;--t-code:#1b2a3f;--t-test:#15311f;--t-gen:#2d2140;}
:root{--f-display:Bahnschrift,"DIN Alternate","Barlow Condensed","Roboto Condensed","Arial Narrow",system-ui,sans-serif;--f-ui:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;--f-mono:"Cascadia Mono",ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace}
*{box-sizing:border-box}
@media (prefers-reduced-motion:reduce){*{transition-duration:0s!important;animation-duration:0s!important}}
html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:15px/1.55 var(--f-ui);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
body{overflow:hidden;display:flex;flex-direction:column}
code,.mono{font-family:var(--f-mono);font-size:13.5px}
button{font:inherit;color:inherit}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
/* top bar */
#top{display:flex;align-items:center;gap:18px;padding:0 20px;min-height:60px;flex:0 0 auto;border-bottom:1px solid var(--line);background:var(--bg);position:relative;z-index:20}
#brand{display:flex;align-items:baseline;gap:10px;white-space:nowrap}
#brand b{font:600 22px/1 var(--f-display);letter-spacing:.24em;color:var(--ink)}
#brand span{font-size:15px;color:var(--ink-2)}
#tabs{display:flex;gap:2px;flex-wrap:nowrap;min-width:0}
.tab{appearance:none;border:0;background:transparent;padding:8px 12px;border-radius:8px;cursor:pointer;color:var(--ink-2);font-size:14px;font-weight:550;white-space:nowrap;transition:color .12s,background .12s}
.tab:hover{color:var(--ink);background:var(--surface-2)}
.tab.on{color:var(--ink);background:var(--surface-2);box-shadow:inset 0 -3px 0 var(--acc)}
#q{margin-left:auto;width:240px;min-width:140px;padding:8px 12px 8px 34px;border-radius:9px;border:1px solid var(--line);
  background:var(--surface) url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23a0784a' stroke-width='2.2' stroke-linecap='round'><circle cx='11' cy='11' r='7'/><path d='M20 20l-3.5-3.5'/></svg>") no-repeat 10px 50%/15px;
  color:var(--ink);font-size:14px;transition:border-color .12s,box-shadow .12s}
#q:focus{border-color:var(--acc);box-shadow:0 0 0 3px var(--acc-soft)}
#q::placeholder{color:var(--ink-3)}
#theme{appearance:none;border:1px solid var(--line);background:var(--surface);border-radius:9px;padding:7px 12px;font-size:14px;cursor:pointer;white-space:nowrap}
#theme:hover{border-color:var(--acc)}
/* layout */
#main{flex:1 1 auto;min-height:0}
.view{display:none;height:100%;position:relative}
.view.on{display:flex}
.pane{flex:1;overflow-y:auto;padding:30px 34px 60px;scrollbar-width:thin}
/* the map: vitals | graph | legend and timeline — Cortex View's overview grid */
#v-map.on{display:grid;grid-template-columns:minmax(270px,320px) minmax(0,1fr) minmax(280px,340px);grid-template-rows:minmax(0,1fr)}
.col{overflow-y:auto;padding:22px 24px 40px;scrollbar-width:thin;scrollbar-color:var(--line) transparent;min-height:0}
#ovl{border-right:1px solid var(--line-2)}#ovr{border-left:1px solid var(--line-2)}
.sh{display:flex;align-items:center;gap:10px;margin:0 0 14px;font:600 14px/1.2 var(--f-display);letter-spacing:.16em;text-transform:uppercase;color:var(--label)}
.sh small{font:500 13px var(--f-ui);letter-spacing:.02em;text-transform:none;color:var(--ink-2)}
.sh::after{content:"";flex:1;height:1px;background:var(--line)}
.sh.gap{margin-top:30px}
.vt{padding:0 0 15px;margin:0 0 15px;border-bottom:1px solid var(--line-2)}
.vk{display:flex;align-items:baseline;gap:8px;font-size:13px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-2);font-weight:600}
.vk .aside{margin-left:auto;letter-spacing:.02em;text-transform:none;font-weight:500;text-align:right}
.vv{font:600 40px/1.1 var(--f-display);letter-spacing:.01em;color:var(--ink);font-variant-numeric:tabular-nums;margin-top:4px}
.vv small{font-size:18px;color:var(--ink-2);margin-left:8px;letter-spacing:.04em}
.vv.bad{color:var(--bad)}.vv.sm{font-size:24px;margin-top:6px}
.bar{height:8px;border-radius:99px;background:var(--surface-2);margin-top:9px;overflow:hidden;border:1px solid var(--line-2)}
.bar i{display:block;height:100%;background:var(--acc)}
.spark-x{display:flex;justify-content:space-between;gap:8px;font-size:13px;color:var(--ink-2);margin-top:5px}
#mapc{position:relative;min-width:0;min-height:0;display:flex;flex-direction:column}
#hud{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:8px 16px;font-size:13.5px;color:var(--ink-2);border-bottom:1px solid var(--line-2);background:var(--bg)}
#hud b{color:var(--ink);font-variant-numeric:tabular-nums;font-weight:600}
#hud .grp{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px}
#hud .zm{margin-left:auto}
#hud button{appearance:none;border:1px solid var(--line);background:var(--surface);border-radius:7px;padding:4px 11px;font-size:13.5px;cursor:pointer;color:var(--ink);min-width:36px;font-variant-numeric:tabular-nums}
#hud button:hover{border-color:var(--acc)}
#hud button[aria-pressed=true]{border-color:var(--acc);box-shadow:inset 0 -2px 0 var(--acc);font-weight:600}
#cvwrap{position:relative;flex:1 1 auto;min-height:0;overflow:hidden}
#cv{position:absolute;inset:0;display:block;width:100%;height:100%;cursor:grab;touch-action:none}
#cv:active{cursor:grabbing}
#cap{position:absolute;left:18px;top:14px;right:18px;max-width:560px;font-size:14px;line-height:1.5;color:var(--ink-2);pointer-events:none;text-shadow:0 0 8px var(--bg),0 0 3px var(--bg),0 0 1px var(--bg)}
#cap b{color:var(--ink)}
/* legend */
.lg{display:flex;align-items:center;gap:10px;padding:4px 6px;margin:0 -6px;border-radius:6px;color:var(--ink);font-size:14px}
.lg svg{flex:0 0 34px}
.lg .ct{margin-left:auto;color:var(--ink-2);font-variant-numeric:tabular-nums;font-size:13px}
button.lg{appearance:none;border:0;background:transparent;width:calc(100% + 12px);text-align:left;cursor:pointer}
button.lg:hover{background:var(--surface-2)}
button.lg[aria-pressed=false]{text-decoration:line-through;color:var(--ink-2)}
button.lg[aria-pressed=false] .sw{background:transparent!important;outline:2px solid var(--ink-2);outline-offset:-2px}
.sw{width:11px;height:11px;border-radius:50%;flex:0 0 11px;display:inline-block}
.lgh{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--label);font-weight:600;margin:16px 0 6px}
.lgh small{font-size:13px;text-transform:none;letter-spacing:0;font-weight:500;color:var(--ink-2);margin-left:4px}
.tl{list-style:none;margin:0;padding:0}
.tl li{display:grid;grid-template-columns:100px minmax(0,1fr);gap:12px;padding:8px 6px;margin:0 -6px;border-bottom:1px solid var(--line-2);font-size:14px;line-height:1.45;cursor:pointer;border-radius:6px}
.tl li:hover{background:var(--surface-2)}
.tl .when{font:500 13px/1.45 var(--f-mono);color:var(--label);font-variant-numeric:tabular-nums}
.tl .tag{display:block;font:500 13px/1.45 var(--f-mono);color:var(--ink-2)}
.tl .tt{color:var(--ink);overflow-wrap:anywhere}
.hint2{font-size:14px;color:var(--ink-2);margin:12px 0 0;line-height:1.5}
#tip{position:fixed;pointer-events:none;background:var(--raised);border:1px solid var(--line);border-radius:11px;box-shadow:var(--shadow);padding:10px 12px;font-size:13.5px;max-width:min(340px,calc(100vw - 24px));display:none;z-index:40}
#tip .t{font-weight:600;margin-bottom:3px;color:var(--ink);overflow-wrap:anywhere}
#tip .m{color:var(--ink-2);font-size:13px;line-height:1.55;overflow-wrap:anywhere}
#tip .m b{color:var(--ink);font-weight:600}
/* notes list + reader */
.list{width:320px;flex:0 0 320px;border-right:1px solid var(--line-2);overflow-y:auto;padding:12px 10px 40px;background:var(--surface);scrollbar-width:thin}
.list .sect{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--label);margin:16px 8px 5px;font-weight:600;display:flex}
.list .sect .n{margin-left:auto;font-weight:500;color:var(--ink-2)}
.row{padding:6px 9px;border-radius:8px;cursor:pointer;display:flex;gap:9px;align-items:center;font-size:14px;color:var(--ink);transition:background .1s}
.row:hover{background:var(--surface-2)}
.row.on{background:var(--acc-soft);font-weight:600;box-shadow:inset 3px 0 0 var(--acc)}
.row .sw{width:9px;height:9px;flex:0 0 9px}
.row .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#reader{flex:1;overflow-y:auto;padding:34px 40px 70px;scrollbar-width:thin}
#reader .inner{max-width:760px}
#reader h1.nt{font:600 30px/1.2 var(--f-display);margin:0 0 4px;letter-spacing:.01em;overflow-wrap:anywhere}
#reader .path{color:var(--ink-2);font-size:13.5px;margin-bottom:14px;overflow-wrap:anywhere;font-family:var(--f-mono)}
#reader .acts{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px}
.btn{appearance:none;border:1px solid var(--line);background:var(--surface);border-radius:8px;padding:6px 12px;font-size:14px;cursor:pointer;color:var(--ink)}
.btn:hover{border-color:var(--acc)}.btn.bad{color:var(--bad);border-color:currentColor}
.conn{margin:0 0 22px;padding:12px 14px;border:1px solid var(--line-2);border-radius:12px;background:var(--surface)}
.conn .k{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--label);font-weight:600;margin:8px 0 6px}
.conn .k:first-child{margin-top:0}
.md{font-size:15.5px;line-height:1.65}
.md h1,.md h2,.md h3,.md h4,.md h5,.md h6{font-family:var(--f-display);line-height:1.25;margin:26px 0 10px}
.md h1{font-size:24px}.md h2{font-size:20px;border-bottom:1px solid var(--line-2);padding-bottom:5px}.md h3{font-size:17px}.md h4,.md h5,.md h6{font-size:15.5px}
.md a{color:var(--acc);text-decoration:none;cursor:pointer}.md a:hover{text-decoration:underline}
.md a.wl{border-bottom:1px dotted var(--acc)}.md a.wl.dead{color:var(--bad);border-color:var(--bad)}
.md pre{background:var(--surface-2);border:1px solid var(--line-2);border-radius:10px;padding:12px 14px;overflow:auto}
.md pre code{border:0;background:0;padding:0}
.md blockquote{border-left:3px solid var(--acc);margin:10px 0;padding:2px 14px;color:var(--ink-2)}
.md ul{padding-left:22px}
#empty{display:grid;place-items:center;height:100%;color:var(--ink-2);font-size:15px;text-align:center;padding:20px}
/* primitives */
.kpi{display:flex;flex-wrap:wrap;gap:9px;margin:0 0 6px}
.kpi .k{background:var(--surface);border:1px solid var(--line-2);border-radius:12px;padding:11px 15px;min-width:110px}
.kpi .k b{display:block;font:600 28px/1.15 var(--f-display);font-variant-numeric:tabular-nums}
.kpi .k span{font-size:13px;color:var(--ink-2);text-transform:uppercase;letter-spacing:.06em;font-weight:600}
.kpi .k.bad b{color:var(--bad)}
.chip{display:inline-flex;align-items:center;gap:6px;background:var(--surface-2);border:1px solid var(--line-2);border-radius:99px;padding:4px 11px;margin:0 6px 6px 0;font-size:13.5px;color:var(--ink);cursor:pointer;transition:border-color .1s;max-width:100%;overflow-wrap:anywhere}
.chip:hover{border-color:var(--acc)}
.chip.bad{color:var(--bad);border-color:currentColor;cursor:default}
.chip.imp{border-style:dashed;border-color:var(--line)}
.chip small{color:var(--ink-2);font-size:13px}
.card{background:var(--surface);border:1px solid var(--line-2);border-radius:14px;padding:16px 18px;margin-bottom:10px;max-width:640px}
.card h3{margin:0 0 5px;font-size:16px;font-weight:600}
.card .s{color:var(--ink-2);font-size:14px}.card .p{color:var(--ink-2);font-size:14px;margin-top:2px;overflow-wrap:anywhere;font-family:var(--f-mono)}
.card .foot{margin-top:10px}
.badge{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--ink-2);border:1px solid var(--line);border-radius:99px;padding:2px 9px;font-weight:600}
h2.vh{margin:34px 0 6px;font:600 15px var(--f-display);letter-spacing:.14em;text-transform:uppercase;color:var(--label)}
h2.vh:first-child{margin-top:0}
.hint{color:var(--ink-2);font-size:14px;margin:0 0 14px;max-width:680px;line-height:1.6}
code{background:var(--surface-2);border:1px solid var(--line-2);border-radius:6px;padding:2px 7px;color:var(--ink);overflow-wrap:anywhere}
#toast{position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:var(--raised);border:1px solid var(--line);border-radius:12px;padding:12px 18px;font-size:14px;display:none;z-index:30;max-width:min(600px,calc(100vw - 24px));box-shadow:var(--shadow)}
#toast code{display:inline-block;margin:6px 0}
/* narrow windows: the columns stack and the page scrolls, as in Cortex View */
@media (max-width:1100px){
  #v-map.on{display:block;overflow-y:auto}
  #mapc{height:560px;border-bottom:1px solid var(--line-2)}
  .col{overflow:visible;min-height:auto}#ovl{border-right:0;border-bottom:1px solid var(--line-2)}#ovr{border-left:0}
  #top{gap:10px;padding:0 12px}#q{width:160px}
}
@media (max-width:720px){
  #top{flex-wrap:wrap;gap:8px 10px;padding:8px 12px}
  #brand{order:1;min-width:0}
  #theme{order:2;margin-left:auto}
  #q{order:3;flex:1 1 100%;width:auto;min-width:0;margin-left:0}
  #tabs{order:4;flex:1 1 100%;flex-wrap:wrap}
  #mapc{height:500px}
  #hud{padding:8px 12px;gap:6px 8px}
  #hud .zm{margin-left:0}
  .col{padding:18px 14px 24px}
  #vit{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}
  #vit .vv{font-size:30px}#vit .vv.sm{font-size:19px}
  .pane{padding:18px 14px 44px}
  #v-notes.on{flex-direction:column}
  .list{width:auto;flex:0 0 38%;border-right:0;border-bottom:1px solid var(--line-2)}
  #reader{padding:20px 14px 44px}
}
</style></head><body>
<div id="top"><div id="brand"><b>CORTEX</b><span>· vault</span></div>
<nav id="tabs" role="tablist" aria-label="Views"><button type="button" class="tab on" role="tab" aria-selected="true" data-v="map">Map</button><button type="button" class="tab" role="tab" aria-selected="false" data-v="notes">Notes</button><button type="button" class="tab" role="tab" aria-selected="false" data-v="repos">Repos</button><button type="button" class="tab" role="tab" aria-selected="false" data-v="gaps">Gaps</button></nav>
<input id="q" placeholder="Search notes…  /" aria-label="Search notes" autocomplete="off" spellcheck="false"/>
<button type="button" id="theme">Theme</button></div>
<div id="main">
<div class="view on" id="v-map"><aside class="col" id="ovl" aria-label="Vault vitals"></aside><section id="mapc" aria-label="Note graph"><div id="hud"></div><div id="cvwrap"><canvas id="cv" tabindex="0" role="img" aria-label="Note graph"></canvas><div id="cap"></div></div></section><aside class="col" id="ovr" aria-label="Legend and recent notes"></aside></div>
<div class="view" id="v-notes"><div class="list" id="nlist"></div><div id="reader"><div id="empty">Pick a note on the left, or click a point on the Map.</div></div></div>
<div class="view" id="v-repos"><div class="pane" id="rpane"></div></div>
<div class="view" id="v-gaps"><div class="pane" id="gpane"></div></div>
</div><div id="tip"></div><div id="toast" role="status"></div><script>
HTMLA
# "</" inside the inline script would end it early (a note that quotes "</script>"): "<\/" is the
# same string to JSON and to JavaScript, and sed treats the replacement the same everywhere.
printf 'const DATA=%s;\n' "$DATA" | sed 's#</#<\\/#g' >> "$OUT"
cat >> "$OUT" <<'HTMLB'
const D=DATA,S=D.stats,root=document.documentElement,ce=s=>document.getElementById(s);
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
function slug(s){return s.toLowerCase().replace(/\.md$/,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');}
const fmt=n=>Number(n).toLocaleString('en-US'),plural=(n,w)=>fmt(n)+' '+w+(n===1?'':'s');
const css=v=>getComputedStyle(root).getPropertyValue(v).trim();
const REDUCED=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion:reduce)').matches;
const NOTE=new Map(D.nodes.filter(n=>n.real).map(n=>[n.id,n]));
// Connections by note: real links out and in, implicit ones either way.
const OUTS=new Map(),INS=new Map(),IMP=new Map();const push=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v);};
for(const e of D.edges){if(e.kind==='link'){push(OUTS,e.source,e.target);push(INS,e.target,e.source);}
  else{push(IMP,e.source,{id:e.target,kind:e.kind,dir:'out'});push(IMP,e.target,{id:e.source,kind:e.kind,dir:'in'});}}
const GS=String(S.generated||''),GEN=/^\d{8}-\d{6}$/.test(GS)?GS.slice(0,4)+'-'+GS.slice(4,6)+'-'+GS.slice(6,8)+' '+GS.slice(9,11)+':'+GS.slice(11,13):'not recorded';
function showToast(h){const t=ce('toast');t.innerHTML=h;t.style.display='block';clearTimeout(t._h);t._h=setTimeout(()=>t.style.display='none',9000);}
function copyRemove(file,label){const cmd='bash tools/cortex-rm.sh "'+file+'"';const done=()=>showToast('To remove <b>'+esc(label)+'</b> — paste in your terminal (archives it + de-links references, then refreshes):<br><code>'+esc(cmd)+'</code><br><span style="color:var(--ink-2)">copied to clipboard</span>');if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(cmd).then(done,done);}else done();}

// ---- tabs ----
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>showTab(t.dataset.v));
function showTab(v){document.querySelectorAll('.tab').forEach(t=>{const on=t.dataset.v===v;t.classList.toggle('on',on);t.setAttribute('aria-selected',on);});
  document.querySelectorAll('.view').forEach(x=>x.classList.remove('on'));ce('v-'+v).classList.add('on');hideTip();if(v==='map'){resize();kick(.05);}}

// ---- markdown → html (compact) ----
function md(t){let h=esc(t);
  h=h.replace(/```([\s\S]*?)```/g,(m,c)=>'<pre><code>'+c.replace(/^\n/,'')+'</code></pre>');
  h=h.replace(/^###### (.*)$/gm,'<h6>$1</h6>').replace(/^##### (.*)$/gm,'<h5>$1</h5>').replace(/^#### (.*)$/gm,'<h4>$1</h4>').replace(/^### (.*)$/gm,'<h3>$1</h3>').replace(/^## (.*)$/gm,'<h2>$1</h2>').replace(/^# (.*)$/gm,'<h1>$1</h1>');
  h=h.replace(/^&gt; (.*)$/gm,'<blockquote>$1</blockquote>');
  h=h.replace(/\[\[([^\]|]+)(\|([^\]]+))?\]\]/g,(m,t,_,a)=>'<a class="wl" data-id="'+slug(t)+'">'+(a||t)+'</a>');
  // Only http, https, mailto and relative targets become links: a note is text from anywhere, and a
  // javascript: or data: href would run in the page. Anything else is left as its text.
  h=h.replace(/\[([^\]]+)\]\(([^)]+)\)/g,(m,t,u)=>/^(https?:|mailto:)/i.test(u)||!/^[a-z][a-z0-9+.-]*:/i.test(u)?'<a href="'+u+'" target="_blank" rel="noopener">'+t+'</a>':t);
  h=h.replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>').replace(/`([^`]+)`/g,'<code>$1</code>');
  h=h.replace(/^\s*[-*] (.*)$/gm,'<li>$1</li>');h=h.replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g,'<ul>$1</ul>');
  h=h.replace(/^(?!<[hupbl])(.+)$/gm,'<p>$1</p>');return h;}
const chip=(id,extra,cls)=>{const n=NOTE.get(id);return '<span class="chip'+(cls?' '+cls:'')+(n?'':' bad')+'"'+(n?' data-id="'+esc(id)+'"':'')+'>'+esc(n?n.label:id)+(extra?' <small>'+esc(extra)+'</small>':'')+'</span>';};
function chainStep(n,dir){const l=(IMP.get(n.id)||[]).find(c=>c.kind==='chain'&&c.dir===dir);return l?l.id:null;}
function openNote(id){const n=NOTE.get(id);if(!n)return;showTab('notes');
  const outs=OUTS.get(id)||[],ins=INS.get(id)||[],imp=(IMP.get(id)||[]).filter(c=>c.kind==='mention');
  const prev=chainStep(n,'in'),next=chainStep(n,'out');
  let h='<div class="inner"><h1 class="nt">'+esc(n.label)+'</h1><div class="path">'+esc(n.file)+'</div><div class="acts">';
  if(prev)h+='<button type="button" class="btn" data-id="'+esc(prev)+'" aria-label="Previous in '+esc(n.folder)+'">← '+esc(NOTE.get(prev).label)+'</button>';
  if(next)h+='<button type="button" class="btn" data-id="'+esc(next)+'" aria-label="Next in '+esc(n.folder)+'">'+esc(NOTE.get(next).label)+' →</button>';
  h+='<button type="button" class="btn bad rm" data-file="'+esc(n.file)+'" data-label="'+esc(n.label)+'">Remove this note</button></div>';
  if(outs.length||ins.length||imp.length){h+='<div class="conn">';
    if(outs.length)h+='<div class="k">Links to · '+outs.length+'</div>'+outs.map(x=>chip(x)).join('');
    if(ins.length)h+='<div class="k">Linked from · '+ins.length+'</div>'+ins.map(x=>chip(x)).join('');
    // A project named in 50 dailies would bury the note under its chips: the newest 12, then a button.
    if(imp.length){const ic=imp.slice().sort((a,b)=>b.id.localeCompare(a.id)).map(c=>chip(c.id,c.dir==='out'?'named here':'names this','imp'));
      h+='<div class="k">Implicit · mentions · '+imp.length+'</div>'+ic.slice(0,12).join('')
        +(ic.length>12?'<span class="more" hidden>'+ic.slice(12).join('')+'</span><button type="button" class="chip" data-more>Show all '+ic.length+'</button>':'');}
    h+='</div>';}
  else if(!prev&&!next)h+='<p class="hint">No links in or out, real or implicit. Link it from a related note or a map of content.</p>';
  h+='<div class="md">'+md(n.body||'_(empty)_')+'</div></div>';
  const r=ce('reader');r.innerHTML=h;
  r.querySelectorAll('a.wl').forEach(a=>{if(!NOTE.has(a.dataset.id))a.classList.add('dead');a.onclick=e=>{e.preventDefault();openNote(a.dataset.id);};});
  r.querySelectorAll('[data-id]:not(a)').forEach(b=>b.onclick=()=>openNote(b.dataset.id));
  const mb=r.querySelector('[data-more]');if(mb)mb.onclick=()=>{r.querySelector('.more').hidden=false;mb.remove();};
  const rb=r.querySelector('.rm');if(rb)rb.onclick=()=>copyRemove(rb.dataset.file,rb.dataset.label);
  r.scrollTop=0;document.querySelectorAll('#nlist .row').forEach(x=>x.classList.toggle('on',x.dataset.id===id));}

// ---- notes list ----
const ORDER=['Map','Context','Knowledge','Projects','Areas','References','Decisions','Daily','Resources','Inbox'];
const LAYERS=[...new Set(D.nodes.map(n=>n.layer))].sort((a,b)=>{const ia=ORDER.indexOf(a),ib=ORDER.indexOf(b);return (ia<0?99:ia)-(ib<0?99:ib)||a.localeCompare(b);});
function buildList(q){const L=ce('nlist');L.innerHTML='';const by={};
  D.nodes.filter(n=>n.real&&(!q||n.label.toLowerCase().includes(q)||(n.body||'').toLowerCase().includes(q))).forEach(n=>{(by[n.layer]=by[n.layer]||[]).push(n);});
  LAYERS.filter(l=>by[l]).forEach(l=>{const h=document.createElement('div');h.className='sect';h.innerHTML=esc(l)+'<span class="n">'+by[l].length+'</span>';L.appendChild(h);
    by[l].sort((a,b)=>(b.date&&a.date)?b.date.localeCompare(a.date)||a.file.localeCompare(b.file):(b.deg-a.deg)||a.label.localeCompare(b.label)).forEach(n=>{const d=document.createElement('div');d.className='row';d.dataset.id=n.id;
      d.innerHTML='<span class="sw" style="background:'+n.color+'"></span><span class="nm">'+esc(n.label)+'</span>';d.onclick=()=>openNote(n.id);L.appendChild(d);});});
  if(!L.children.length)L.innerHTML='<p class="hint" style="padding:8px">No note matches.</p>';}

// ---- repos ----
function buildRepos(){let h='<h2 class="vh">Registered repositories</h2>';
  if(!D.repos.length)h+='<div class="hint">None yet. Run <code>cortex-init --register-to-vault</code> in a repo.</div>';
  D.repos.forEach(r=>{h+='<div class="card"><h3>'+esc(r.name)+'</h3><div class="s">'+esc(r.stack||'stack not recorded')+'</div><div class="p">'+esc(r.path||'')+'</div><div class="foot"><span class="badge">'+esc(r.status||'active')+'</span></div></div>';});
  ce('rpane').innerHTML=h;}

// ---- gaps ----
function buildGaps(){const p=ce('gpane'),orph=D.nodes.filter(n=>n.real&&n.deg===0),iso=orph.filter(n=>!n.ideg);
  let h='<div class="kpi"><div class="k"><b>'+fmt(S.notes)+'</b><span>notes</span></div><div class="k"><b>'+fmt(S.links)+'</b><span>wikilinks</span></div><div class="k"><b>'+fmt(S.implicit)+'</b><span>implicit</span></div><div class="k'+(orph.length?' bad':'')+'"><b>'+fmt(orph.length)+'</b><span>orphans</span></div><div class="k'+(S.dead?' bad':'')+'"><b>'+fmt(S.dead)+'</b><span>dead links</span></div></div>';
  h+='<h2 class="vh" style="margin-top:28px">Isolated — no link of any kind</h2><div class="hint">Not even a date chain or a mention connects these. They are the first to link into a map of content.</div>';
  h+=iso.length?iso.map(n=>chip(n.id)).join(''):'<span class="hint">None — every note has at least an implicit link.</span>';
  h+='<h2 class="vh">Orphan notes — no [[link]] in or out</h2><div class="hint">Implicit links help you read the map but fix nothing: only a real [[link]] makes a note reachable from another. Link each into a map of content or a related note (run <code>/audit-notes graph</code>).</div>';
  h+=orph.length?orph.map(n=>chip(n.id,n.ideg?plural(n.ideg,'implicit link'):'')).join(''):'<span class="hint">None — every note is connected.</span>';
  const co=S.collisions||[];
  h+='<h2 class="vh">Notes sharing a name</h2><div class="hint">A bare [[name]] opens the first note of each pair; the other is keyed by its path. Link it as [[folder/name]], or rename one.</div>';
  h+=co.length?co.map(c=>'<div style="margin:0 0 6px">'+chip(c.id,c.owner+' — opens')+chip(c.as,c.file)+'</div>').join(''):'<span class="hint">None.</span>';
  h+='<h2 class="vh">Dead links to fix</h2><div class="hint">Links pointing at notes that don\'t exist. Create the note, fix the typo, or remove the link.</div>';
  h+=S.dead?S.deadList.map(t=>'<span class="chip bad">'+esc(t)+'</span>').join(''):'<span class="hint">None.</span>';
  p.innerHTML=h;p.querySelectorAll('.chip[data-id]').forEach(el=>el.onclick=()=>openNote(el.dataset.id));}

// ---- vitals (left) and legend, recent, hubs (right) ----
function vital(k,aside,body){return '<div class="vt"><div class="vk">'+esc(k)+(aside?'<span class="aside">'+aside+'</span>':'')+'</div>'+body+'</div>';}
function vitals(){const real=D.nodes.filter(n=>n.real),linked=real.filter(n=>n.deg>0||n.ideg>0).length,pct=real.length?Math.round(linked/real.length*100):0;
  const folders=new Set(real.map(n=>n.folder)).size;
  let h='<h2 class="sh">Vault vitals</h2><div id="vit">';
  h+=vital('Notes',plural(folders,'folder'),'<div class="vv">'+fmt(S.notes)+'</div>');
  h+=vital('Links',fmt(S.chain)+' chain · '+fmt(S.mention)+' mention','<div class="vv">'+fmt(S.links)+'<small>+'+fmt(S.implicit)+' implicit</small></div>');
  h+=vital('Dead links','','<div class="vv'+(S.dead?' bad':'')+'">'+fmt(S.dead)+'</div>');
  h+=vital('Orphans','no [[link]]','<div class="vv">'+fmt(S.orphans.length)+'</div><div class="spark-x"><span>'+fmt(S.isolated)+' still isolated counting implicit links</span></div>');
  h+=vital('Connected',fmt(linked)+' of '+fmt(real.length),'<div class="vv">'+pct+'<small>%</small></div><div class="bar" role="img" aria-label="'+pct+' percent of notes have a link"><i style="width:'+pct+'%"></i></div>');
  h+=vital('Generated','local time','<div class="vv sm">'+esc(GEN)+'</div>');
  ce('ovl').innerHTML=h+'</div>';}
const line=(dash,cap)=>'<svg width="34" height="12" aria-hidden="true"><line x1="3" y1="6" x2="31" y2="6" stroke="currentColor" stroke-width="2.6" stroke-linecap="'+cap+'"'+(dash?' stroke-dasharray="'+dash+'"':'')+'/></svg>';
function rightCol(){let h='<h2 class="sh">Legend</h2>';
  const row=(col,svg,t,n)=>'<div class="lg"><span style="color:'+col+';display:flex">'+svg+'</span><span>'+t+'</span><span class="ct">'+fmt(n)+'</span></div>';
  h+=row('var(--ink-2)',line('','butt'),'[[wikilink]]',S.links);
  h+=row('var(--acc)',line('7 5','butt'),'date chain — the next note in its folder',S.chain);
  h+=row('var(--acc)',line('.5 6','round'),'mention — names a project or area',S.mention);
  h+=row('var(--bad)',line('','butt'),'dead link, to a missing note',S.dead);
  h+='<div class="lgh">Folders<small>click to hide</small></div>';
  const cnt={};D.nodes.forEach(n=>cnt[n.layer]=(cnt[n.layer]||0)+1);
  h+=LAYERS.map(l=>{const c=(D.nodes.find(n=>n.layer===l)||{}).color;return '<button type="button" class="lg" aria-pressed="true" data-layer="'+esc(l)+'"><span class="sw" style="background:'+c+'"></span><span>'+esc(l)+'</span><span class="ct">'+cnt[l]+'</span></button>';}).join('');
  const dated=D.nodes.filter(n=>n.real&&n.date).sort((a,b)=>b.date.localeCompare(a.date)||a.file.localeCompare(b.file)).slice(0,10);
  h+='<h2 class="sh gap">Recent <small>dated notes</small></h2>';
  h+=dated.length?'<ol class="tl">'+dated.map(n=>'<li data-id="'+esc(n.id)+'"><span class="when">'+esc(n.date)+'</span><span><span class="tag">'+esc(n.folder)+'</span><span class="tt">'+esc(n.label)+'</span></span></li>').join('')+'</ol>':'<p class="hint2">No dated notes. A note whose file name starts YYYY-MM-DD lands here and on the timeline strip.</p>';
  const hubs=D.nodes.filter(n=>n.real&&n.deg>0).sort((a,b)=>b.deg-a.deg||a.label.localeCompare(b.label)).slice(0,8);
  h+='<h2 class="sh gap">Hubs <small>most wikilinks</small></h2>';
  h+=hubs.length?'<ol class="tl">'+hubs.map(n=>'<li data-id="'+esc(n.id)+'"><span class="when">'+plural(n.deg,'link')+'</span><span class="tt">'+esc(n.label)+'</span></li>').join('')+'</ol>':'<p class="hint2">No wikilinks yet.</p>';
  const r=ce('ovr');r.innerHTML=h;
  r.querySelectorAll('li[data-id]').forEach(li=>li.onclick=()=>openNote(li.dataset.id));
  r.querySelectorAll('button[data-layer]').forEach(b=>b.onclick=()=>{const l=b.dataset.layer,off=!hiddenLayers.has(l);
    if(off)hiddenLayers.add(l);else hiddenLayers.delete(l);b.setAttribute('aria-pressed',!off);refilter();});}

// ---- the graph ----
// Dated notes sit on a timeline strip under the graph, one lane per folder, placed by date and
// pinned; everything else is laid out by a small force simulation above it. Positions are seeded
// from a hash of the note ids, never Math.random, so the same vault opens as the same map.
const cv=ce('cv'),ctx=cv.getContext('2d'),tip=ce('tip');
const opt={imp:true,hide:false,strip:true},hiddenLayers=new Set();
let seed=2166136261>>>0;for(const s of D.nodes.map(n=>n.id).sort()){for(let i=0;i<s.length;i++){seed^=s.charCodeAt(i);seed=Math.imul(seed,16777619)>>>0;}}
const rnd=()=>{seed=(seed+0x6D2B79F5)>>>0;let t=seed;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
const N=D.nodes.map(n=>({...n,x:0,y:0,vx:0,vy:0,pin:false,on:true,seeded:false,
  rad:n.real===false?4:3.5+Math.min(8,Math.sqrt(n.deg)*2.2),w:n.deg+.5*(n.ideg||0),t:n.date?Date.parse(n.date+'T00:00:00Z'):NaN}));
const NM=new Map(N.map(n=>[n.id,n]));
const E=D.edges.map(e=>({s:NM.get(e.source),t:NM.get(e.target),k:e.kind||'link'})).filter(e=>e.s&&e.t);
const ADJ=new Map(N.map(n=>[n,[]]));for(const e of E){ADJ.get(e.s).push(e);ADJ.get(e.t).push(e);}
const LANES=(()=>{const c={};N.forEach(n=>{if(n.date&&n.real&&!isNaN(n.t))c[n.folder]=(c[n.folder]||0)+1;});return Object.keys(c).sort((a,b)=>c[b]-c[a]||a.localeCompare(b)).map(f=>({f,n:c[f]}));})();
const TS=N.filter(n=>n.date&&!isNaN(n.t)).map(n=>n.t),T0=TS.length?Math.min(...TS):0,T1=TS.length?Math.max(...TS):1;
const LANE=30,STRIPX0=120,MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
let W=0,H=0,dpr=1,tx=0,ty=0,scale=1,alpha=1,hover=null,sel=null,query='',running=false,AN=[],AE=[],stripTop=0,LABELS=[];
let T={},sprite=null;
function retheme(){T={glow:css('--glow'),hot:css('--glow-hot'),edge:css('--edge'),bg:css('--bg'),ink:css('--ink'),ink2:css('--ink-2'),
  label:css('--label'),bad:css('--bad'),band:css('--band'),blend:css('--blend'),ui:css('--f-ui')};sprite=makeSprite();paintToggle();draw();}
function makeSprite(){const c=document.createElement('canvas');c.width=64;c.height=64;const g=c.getContext('2d');if(!g)return c;
  const gr=g.createRadialGradient(32,32,0,32,32,32);gr.addColorStop(0,'rgba('+T.hot+',.85)');gr.addColorStop(.2,'rgba('+T.glow+',.55)');
  gr.addColorStop(.55,'rgba('+T.glow+',.14)');gr.addColorStop(1,'rgba('+T.glow+',0)');g.fillStyle=gr;g.fillRect(0,0,64,64);return c;}
const vis=n=>!hiddenLayers.has(n.layer)&&(!opt.hide||n.deg>0||(opt.imp&&n.ideg>0));
const visE=e=>(e.k==='link'||opt.imp)&&e.s.on&&e.t.on;
const stripOn=()=>opt.strip&&LANES.length>0;
function laneY(f){const i=LANES.findIndex(l=>l.f===f);return stripTop+18+i*LANE+LANE/2;}
function timeX(t){return STRIPX0+(T1>T0?(t-T0)/(T1-T0):.5)*Math.max(40,W-STRIPX0-28);}
function layoutStrip(){stripTop=stripOn()?H-(18+LANES.length*LANE+40):H;
  for(const n of N){const p=stripOn()&&n.date&&n.real&&!isNaN(n.t);
    if(p){n.x=timeX(n.t);n.y=laneY(n.folder);n.vx=n.vy=0;}
    else if(n.pin||!n.seeded){const a=rnd()*6.2832,r=Math.sqrt(rnd())*Math.min(W,stripTop)*.36;n.x=W/2+Math.cos(a)*r;n.y=stripTop/2+Math.sin(a)*r;n.seeded=true;}
    n.pin=p;}}
function refilter(){for(const n of N)n.on=vis(n);AN=N.filter(n=>n.on);AE=E.filter(visE);hud();layoutStrip();kick(.8);}
function step(){const fl=AN.filter(n=>!n.pin),cx=W/2,cy=stripTop/2,rep=2400;
  for(let i=0;i<fl.length;i++){const a=fl[i];for(let j=i+1;j<fl.length;j++){const b=fl[j];let dx=a.x-b.x,dy=a.y-b.y,d2=dx*dx+dy*dy;if(d2<25)d2=25;
      const d=Math.sqrt(d2),f=rep/d2*alpha;dx/=d;dy/=d;a.vx+=dx*f;a.vy+=dy*f;b.vx-=dx*f;b.vy-=dy*f;}
    a.vx+=(cx-a.x)*.004*alpha;a.vy+=(cy-a.y)*.006*alpha;}
  for(const e of AE){if(e.s.pin&&e.t.pin)continue;
    const len=e.k==='link'?70:e.k==='chain'?60:150,k=e.k==='link'?.035:e.k==='chain'?.02:.003;
    let dx=e.t.x-e.s.x,dy=e.t.y-e.s.y,d=Math.sqrt(dx*dx+dy*dy)||.01,f=(d-len)*k*alpha;dx/=d;dy/=d;
    if(!e.s.pin&&e.s!==drag){e.s.vx+=dx*f;e.s.vy+=dy*f;}if(!e.t.pin&&e.t!==drag){e.t.vx-=dx*f;e.t.vy-=dy*f;}}
  const top=24,bot=Math.max(top,stripTop-24);
  for(const n of fl){if(n===drag)continue;n.vx*=.8;n.vy*=.8;n.x+=n.vx;n.y+=n.vy;
    if(n.x<16)n.x=16;if(n.x>W-16)n.x=W-16;if(n.y<top)n.y=top;if(n.y>bot)n.y=bot;}
  alpha*=.985;}
function kick(a){alpha=Math.max(alpha,a);if(!W)return;if(REDUCED){while(alpha>.02)step();draw();return;}if(!running){running=true;requestAnimationFrame(tick);}}
function tick(){if(!W||!ce('v-map').classList.contains('on')){running=false;return;}step();draw();if(alpha>.02||drag)requestAnimationFrame(tick);else running=false;}
// A new size rescales the free notes with the canvas: a layout made at 1600px wide and kept as is
// on a phone leaves the graph off the right edge.
let lastW=0,lastTop=0;
function resize(){const r=cv.getBoundingClientRect();if(!r.width||!r.height)return;const first=!lastW;
  dpr=Math.min(window.devicePixelRatio||1,2);W=r.width;H=r.height;cv.width=Math.round(W*dpr);cv.height=Math.round(H*dpr);
  layoutStrip();
  if(first){for(let i=0;i<260;i++)step();}
  else if(W!==lastW||stripTop!==lastTop){const fx=W/lastW,fy=stripTop/(lastTop||stripTop);for(const n of N)if(!n.pin){n.x*=fx;n.y*=fy;}kick(.2);}
  lastW=W;lastTop=stripTop;draw();}
const toS=(x,y)=>[x*scale+tx,y*scale+ty],toW=(x,y)=>[(x-tx)/scale,(y-ty)/scale];
const matches=n=>!!query&&(n.label.toLowerCase().includes(query)||n.id.includes(query));
function nbrs(n){const s=new Set([n]);for(const e of ADJ.get(n))if(visE(e)){s.add(e.s);s.add(e.t);}return s;}
// Labels are placed in screen space after the graph, biggest note first, and a label whose box
// would touch one already placed is skipped, so none overlap at any zoom. Dated notes on the strip
// carry none until pointed at; the strip has its own lane names and month ticks.
function draw(){if(!W||!ctx||!sprite)return;const add=T.blend==='lighter',focus=hover||sel,NB=focus?nbrs(focus):null;
  const dimN=n=>(NB&&!NB.has(n))||(query&&!matches(n));
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);
  const amb=ctx.createRadialGradient(W/2,stripTop*.45,0,W/2,stripTop*.45,Math.max(W,stripTop)*.7);
  amb.addColorStop(0,'rgba('+T.glow+','+(add?.13:.06)+')');amb.addColorStop(1,'rgba('+T.glow+',0)');ctx.fillStyle=amb;ctx.fillRect(0,0,W,H);
  const placed=[];
  ctx.save();ctx.setTransform(dpr*scale,0,0,dpr*scale,dpr*tx,dpr*ty);const lw=1/scale;
  if(stripOn()){ctx.fillStyle=T.band;for(const l of LANES){const y=laneY(l.f);ctx.fillRect(STRIPX0-12,y-LANE/2+2,W-STRIPX0+6,LANE-4);}}
  const stroke=(list,style,width,dash,cap)=>{if(!list.length)return;ctx.strokeStyle=style;ctx.lineWidth=width*lw;ctx.setLineDash(dash.map(v=>v*lw));ctx.lineCap=cap;ctx.beginPath();
    for(const e of list){ctx.moveTo(e.s.x,e.s.y);ctx.lineTo(e.t.x,e.t.y);}ctx.stroke();};
  const live=e=>e.s.real!==false&&e.t.real!==false,touches=e=>e.s===focus||e.t===focus;
  const base=AE.filter(e=>live(e)&&(!focus||touches(e))),faint=focus?AE.filter(e=>live(e)&&!touches(e)):[];
  stroke(faint,'rgba('+T.edge+','+(add?.1:.12)+')',1,[],'butt');
  stroke(base.filter(e=>e.k==='chain'),focus?'rgba('+T.hot+',.9)':'rgba('+T.glow+','+(add?.55:.6)+')',focus?1.8:1.4,[5,4],'butt');
  stroke(base.filter(e=>e.k==='mention'),focus?'rgba('+T.hot+',.9)':'rgba('+T.glow+','+(add?.3:.34)+')',focus?2.2:1.6,[.5,5],'round');
  stroke(base.filter(e=>e.k==='link'),'rgba('+T.edge+','+(focus?.95:add?.5:.55)+')',focus?1.8:1.2,[],'butt');
  stroke(AE.filter(e=>!live(e)),T.bad,1.2,[],'butt');
  ctx.setLineDash([]);
  ctx.globalCompositeOperation=add?'lighter':'source-over';
  for(const n of AN){ctx.globalAlpha=dimN(n)?.2:1;const s=n.rad*2.4+5*Math.sqrt(n.w);ctx.drawImage(sprite,n.x-s,n.y-s,s*2,s*2);}
  ctx.globalCompositeOperation='source-over';
  for(const n of AN){ctx.globalAlpha=dimN(n)?.25:1;ctx.beginPath();ctx.arc(n.x,n.y,n.rad,0,6.2832);
    if(n.real===false){ctx.lineWidth=1.6*lw;ctx.strokeStyle=T.bad;ctx.stroke();}
    else{ctx.fillStyle=n.color;ctx.fill();ctx.lineWidth=lw;ctx.strokeStyle=T.bg;ctx.stroke();}
    if(matches(n)||n===focus){ctx.lineWidth=2.2*lw;ctx.strokeStyle=T.ink;ctx.beginPath();ctx.arc(n.x,n.y,n.rad+4*lw,0,6.2832);ctx.stroke();}}
  ctx.globalAlpha=1;ctx.restore();
  // strip furniture — lane names and month ticks — in screen space, then the node labels
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.lineJoin='round';
  const halo=(t,x,y,col)=>{ctx.lineWidth=4;ctx.strokeStyle=T.bg;ctx.strokeText(t,x,y);ctx.fillStyle=col;ctx.fillText(t,x,y);};
  const free=r=>!placed.some(p=>r.x<p.x+p.w&&p.x<r.x+r.w&&r.y<p.y+p.h&&p.y<r.y+r.h);
  if(stripOn()){ctx.font='600 13px '+T.ui;ctx.textBaseline='middle';ctx.textAlign='left';
    for(const l of LANES){const sy=toS(0,laneY(l.f))[1],t=l.f+' · '+l.n,w=ctx.measureText(t).width,r={x:7,y:sy-10,w:w+6,h:20};
      if(sy<10||sy>H-10||!free(r))continue;halo(t,10,sy,T.label);placed.push(r);}
    ctx.font='500 13px '+T.ui;ctx.textAlign='center';
    const ty0=toS(0,laneY(LANES[LANES.length-1].f)+LANE/2+16)[1];const d0=new Date(T0);
    let m=new Date(Date.UTC(d0.getUTCFullYear(),d0.getUTCMonth(),1)),first=true;
    while(m.getTime()<=T1){const sx=toS(timeX(Math.max(T0,m.getTime())),0)[0],
        t=MON[m.getUTCMonth()]+(first||m.getUTCMonth()===0?' '+m.getUTCFullYear():''),w=ctx.measureText(t).width,r={x:sx-w/2-6,y:ty0-10,w:w+12,h:20};
      if(r.x>2&&r.x+r.w<W-2&&ty0>10&&ty0<H-8&&free(r)){halo(t,sx,ty0,T.ink2);placed.push(r);first=false;}
      m=new Date(Date.UTC(m.getUTCFullYear(),m.getUTCMonth()+1,1));}}
  ctx.font='600 13px '+T.ui;ctx.textAlign='center';ctx.textBaseline='alphabetic';
  // The discs of the larger notes are obstacles too, so a label is never drawn across a hub.
  const discs=AN.filter(n=>n.rad>=5&&!dimN(n)).map(n=>{const [x,y]=toS(n.x,n.y),r=n.rad*scale+2;return {x:x-r,y:y-r,w:2*r,h:2*r};});
  const clear=r=>free(r)&&!discs.some(p=>r.x<p.x+p.w&&p.x<r.x+r.w&&r.y<p.y+p.h&&p.y<r.y+r.h);
  const pri=n=>n===focus?1e9:(NB&&NB.has(n))?1e6+n.w:matches(n)?1e5+n.w:n.w;
  const cand=AN.filter(n=>!dimN(n)&&(n===focus||(NB&&NB.has(n))||matches(n)||(!n.pin&&n.real!==false&&n.deg+(n.ideg||0)>=2))).sort((a,b)=>pri(b)-pri(a));
  let count=0;
  for(const n of cand){if(count>=60)break;const t=n.label.length>30?n.label.slice(0,29)+'…':n.label,w=ctx.measureText(t).width;
    const [sx,sy0]=toS(n.x,n.y),sy=sy0-n.rad*scale-7,r={x:sx-w/2-3,y:sy-14,w:w+6,h:19};
    if(r.x<2||r.y<2||r.x+r.w>W-2||sy>H-2||!clear(r))continue;
    halo(t,sx,sy,T.ink);placed.push(r);count++;}
  LABELS=placed;}
// ---- pointer: drag a note, pan the canvas, pinch or wheel to zoom; on touch a tap selects ----
let drag=null,pan=null,down=null,pinch=null;const ptrs=new Map();
function pick(mx,my){const [x,y]=toW(mx,my);let b=null,bd=1e9;for(const n of AN){const dx=n.x-x,dy=n.y-y,d=dx*dx+dy*dy,r=Math.max(n.rad+3,11/scale);if(d<r*r&&d<bd){bd=d;b=n;}}return b;}
function zoomAt(mx,my,ns){ns=Math.max(.3,Math.min(5,ns));tx=mx-(mx-tx)*ns/scale;ty=my-(my-ty)*ns/scale;scale=ns;zl();draw();}
function zl(){const b=ce('zr');if(b)b.textContent=Math.round(scale*100)+'%';}
function showTip(n,cx,cy){const imp=(IMP.get(n.id)||[]).length,flip=cx>innerWidth-360;tip.style.display='block';tip.style.left=(flip?Math.max(8,cx-350):cx+16)+'px';tip.style.top=Math.min(cy+16,innerHeight-130)+'px';
  tip.innerHTML='<div class="t">'+esc(n.label)+'</div><div class="m">'+esc(n.layer)+(n.date?' · '+esc(n.date):'')+'<br>'+esc(n.file)+'<br><b>'+n.out+'</b> out · <b>'+n.in+'</b> in'+(imp?' · <b>'+imp+'</b> implicit':'')+(n.real?'<br>'+(sel===n?'tap again to read':'click to read'):'<br>missing note — a dead link')+'</div>';}
function hideTip(){tip.style.display='none';}
const pos=e=>{const r=cv.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];};
cv.addEventListener('pointerdown',e=>{const [mx,my]=pos(e);ptrs.set(e.pointerId,[mx,my]);try{cv.setPointerCapture(e.pointerId);}catch(err){}
  if(ptrs.size===2){const [a,b]=[...ptrs.values()];pinch={d:Math.hypot(a[0]-b[0],a[1]-b[1])||1,s:scale};drag=pan=down=null;return;}
  const n=pick(mx,my);down={x:mx,y:my,n,moved:false,type:e.pointerType};if(n&&!n.pin)drag=n;else pan={x:mx,y:my,tx,ty};});
cv.addEventListener('pointermove',e=>{const [mx,my]=pos(e);if(ptrs.has(e.pointerId))ptrs.set(e.pointerId,[mx,my]);
  if(pinch&&ptrs.size===2){const [a,b]=[...ptrs.values()],d=Math.hypot(a[0]-b[0],a[1]-b[1]);zoomAt((a[0]+b[0])/2,(a[1]+b[1])/2,pinch.s*d/pinch.d);return;}
  if(down&&!down.moved&&Math.abs(mx-down.x)+Math.abs(my-down.y)>5){down.moved=true;hideTip();}
  if(down&&down.moved){if(drag){const [x,y]=toW(mx,my);drag.x=x;drag.y=y;drag.vx=drag.vy=0;kick(.3);}else if(pan){tx=pan.tx+mx-pan.x;ty=pan.ty+my-pan.y;draw();}return;}
  if(!down&&e.pointerType==='mouse'){const n=pick(mx,my);if(n!==hover){hover=n;draw();}if(n)showTip(n,e.clientX,e.clientY);else hideTip();}});
function up(e){ptrs.delete(e.pointerId);if(pinch){if(!ptrs.size)pinch=null;drag=pan=down=null;return;}
  if(down&&!down.moved){const n=down.n;
    if(n&&down.type==='mouse'){if(n.real)openNote(n.id);}
    else if(n){if(sel===n&&n.real){sel=null;openNote(n.id);}else{sel=n;draw();showTip(n,e.clientX,e.clientY);}}
    else{sel=null;hideTip();draw();}}
  drag=pan=down=null;}
cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',up);
cv.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse'&&!down){hover=null;hideTip();draw();}});
cv.addEventListener('wheel',e=>{e.preventDefault();const [mx,my]=pos(e);zoomAt(mx,my,scale*(e.deltaY<0?1.12:1/1.12));},{passive:false});
cv.addEventListener('keydown',e=>{const k=e.key,s=40;
  if(k==='+'||k==='=')zoomAt(W/2,H/2,scale*1.25);else if(k==='-'||k==='_')zoomAt(W/2,H/2,scale/1.25);else if(k==='0')fit();
  else if(k==='ArrowLeft')tx+=s;else if(k==='ArrowRight')tx-=s;else if(k==='ArrowUp')ty+=s;else if(k==='ArrowDown')ty-=s;else return;e.preventDefault();draw();});
function fit(){tx=0;ty=0;scale=1;zl();draw();}
function hud(){const iso=N.filter(n=>n.real&&n.deg===0&&!(opt.imp&&n.ideg>0)).length,shown=AN.filter(n=>n.real).length;
  const b=(k,t)=>'<button type="button" data-o="'+k+'" aria-pressed="'+opt[k]+'">'+t+'</button>';
  ce('hud').innerHTML='<span class="grp">'+b('imp','Implicit links')+b('hide','Hide isolated · '+fmt(iso))+b('strip','Timeline strip')+'</span>'
    +'<span><b>'+fmt(shown)+'</b> notes shown</span>'
    +'<span class="grp zm"><button type="button" id="zo" aria-label="Zoom out">−</button><button type="button" id="zr" aria-label="Reset zoom">'+Math.round(scale*100)+'%</button><button type="button" id="zi" aria-label="Zoom in">+</button></span>';
  ce('hud').querySelectorAll('[data-o]').forEach(x=>x.onclick=()=>{opt[x.dataset.o]=!opt[x.dataset.o];refilter();});
  ce('zo').onclick=()=>zoomAt(W/2,H/2,scale/1.25);ce('zi').onclick=()=>zoomAt(W/2,H/2,scale*1.25);ce('zr').onclick=fit;}
function caption(){ce('cap').innerHTML=S.notes?'':'<b>No notes yet.</b> Notes you add to the vault appear here.';
  cv.setAttribute('aria-label','Note graph: '+plural(S.notes,'note')+', '+plural(S.links,'wikilink')+' and '+plural(S.implicit,'implicit link')+'. The Notes tab lists every note.');}

// ---- theme: the OS decides unless the reader chose; the choice is shared with Cortex View ----
const KEY='cortex-view-theme',MQ=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme:dark)'):null;
const theme=()=>root.getAttribute('data-theme')||(MQ&&MQ.matches?'dark':'light');
function paintToggle(){const b=ce('theme');const dark=theme()==='dark';b.textContent=dark?'Light theme':'Dark theme';b.setAttribute('aria-label','Switch to the '+(dark?'light':'dark')+' theme');}
ce('theme').addEventListener('click',()=>{const next=theme()==='dark'?'light':'dark';root.setAttribute('data-theme',next);try{localStorage.setItem(KEY,next);}catch(e){}retheme();});
if(MQ&&MQ.addEventListener)MQ.addEventListener('change',()=>{if(!root.getAttribute('data-theme'))retheme();});

ce('q').addEventListener('input',e=>{query=e.target.value.trim().toLowerCase();buildList(query);draw();});
addEventListener('keydown',e=>{if(e.key==='/'&&document.activeElement!==ce('q')){e.preventDefault();ce('q').focus();}});
addEventListener('resize',()=>{if(ce('v-map').classList.contains('on'))resize();});
buildList('');buildRepos();buildGaps();vitals();rightCol();caption();
for(const n of N)n.on=vis(n);AN=N.filter(n=>n.on);AE=E.filter(visE);hud();retheme();resize();kick(.3);
window.NAV={shown:()=>AN.length,edges:()=>AE.length,labels:()=>LABELS,opt,refilter};
</script></body></html>
HTMLB
rm -rf "$TMP"
echo "✓ wrote $OUT  ($NC notes · $EC links + $IC implicit · $DCOUNT dead)"
# try to open in the default browser
( command -v cygstart >/dev/null && cygstart "$OUT" ) 2>/dev/null \
 || ( command -v xdg-open >/dev/null && xdg-open "$OUT" ) 2>/dev/null \
 || ( command -v open >/dev/null && open "$OUT" ) 2>/dev/null \
 || echo "  open it in your browser: $OUT"
