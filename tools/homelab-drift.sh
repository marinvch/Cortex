#!/bin/bash
# homelab-drift.sh — сравнява живата машина срещу репото ~/homelab.
#
# Защо съществува: през юли 2026 root cron викаше два изтрити скрипта ЧЕТИРИ ДНИ без
# нито една грешка, защото всичко отиваше в /dev/null. Липсващ файл изглеждаше точно
# като успешно изпълнение. Тази проверка прави такова мълчание невъзможно.
#
# ⚠️ САМО ДОКЛАДВА. Не пипа нито живата машина, нито репото.
#    Приемането на промяна е изрично: `homelab-drift.sh --adopt`.
#    Ако беше обратното — ритуалът да приема живото състояние сам — дрейфът щеше да
#    изчезва тихо и алармата нямаше да значи нищо.
#
# Изход: 0 = няма дрейф, 1 = има находки, 2 = грешка в самата проверка.

set -uo pipefail

REPO="${HOMELAB_REPO:-/home/casaos/homelab}"
LIVE_BIN="${HOMELAB_LIVE_BIN:-/home/casaos}"
LIVE_MON="${HOMELAB_LIVE_MON:-/home/casaos/claude-monitor}"
ADOPT=0
[ "${1:-}" = "--adopt" ] && ADOPT=1

FINDINGS=()
note(){ FINDINGS+=("$1"); }

# --- 1. скриптове в bin/ срещу живите ---------------------------------------------------
while IFS= read -r f; do
  name="$(basename "$f")"
  live="$LIVE_BIN/$name"
  if [ ! -e "$live" ]; then
    note "липсва на машината: $live (има го в репото)"
  elif ! cmp -s "$f" "$live"; then
    note "различен скрипт: $live ≠ bin/$name"
  fi
done < <(find "$REPO/scripts" -maxdepth 1 -type f \( -name '*.sh' -o -name '*.py' \) 2>/dev/null)

# --- 2. monitor/ срещу ~/claude-monitor -------------------------------------------------
while IFS= read -r f; do
  rel="${f#$REPO/monitor/}"
  live="$LIVE_MON/$rel"
  if [ ! -e "$live" ]; then
    note "липсва на машината: $live (има го в репото)"
  elif ! cmp -s "$f" "$live"; then
    note "различен файл: $live ≠ monitor/$rel"
  fi
done < <(find "$REPO/monitor" -type f ! -name '*.bak*' 2>/dev/null)

# --- 3. crontab-и -----------------------------------------------------------------------
check_crontab(){ # $1=файл в репото  $2=команда за живия  $3=етикет
  local want="$1" got lines
  [ -f "$want" ] || return 0
  lines="$(grep -cvE '^[[:space:]]*(#|$)' "$want")"
  # `set -f` изключва glob-ването: cron редовете са пълни със `*`, а без това
  # обвивката ги разширява до имена на файлове от текущата директория.
  got="$(set -f; $2 2>/dev/null)" || { note "не можах да прочета $3 crontab (нужни са права)"; return 0; }
  if [ -z "$got" ]; then
    # Празно срещу празно не е дрейф.
    [ "$lines" -eq 0 ] && return 0
    note "$3 crontab е ПРАЗЕН, а репото описва $lines реда"
  elif ! diff -q <(echo "$got") "$want" >/dev/null 2>&1; then
    note "$3 crontab се разминава с cron/$(basename "$want")"
  fi
}
# Командите са външни променливи, за да може проверката да се тества с фикстури,
# вместо срещу истинския crontab на машината.
check_crontab "$REPO/cron/casaos.crontab" "${HOMELAB_CRONTAB_CMD:-crontab -l}" "casaos"
check_crontab "$REPO/cron/root.crontab" "${HOMELAB_ROOT_CRONTAB_CMD:-sudo -n crontab -l}" "root"

# --- 4. cron редове, сочещи към липсващ файл --------------------------------------------
# Точно това остана невидимо четири дни през юли.
for tab in "$REPO/cron/casaos.crontab" "$REPO/cron/root.crontab"; do
  [ -f "$tab" ] || continue
  while IFS= read -r path; do
    [ -e "$path" ] || note "cron вика липсващ файл: $path (в $(basename "$tab"))"
  done < <(grep -vE '^\s*(#|$)' "$tab" | grep -oE '/[A-Za-z0-9_./-]+\.(sh|py)' | sort -u)
done

# --- 5. системни файлове ----------------------------------------------------------------
sysmap(){ # репо път -> жив път
  case "$1" in
    modprobe.d/*)  echo "/etc/$1" ;;
    udev/*)        echo "/etc/udev/rules.d/$(basename "$1")" ;;
    boot/*)        echo "/boot/firmware/$(basename "$1")" ;;
    etc/99force-ipv4) echo "/etc/apt/apt.conf.d/99force-ipv4" ;;
    etc/mdadm)     echo "/etc/cron.d/mdadm" ;;
    etc/fstab)     echo "/etc/fstab" ;;
    etc/*.nmconnection) echo "/etc/NetworkManager/system-connections/$(basename "$1")" ;;
    systemd/*.service.d.ratelimit.conf)
      b="$(basename "$1")"; echo "/etc/systemd/system/${b%.ratelimit.conf}/ratelimit.conf" ;;
    *) echo "" ;;
  esac
}
while IFS= read -r f; do
  rel="${f#$REPO/system/}"
  live="$(sysmap "$rel")"
  [ -n "$live" ] || continue
  if [ ! -r "$live" ]; then
    [ -e "$live" ] || note "липсва системен файл: $live (репото го описва)"
    continue                      # нечетим ≠ разминат; не гадаем
  fi
  cmp -s "$f" "$live" || note "различен системен файл: $live ≠ system/$rel"
done < <(find "$REPO/system" -type f 2>/dev/null)

# --- приемане на живото състояние (само при --adopt) ------------------------------------
if [ "$ADOPT" = "1" ]; then
  if [ ${#FINDINGS[@]} -eq 0 ]; then echo "няма какво да се приеме"; exit 0; fi
  echo "приемам живото състояние в репото:"; printf '  %s\n' "${FINDINGS[@]}"
  echo
  echo "Изпълни ръчно, след като прегледаш diff-а — нарочно не се прави автоматично:"
  echo "  cd $REPO && git diff && git add -A && git commit"
  exit 0
fi

# --- отчет -------------------------------------------------------------------------------
if [ ${#FINDINGS[@]} -eq 0 ]; then
  echo "дрейф: няма"
  exit 0
fi
echo "дрейф: ${#FINDINGS[@]} находки"
printf '  - %s\n' "${FINDINGS[@]}"
exit 1
