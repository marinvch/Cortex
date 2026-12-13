#!/bin/bash
# Проверки за scripts/jf-refresh.py.
#
# ⚠️ Този тест НЕ изпълнява скрипта. Той има точно едно действие — POST към
# `/Library/Refresh` на живия Jellyfin — и то не е обратимо: пуска пълно сканиране на
# библиотеката върху RAID масива. Няма как да се стъбне, без да се пренапише скриптът,
# а 12 реда не заслужават това.
#
# Затова тук се проверява статично единственото обещание, което скриптът дава за себе
# си: „prints ONLY the HTTP status, never the key". Обещанието се чупи по два начина —
# ключът се печата направо, или влиза в URL-а и излиза през текста на изключението.
set -uo pipefail
. "$(dirname "$0")/lib.sh"

JF="$REPO/scripts/jf-refresh.py"

[ -f "$JF" ] && ok "скриптът съществува" || { bad "скриптът съществува" "няма $JF"; summary; exit; }

python3 -m py_compile "$JF" 2>/dev/null && ok "компилира се" || bad "компилира се" "синтактична грешка"

# 1. Ключът никога не се печата.
if grep -nE '^\s*print\(' "$JF" | grep -q 'KEY'; then
  bad "ключът не се печата" "$(grep -nE '^\s*print\(' "$JF" | grep 'KEY')"
else
  ok "ключът не се печата"
fi

# 2. Ключът пътува в хедър, не в URL. В URL той би изтекъл през текста на изключението,
#    което скриптът печата в `except`.
if grep -q 'X-Emby-Token' "$JF"; then ok "ключът пътува в X-Emby-Token хедър"
else bad "ключът пътува в X-Emby-Token хедър" "не намирам хедъра"; fi

if grep -nE 'urlopen|Request\(' "$JF" | grep -qE 'api_?key=|ApiKey='; then
  bad "ключът не е в URL-а" "намерих ключ в заявката като query параметър"
else
  ok "ключът не е в URL-а"
fi

# 3. Ключът не е зашит в тялото — чете се от настройките на Jellyseerr.
if grep -qE '(KEY|key)\s*=\s*"[A-Za-z0-9]{16,}"' "$JF"; then
  bad "ключът не е зашит в скрипта" "прилича на зашит литерал"
else
  ok "ключът не е зашит в скрипта"
fi

has "чете го от настройките на Jellyseerr" "jellyseerr" "$(cat "$JF")"

# 4. Мрежовата заявка има таймаут — cron задача без таймаут виси до безкрай.
if grep -qE 'timeout=[0-9]+' "$JF"; then ok "заявката има таймаут"
else bad "заявката има таймаут" "urlopen без timeout"; fi

summary
