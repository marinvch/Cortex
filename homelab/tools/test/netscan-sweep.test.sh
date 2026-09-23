#!/bin/bash
# Тестове за пазачите на sweep(). `ping` е стъб — нито един пакет не тръгва.
#
# Отложена находка от финалното ревю: NET_SWEEP_BATCH=0 прави `$(( n % 0 ))`
# грешка „division by 0" на всяка итерация и — понеже `wait` така никога не се
# изпълнява — пуска 254 успоредни ping-а на 4 ядра. Настройка, която тихо
# превръща инвентара в атака срещу собствената мрежа.
set -u
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/mon/logs"
cp "$REPO/monitor/netscan.sh" "$REPO/monitor/config.env" "$T/mon/"
NS="$T/mon/netscan.sh"
LOGF="$T/mon/logs/netscan-$(date +%F).log"

cat > "$T/bin/ping" <<'STUB'
#!/bin/bash
echo x >> "$PING_CALLS"
STUB
chmod +x "$T/bin/ping"
export PING_CALLS="$T/ping.calls"

# do_sweep <NET_SWEEP_BATCH>  → отпечатва изходния код на sweep
do_sweep(){
  : > "$PING_CALLS"; : > "$LOGF"
  PATH="$T/bin:$PATH" NET_SWEEP_BATCH="$1" bash -c \
    '. "'"$NS"'" --lib; NET_SWEEP_BATCH="'"$1"'"; sweep; echo "rc=$?"' 2>/dev/null | tail -1
}

# --- NET_SWEEP_BATCH=0 ------------------------------------------------------
eq "нулев batch отказва sweep" 'rc=1' "$(do_sweep 0)"
eq "нулев batch не праща НИТО ЕДИН ping" '0' "$(wc -l < "$PING_CALLS")"
has "и логът казва защо" 'NET_SWEEP_BATCH' "$(cat "$LOGF")"

# --- нечислова стойност -----------------------------------------------------
eq "нечислов batch отказва sweep" 'rc=1' "$(do_sweep abc)"
eq "нечислов batch не праща ping" '0' "$(wc -l < "$PING_CALLS")"

# --- валидна стойност: sweep работи както преди ------------------------------
RC=$(do_sweep 32)
eq "валиден batch пуска sweep" 'rc=0' "$RC"
eq "валиден batch пингва целия /24 без .0 и .255" '254' "$(wc -l < "$PING_CALLS")"

summary
