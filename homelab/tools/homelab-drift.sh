#!/usr/bin/env bash
# homelab-drift.sh — сравнява живите crontab-и и системните файлове срещу репото.
#
# Защо съществува: през юли 2026 root cron викаше два изтрити скрипта ЧЕТИРИ ДНИ без
# нито една грешка, защото всичко отиваше в /dev/null. Липсващ файл изглеждаше точно
# като успешно изпълнение. Тази проверка прави такова мълчание невъзможно.
#
# Роля от 2026-09-30: дотогава скриптовете се изпълняваха от разхвърляни копия
# (/home/casaos/*.sh, ~/claude-monitor/) и проверката сравняваше репото с тях. Откакто
# всеки cron ред сочи директно към репото, копия няма какво да се сравняват — това
# сравнение е изтрито. Вместо него проверката лови трите начина дрейфът да се върне:
#   1. живият crontab се разминава с cron/*.crontab;
#   2. cron изпълнява .sh/.py извън git дървото (някой пак е оставил разхвърляно копие);
#   3. има незаписани промени под homelab/ (кодът, който върви, не е този в историята).
#
# ⚠️ САМО ДОКЛАДВА. Не пипа нито живата машина, нито репото.
#    Приемането на промяна е изрично: `homelab-drift.sh --adopt` (само печата команди).
#    Ако беше обратното — ритуалът да приема живото състояние сам — дрейфът щеше да
#    изчезва тихо и алармата нямаше да значи нищо.
#
# Изход: 0 = няма дрейф, 1 = има находки, 2 = грешка в самата проверка.

set -uo pipefail

REPO="${HOMELAB_REPO:-/home/casaos/ai-os/homelab}"
# backup.sh живее при данните, които архивира — нарочно е извън репото.
EXTERNAL_OK="${HOMELAB_DRIFT_EXTERNAL_OK:-/mnt/RAID_Storage/appdata/backup/backup.sh}"
ADOPT=0
[ "${1:-}" = "--adopt" ] && ADOPT=1

FINDINGS=()
note(){ FINDINGS+=("$1"); }

# Без git дърво няма с какво да сравняваме — това е грешка в проверката, не дрейф.
TOP="$(git -C "$REPO" rev-parse --show-toplevel 2>/dev/null)" || {
  echo "грешка: $REPO не е в git репо (или git се провали)" >&2; exit 2; }
TOP="$(realpath -m "$TOP")"

# --- 1. crontab-и -----------------------------------------------------------------------
LIVE_ALL=""          # обединените живи crontab-и, за проверката за разхвърляни файлове
check_crontab(){ # $1=файл в репото  $2=команда за живия  $3=етикет
  local want="$1" got lines
  # `set -f` изключва glob-ването: cron редовете са пълни със `*`, а без това
  # обвивката ги разширява до имена на файлове от текущата директория.
  got="$(set -f; $2 2>/dev/null)" || { note "не можах да прочета $3 crontab (нужни са права)"; return 0; }
  # Събира се преди проверката за файла в репото: разхвърляният файл трябва да се
  # лови и когато репото още няма cron/$3.crontab.
  LIVE_ALL+="$got"$'\n'
  [ -f "$want" ] || return 0
  lines="$(grep -cvE '^[[:space:]]*(#|$)' "$want")"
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
# `-u casaos` е нарочно: cron пуска проверката като root, а голото `crontab -l` под
# root чете root-ския crontab — до 30.09 това даваше фалшив дрейф за casaos всяка сутрин.
check_crontab "$REPO/cron/casaos.crontab" "${HOMELAB_CRONTAB_CMD:-crontab -u casaos -l}" "casaos"
check_crontab "$REPO/cron/root.crontab" "${HOMELAB_ROOT_CRONTAB_CMD:-sudo -n crontab -l}" "root"

# --- 2. cron изпълнява файл извън репото ------------------------------------------------
# Това лови връщането на разхвърлян препис: щом някой закачи cron към /home/casaos/x.sh,
# кодът пак върви от място, което git не вижда. Lookbehind-ът пропуска `${VAR}/x.sh`,
# където пътят не е абсолютен.
while IFS= read -r path; do
  [ -n "$path" ] || continue
  case " $EXTERNAL_OK " in *" $path "*) continue ;; esac
  case "$(realpath -m "$path")" in "$TOP"/*) continue ;; esac
  note "cron изпълнява файл извън репото: $path"
done < <(printf '%s' "$LIVE_ALL" | grep -vE '^\s*(#|$)' \
         | grep -oP '(?<![A-Za-z0-9_}.)/-])/[A-Za-z0-9_./-]+\.(sh|py)' | sort -u)

# --- 3. незаписани промени под homelab/ -------------------------------------------------
# Кодът вече върви право от работното дърво, така че неприключена промяна тук е
# промяна на живата машина, която историята не знае.
if ! STATUS="$(git -C "$REPO" status --porcelain -- . 2>/dev/null)"; then
  echo "грешка: git status се провали в $REPO" >&2; exit 2
fi
if [ -n "$STATUS" ]; then
  n="$(printf '%s\n' "$STATUS" | wc -l)"
  first="$(printf '%s\n' "$STATUS" | head -3 | cut -c4- | paste -sd, - | sed 's/,/, /g')"
  note "незаписани промени в homelab/: $n файла (първите: $first)"
fi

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
  echo "  crontab -l > $REPO/cron/casaos.crontab"
  echo "  sudo crontab -l > $REPO/cron/root.crontab"
  echo "  git -C $REPO diff"
  echo "  git -C $REPO add -A && git -C $REPO commit"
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
