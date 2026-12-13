#!/bin/bash
# Резервен анализ на находка, когато `claude -p` в healthcheck.sh се провали
# (OAuth, timeout, изчерпан лимит). Добавен 2026-11-01.
#
# Вход:  текстът на находките на stdin.
# Изход: няколко реда за известието. Винаги exit 0 — резервата не бива да чупи
#        ескалацията, която я вика.
#
# Две части, в този ред:
#   1. grep в Cortex бележките — без мрежа, без модел, не може да сбърка. Казва
#      в кои бележки се споменава находката.
#   2. Groq (gpt-oss-120b) — сравнява находката с acks.conf и известните
#      baseline-и: KNOWN или NEW. Тестът на 31.10 даде 12/12 на три модела;
#      локалният qwen2.5:1.5b на Pi-то даде 2/4 и затова беше махнат.
#
# Никога не връща STATUS: ред. Статусът остава ISSUE_FOUND в healthcheck.sh —
# модел, който уверено казва „всичко е наред", не бива да заглушава известие.

set -u
BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$BASE/config.env" ] && . "$BASE/config.env"

GROQ_MODEL="${GROQ_MODEL:-openai/gpt-oss-120b}"
GROQ_TIMEOUT_SEC="${GROQ_TIMEOUT_SEC:-30}"
GROQ_URL="${GROQ_URL:-https://api.groq.com/openai/v1/chat/completions}"
SECRETS="${HOMELAB_SECRETS:-$HOME/.homelab-secrets.env}"
NOTES="${CORTEX_NOTES_DIR:-}"
ACKS="${ACKS_FILE:-$BASE/acks.conf}"

FINDINGS="$(cat)"
[ -z "$FINDINGS" ] && { echo "Резервен анализ: няма подадени находки."; exit 0; }

# ── 1. Бележки, които споменават находката ──────────────────────────────────
notes_hits() {
  [ -n "$NOTES" ] && [ -d "$NOTES" ] || return 0
  # Ключови думи: латински идентификатори от 4+ знака (mismatch_cnt, md0 не,
  # immich_postgres, EXT4) — те са стабилни между находка и бележка; българският
  # текст около тях се мени.
  local words
  words=$(printf '%s' "$FINDINGS" | grep -oE '[A-Za-z][A-Za-z0-9_.-]{3,}' \
          | tr 'A-Z' 'a-z' | grep -vxE 'http|https|load|average|with|from|the|and' | sort -u)
  [ -z "$words" ] && return 0
  # Подредба по общ брой срещания, не по брой файлове: тематичната бележка
  # (raid.md) споменава mismatch_cnt десетки пъти, дневникът — веднъж.
  local w
  for w in $words; do
    grep -rciF -- "$w" "$NOTES" --include='*.md' 2>/dev/null | grep -v ':0$'
  done | awk -F: '{n[$1]+=$NF} END{for(f in n) print n[f], f}' | sort -rn | head -3 \
       | awk '{print $2}' | xargs -r -n1 basename
}
HITS=$(notes_hits | paste -sd, - | sed 's/,/, /g')
if [ -n "$HITS" ]; then
  echo "Бележки за това: $HITS"
else
  echo "Бележки за това: няма съвпадение в Cortex — вероятно ново."
fi

# ── 2. Groq ─────────────────────────────────────────────────────────────────
KEY="${GROQ_API_KEY:-}"
if [ -z "$KEY" ] && [ -r "$SECRETS" ]; then
  KEY=$(grep -E '^GROQ_API_KEY=' "$SECRETS" | tail -1 | cut -d= -f2- | tr -d '"'"'")
fi
[ -z "$KEY" ] && { echo "Резервен анализ (Groq): няма GROQ_API_KEY — пропуснат."; exit 0; }

ACK_LINES=""
[ -r "$ACKS" ] && ACK_LINES=$(grep -vE '^\s*(#|$)' "$ACKS")

BODY=$(FINDINGS="$FINDINGS" ACK_LINES="$ACK_LINES" MODEL="$GROQ_MODEL" python3 -I - <<'PY'
import json, os
sysmsg = f"""You triage alerts from a home server watchdog (Raspberry Pi 4, mdadm RAID1 on USB disks).
Decide if each finding is KNOWN (matches an acknowledged issue or baseline below, with the same value) or NEW.
An acknowledged entry with a specific VALUE matches only if the value in the finding is exactly the same.
Answer in exactly 3 lines, nothing else:
VERDICT: KNOWN or NEW
MATCH: <which entry matched, or none>
REASON: <one short sentence>

Acknowledged issues (key<TAB>value<TAB>until<TAB>note):
{os.environ['ACK_LINES']}

Known baselines:
- High load average (5-12) with D-state processes (kworker, python3, md0_raid1) = I/O wait from the RAID USB disks, normal here.
- Swap 97-100% used is the normal baseline; judge by MemAvailable instead.
- immich_machine_learning ~50% CPU is by design.
- A container restarted once by Docker (unless-stopped) is usually already recovered."""
print(json.dumps({"model": os.environ["MODEL"], "temperature": 0, "max_tokens": 700,
                  "reasoning_effort": "low",
                  "messages": [{"role": "system", "content": sysmsg},
                               {"role": "user", "content": "Findings:\n" + os.environ["FINDINGS"]}]}))
PY
)

RESP=$(printf '%s' "$BODY" | curl -sS --max-time "$GROQ_TIMEOUT_SEC" "$GROQ_URL" \
         -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
         -H 'User-Agent: homelab-healthcheck' --data-binary @- 2>&1) || {
  echo "Резервен анализ (Groq): заявката се провали — $(printf '%s' "$RESP" | head -c 120)"; exit 0; }

TEXT=$(printf '%s' "$RESP" | python3 -I -c '
import json, sys
try:
    d = json.load(sys.stdin)
    print((d["choices"][0]["message"].get("content") or "").strip())
except Exception:
    pass')

if [ -z "$TEXT" ]; then
  echo "Резервен анализ (Groq): празен или неразбираем отговор — $(printf '%s' "$RESP" | head -c 120)"
  exit 0
fi

echo "Резервен анализ (Groq, ниска увереност):"
# Махаме всеки STATUS: ред — статусът не е работа на резервата.
printf '%s\n' "$TEXT" | grep -viE '^\s*STATUS:' | sed 's/[[:space:]]*$//' | head -6
exit 0
