#!/bin/bash
# monitor/groq-triage.sh — резервният анализ, когато `claude -p` се провали.
#
# Без мрежа: curl е заменен със стъб, който връща подготвен отговор. Ключът
# идва от временен HOMELAB_SECRETS, бележките — от временна папка.
#
# Какво пазим:
#   - grep-ът в бележките работи и без ключ и без мрежа;
#   - STATUS: ред от модела НИКОГА не стига до изхода (иначе резервата би
#     заглушила известие с „STATUS: OK");
#   - всяка повреда (curl грешка, боклук вместо JSON) дава ред и exit 0.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/notes" "$T/mon"

cp "$REPO/monitor/groq-triage.sh" "$T/mon/"
printf 'mismatch_cnt\t8064\t2026-11-01\tизвестно\n' > "$T/mon/acks.conf"
: > "$T/mon/config.env"
echo 'mismatch_cnt серията и sda' > "$T/notes/raid.md"
echo 'нищо общо' > "$T/notes/other.md"

export CORTEX_NOTES_DIR="$T/notes" PATH="$T/bin:$PATH"
run(){ printf '%s' "$1" | bash "$T/mon/groq-triage.sh"; }

# 1. Без ключ: само бележките, без мрежа.
export HOMELAB_SECRETS="$T/none.env"
out=$(run "КРИТИЧНО: mismatch_cnt=8448"); rc=$?
has   "без ключ: намира бележката"        "raid.md" "$out"
hasnt "без ключ: не намира чуждата"       "other.md" "$out"
has   "без ключ: казва, че Groq е пропуснат" "пропуснат" "$out"
[ $rc -eq 0 ] && ok "без ключ: exit 0" || bad "без ключ: exit 0" "rc=$rc"

out=$(run "контейнерът zzqq_unknown рестартира")
has "без съвпадение: казва 'вероятно ново'" "вероятно ново" "$out"

# 2. С ключ, моделът се опитва да върне STATUS: OK.
echo 'GROQ_API_KEY=test-key' > "$T/keys.env"; export HOMELAB_SECRETS="$T/keys.env"
cat > "$T/bin/curl" <<'STUB'
#!/bin/bash
cat >/dev/null
echo '{"choices":[{"message":{"content":"VERDICT: KNOWN\nMATCH: mismatch_cnt\nREASON: same value\nSTATUS: OK"}}]}'
STUB
chmod +x "$T/bin/curl"
out=$(run "mismatch_cnt=8064")
has   "groq: вердиктът стига до изхода"   "VERDICT: KNOWN" "$out"
hasnt "groq: STATUS ред е изрязан"         "STATUS:" "$out"
has   "groq: етикет 'ниска увереност'"     "ниска увереност" "$out"

# 3. curl се проваля.
printf '#!/bin/bash\ncat >/dev/null; echo "Could not resolve host" >&2; exit 6\n' > "$T/bin/curl"
out=$(run "mismatch_cnt=8064"); rc=$?
has "curl грешка: казва, че се е провалила" "се провали" "$out"
[ $rc -eq 0 ] && ok "curl грешка: exit 0" || bad "curl грешка: exit 0" "rc=$rc"

# 4. Боклук вместо JSON.
printf '#!/bin/bash\ncat >/dev/null; echo "<html>502</html>"\n' > "$T/bin/curl"
out=$(run "mismatch_cnt=8064"); rc=$?
has "боклук: казва 'неразбираем'" "неразбираем" "$out"
[ $rc -eq 0 ] && ok "боклук: exit 0" || bad "боклук: exit 0" "rc=$rc"

# 5. Празен вход.
out=$(printf '' | bash "$T/mon/groq-triage.sh")
has "празен вход: обяснява" "няма подадени находки" "$out"

summary
