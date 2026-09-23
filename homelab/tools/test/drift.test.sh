#!/bin/bash
# Тестове за homelab-drift.sh. Синтетични фикстури — не докосват живата машина.
set -uo pipefail

DRIFT="$(cd "$(dirname "$0")/.." && pwd)/homelab-drift.sh"
PASS=0; FAIL=0
ok(){   printf '  ok   %s\n' "$1"; PASS=$((PASS+1)); }
bad(){  printf '  FAIL %s\n     %s\n' "$1" "$2"; FAIL=$((FAIL+1)); }

setup(){ # създава празен свят: $T/repo и $T/live
  T="$(mktemp -d)"
  mkdir -p "$T/repo/scripts" "$T/repo/monitor" "$T/repo/cron" "$T/repo/system" "$T/live" "$T/mon"
  : > "$T/repo/cron/casaos.crontab"
}
teardown(){ rm -rf "$T"; }

run(){ HOMELAB_REPO="$T/repo" HOMELAB_LIVE_BIN="$T/live" HOMELAB_LIVE_MON="$T/mon" \
       HOMELAB_CRONTAB_CMD="${STUB_CRON:-true}" HOMELAB_ROOT_CRONTAB_CMD="true" \
       bash "$DRIFT" "$@" 2>&1; }

# --- чист случай ------------------------------------------------------------------------
setup
echo 'echo hi' > "$T/repo/scripts/a.sh"; cp "$T/repo/scripts/a.sh" "$T/live/a.sh"
out="$(run)"; rc=$?
[ $rc -eq 0 ] && ok "идентични файлове → изход 0" || bad "идентични файлове → изход 0" "rc=$rc: $out"
echo "$out" | grep -q 'дрейф: няма' && ok "и го казва" || bad "и го казва" "$out"
teardown

# --- различен скрипт --------------------------------------------------------------------
setup
echo 'echo hi'  > "$T/repo/scripts/a.sh"
echo 'echo ПРОМЕНЕНО' > "$T/live/a.sh"
out="$(run)"; rc=$?
[ $rc -eq 1 ] && ok "различен скрипт → изход 1" || bad "различен скрипт → изход 1" "rc=$rc"
echo "$out" | grep -q 'различен скрипт' && ok "назовава го" || bad "назовава го" "$out"
echo "$out" | grep -q "$T/live/a.sh" && ok "с пълния път" || bad "с пълния път" "$out"
teardown

# --- липсващ на машината ----------------------------------------------------------------
setup
echo 'echo hi' > "$T/repo/scripts/gone.sh"
out="$(run)"
echo "$out" | grep -q 'липсва на машината' && ok "липсващ жив файл се лови" || bad "липсващ жив файл се лови" "$out"
teardown

# --- cron сочи към липсващ файл (аварията от юли) ---------------------------------------
setup
printf '0 6 * * * bash /nowhere/missing.sh\n' > "$T/repo/cron/casaos.crontab"
out="$(run)"
echo "$out" | grep -q 'cron вика липсващ файл: /nowhere/missing.sh' \
  && ok "cron към липсващ файл се лови" || bad "cron към липсващ файл се лови" "$out"
teardown

# --- коментиран cron ред не се брои ------------------------------------------------------
setup
printf '# 0 6 * * * bash /nowhere/missing.sh\n' > "$T/repo/cron/casaos.crontab"
out="$(run)"
echo "$out" | grep -q 'липсващ файл' && bad "коментар се пропуска" "$out" || ok "коментар се пропуска"
teardown

# --- съществуващ cron таргет не вдига находка --------------------------------------------
setup
echo x > "$T/live/real.sh"
printf "0 6 * * * bash $T/live/real.sh\n" > "$T/repo/cron/casaos.crontab"
out="$(run)"
echo "$out" | grep -q 'липсващ файл' && bad "съществуващ таргет мълчи" "$out" || ok "съществуващ таргет мълчи"
teardown

# --- monitor/ файл се сравнява -----------------------------------------------------------
setup
echo 'A=1' > "$T/repo/monitor/config.env"
echo 'A=2' > "$T/mon/config.env"
out="$(run)"
echo "$out" | grep -q 'различен файл.*config.env' && ok "monitor файл се сравнява" || bad "monitor файл се сравнява" "$out"
teardown

# --- .bak файловете се пропускат ---------------------------------------------------------
setup
echo 'x' > "$T/repo/monitor/n.sh.bak.20260810"
out="$(run)"; rc=$?
[ $rc -eq 0 ] && ok ".bak се пропуска" || bad ".bak се пропуска" "$out"
teardown

# --- празен crontab при непразно репо ----------------------------------------------------
setup
printf '0 6 * * * echo hi\n' > "$T/repo/cron/casaos.crontab"
out="$(run)"                       # стъбът връща празно, репото описва един ред
echo "$out" | grep -q 'casaos crontab е ПРАЗЕН' \
  && ok "празен crontab при непразно репо се лови" || bad "празен crontab при непразно репо се лови" "$out"
teardown

# --- разминат crontab -------------------------------------------------------------------
setup
printf '0 6 * * * echo hi\n' > "$T/repo/cron/casaos.crontab"
out="$(STUB_CRON='echo 0 7 * * * echo drugo' run)"
echo "$out" | grep -q 'casaos crontab се разминава' \
  && ok "разминат crontab се лови" || bad "разминат crontab се лови" "$out"
teardown

# --- съвпадащ crontab мълчи -------------------------------------------------------------
setup
printf '0 6 * * * echo hi\n' > "$T/repo/cron/casaos.crontab"
out="$(STUB_CRON='echo 0 6 * * * echo hi' run)"; rc=$?
[ $rc -eq 0 ] && ok "съвпадащ crontab мълчи" || bad "съвпадащ crontab мълчи" "$out"
teardown

# --- --adopt не пипа нищо само́ ------------------------------------------------------------
setup
echo 'echo hi'  > "$T/repo/scripts/a.sh"
echo 'echo друго' > "$T/live/a.sh"
before="$(cat "$T/repo/scripts/a.sh")"
out="$(run --adopt)"; rc=$?
[ "$(cat "$T/repo/scripts/a.sh")" = "$before" ] && ok "--adopt не презаписва репото сам" || bad "--adopt не презаписва репото сам" "промени файла"
echo "$out" | grep -q 'git commit' && ok "--adopt показва ръчната команда" || bad "--adopt показва ръчната команда" "$out"
[ $rc -eq 0 ] && ok "--adopt излиза с 0" || bad "--adopt излиза с 0" "rc=$rc"
teardown

echo
echo "passed: $PASS  failed: $FAIL"
[ $FAIL -eq 0 ]
