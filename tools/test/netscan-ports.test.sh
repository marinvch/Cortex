#!/bin/bash
# Тестове за probe_ports. Пуска истински слушащ сокет на 127.0.0.1 през bash,
# което не е „мрежата" — не излиза от машината и не докосва нито едно устройство.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
# Копие в пясъчник: source-ването направо от репото прави BASE=репото, значи
# всеки log() от netscan.sh би писал в monitor/logs/ на работното дърво.
mkdir -p "$T/mon/logs"
cp "$REPO/monitor/netscan.sh" "$REPO/monitor/config.env" "$T/mon/"
NS="$T/mon/netscan.sh"

# Намери свободен порт и вдигни слушател за кратко.
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
# backlog=5, не 1: сървърът никога не вика accept(), затова всяко успешно
# connect() остава в опашката до края на теста. При backlog=1 третото и всяко
# следващо connect към същия $PORT биваха тихо изпуснати от ядрото — фалшив
# FAIL, който няма нищо общо с probe_ports.
python3 -c "
import socket, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', $PORT)); s.listen(5); time.sleep(6)
" &
LISTENER=$!
trap 'kill $LISTENER 2>/dev/null; rm -rf "$T"' EXIT
sleep 1

CLOSED=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')

# NET_PORTS се задава СЛЕД source-ването: netscan.sh чете config.env, който иначе
# би презаписал стойността от средата. Този ред е причината тестът да е верен.
probe(){ bash -c '. '"$NS"' --lib; NET_PORTS="'"$1"'"; probe_ports 127.0.0.1'; }

eq "открива отворен порт" "$PORT" "$(probe "$PORT")"
eq "затворен порт дава празно" "" "$(probe "$CLOSED")"
eq "смесен списък връща само отворения" "$PORT" "$(probe "$PORT,$CLOSED")"

# --- интервали в NET_PORTS не бива да правят отворен порт „затворен" ---------
# Без trim-ване думата се разцепва във вложения bash -c и портът тихо се отчита
# като затворен. Този тест пада точно при този клас регресия.
eq "интервал преди порта не го скрива" "$PORT" "$(probe " $PORT")"
eq "интервали от двете страни не го скриват" "$PORT" "$(probe "$PORT , $CLOSED")"

# --- адресът се подава като АРГУМЕНТ, не се лепи в командния низ ------------
# `bash -c "exec 3<>/dev/tcp/$ip/$p"` дава на вложения bash низ за изпълнение:
# всичко в $ip се ИНТЕРПРЕТИРА. Днес единствената защита е awk филтърът в
# collect_arp, тоест една единствена регулярка стои между ARP таблицата и
# изпълнение на код. Тук се доказва, че вече не се интерпретира.
MARK="$T/pwned"
EVIL='127.0.0.1$(touch '"$MARK"')'
OUT=$(NET_PORTS="$PORT" bash -c '. '"$NS"' --lib; NET_PORTS="'"$PORT"'"; probe_ports "$1"' _ "$EVIL" 2>/dev/null)
[ -e "$MARK" ] && bad "адресът не се изпълнява като код" "командата в \$ip беше изпълнена — файлът $MARK съществува" \
  || ok "адресът не се изпълнява като код"

summary
