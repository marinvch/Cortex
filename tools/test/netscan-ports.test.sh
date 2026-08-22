#!/bin/bash
# Тестове за probe_ports. Пуска истински слушащ сокет на 127.0.0.1 през bash,
# което не е „мрежата" — не излиза от машината и не докосва нито едно устройство.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"

# Намери свободен порт и вдигни слушател за кратко.
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
python3 -c "
import socket, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', $PORT)); s.listen(1); time.sleep(6)
" &
LISTENER=$!
trap 'kill $LISTENER 2>/dev/null' EXIT
sleep 1

CLOSED=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')

# NET_PORTS се задава СЛЕД source-ването: netscan.sh чете config.env, който иначе
# би презаписал стойността от средата. Този ред е причината тестът да е верен.
probe(){ bash -c '. '"$REPO"'/monitor/netscan.sh --lib; NET_PORTS="'"$1"'"; probe_ports 127.0.0.1'; }

eq "открива отворен порт" "$PORT" "$(probe "$PORT")"
eq "затворен порт дава празно" "" "$(probe "$CLOSED")"
eq "смесен списък връща само отворения" "$PORT" "$(probe "$PORT,$CLOSED")"

summary
