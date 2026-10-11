#!/bin/bash
# Тестове за зареждането на API ключове — договорът, описан в AGENTS.md:
# приоритет среда → файл, липсващ ключ спира скрипта ВЕДНАГА с ясно съобщение.
#
# Ключовете бяха изнесени от телата на скриптовете на 2026-08-20. Тази проверка е
# застраховката срещу тихо връщане назад: ако някой зашие ключ обратно или обърне
# приоритета, тестът пада.
#
# Как се тества, без да се пипа живата машина: скриптовете четат ключовете на ниво
# модул, преди първото действие. Ако ключът липсва, процесът умира там — никакъв
# Docker, никаква мрежа. За успешния случай слагаме стъбнат `docker` в PATH, който
# връща боклук: скриптът минава секцията с ключовете и умира на парсването на JSON.
# „Стигна до JSON грешката" = „ключовете се заредиха".
set -uo pipefail
. "$(dirname "$0")/lib.sh"

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
stub_docker 'not json'

HEAL_LOOP="$REPO/scripts/heal-loop.py"
HEAL_STALLED="$REPO/scripts/heal-stalled.py"
SUBS="$REPO/scripts/sync-movie-subs.sh"

# run_py <скрипт> <път до secrets> [env присвоявания...]
run_py(){
  local script=$1 secrets=$2; shift 2
  env -i PATH="$PATH" HOME="$T" HOMELAB_SECRETS="$secrets" "$@" \
      python3 "$script" 2>&1
}

for script in "$HEAL_LOOP" "$HEAL_STALLED"; do
  name="$(basename "$script")"

  echo "== $name"

  # --- липсващ файл, празна среда --------------------------------------------------
  out="$(run_py "$script" "$T/nema.env")"
  has "$name: липсващ ключ спира скрипта" "липсва SONARR_API_KEY" "$out"
  has "$name: съобщението назовава пътя" "$T/nema.env" "$out"
  hasnt "$name: не стига до Docker" "not json" "$out"

  # --- ключът е в средата -----------------------------------------------------------
  out="$(run_py "$script" "$T/nema.env" SONARR_API_KEY=a RADARR_API_KEY=b)"
  hasnt "$name: среда сама по себе си стига" "липсва" "$out"

  # --- ключът е във файла -----------------------------------------------------------
  printf 'SONARR_API_KEY=fromfile\nRADARR_API_KEY=fromfile\n' > "$T/ok.env"
  out="$(run_py "$script" "$T/ok.env")"
  hasnt "$name: файлът сам по себе си стига" "липсва" "$out"

  # --- средата бие файла -------------------------------------------------------------
  # Тества се през наблюдаемо поведение: файлът съдържа само RADARR, средата само
  # SONARR. Ако приоритетът се обърне, единият от двата ще липсва.
  printf 'RADARR_API_KEY=fromfile\n' > "$T/half.env"
  out="$(run_py "$script" "$T/half.env" SONARR_API_KEY=fromenv)"
  hasnt "$name: среда и файл се допълват" "липсва" "$out"

  # --- само единият ключ --------------------------------------------------------------
  printf 'SONARR_API_KEY=x\n' > "$T/only-sonarr.env"
  out="$(run_py "$script" "$T/only-sonarr.env")"
  has "$name: липсващият втори ключ се назовава" "липсва RADARR_API_KEY" "$out"

  # --- кавички и празни места ---------------------------------------------------------
  printf 'SONARR_API_KEY="quoted"\nRADARR_API_KEY = spaced \n' > "$T/quoted.env"
  out="$(run_py "$script" "$T/quoted.env")"
  hasnt "$name: кавички и празни места се обелват" "липсва" "$out"

  # --- коментиран ключ не се брои ------------------------------------------------------
  printf '# SONARR_API_KEY=x\nRADARR_API_KEY=y\n' > "$T/commented.env"
  out="$(run_py "$script" "$T/commented.env")"
  has "$name: коментиран ключ не се брои" "липсва SONARR_API_KEY" "$out"

  # --- ключът не изтича в изхода при грешка ---------------------------------------------
  printf 'SONARR_API_KEY=tainttoken1\nRADARR_API_KEY=tainttoken2\n' > "$T/taint.env"
  out="$(run_py "$script" "$T/taint.env")"
  hasnt "$name: ключът не изтича в изхода" "tainttoken" "$out"
done

echo "== sync-movie-subs.sh"
# Тук се тестват САМО отказите. Успешният път пише в /home/casaos/sub-sync.log и вика
# Bazarr — и двете са върху живата машина, затова не се пуска. Отказите излизат преди
# `exec >>"$LOG"`, тоест не докосват нищо.

out="$(env -i PATH="$PATH" HOME="$T" HOMELAB_SECRETS="$T/nema.env" bash "$SUBS" 2>&1)"; rc=$?
eq  "subs: липсващ файл → изход 1" "1" "$rc"
has "subs: казва кой файл липсва" "$T/nema.env" "$out"

printf 'SONARR_API_KEY=x\n' > "$T/nobaz.env"
out="$(env -i PATH="$PATH" HOME="$T" HOMELAB_SECRETS="$T/nobaz.env" bash "$SUBS" 2>&1)"; rc=$?
[ "$rc" -ne 0 ] && ok "subs: файл без BAZARR_API_KEY → ненулев изход" \
                || bad "subs: файл без BAZARR_API_KEY → ненулев изход" "rc=$rc"
has "subs: назовава липсващия ключ" "BAZARR_API_KEY" "$out"

# Приоритетът среда → файл, както го описва AGENTS.md.
#
# Целият скрипт не може да се пусне: успешният път прави `exec >>/home/casaos/sub-sync.log`
# и вика Bazarr. Затова се изпълнява точно секцията с ключовете — редовете от началото до
# присвояването на `K`, изрязани от истинския файл, не от копие. Ако някой премести или
# преименува тези редове, изрязването няма да намери котвата и тестът пада вместо да лъже.
printf 'BAZARR_API_KEY=fromfile\n' > "$T/baz.env"
anchor="$(grep -n '^fi$' "$SUBS" | head -1 | cut -d: -f1)"
if [ -z "$anchor" ] || ! sed -n "1,${anchor}p" "$SUBS" | grep -q 'BAZARR_API_KEY'; then
  bad "subs: намирам секцията с ключа" "секцията не свършва с fi преди първото споменаване на ключа — скриптът е пренаписан"
else
  ok "subs: намирам секцията с ключа"
  sed -n "1,${anchor}p" "$SUBS" > "$T/head.sh"
  head_run(){ env -i PATH="$PATH" HOME="$T" HOMELAB_SECRETS="$T/baz.env" "$@" \
              bash -c '. "$0"; echo "$K"' "$T/head.sh" 2>&1; }
  eq "subs: средата бие файла"        "fromenv"  "$(head_run BAZARR_API_KEY=fromenv)"
  eq "subs: без среда се пада на файла" "fromfile" "$(head_run)"
fi

summary
