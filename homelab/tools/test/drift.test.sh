#!/bin/bash
# Тестове за homelab-drift.sh. Синтетични фикстури — не докосват живата машина.
# Всеки тест строи собствено git репо в $T/repo; HOMELAB_REPO сочи $T/repo/homelab.
set -uo pipefail

DRIFT="$(cd "$(dirname "$0")/.." && pwd)/homelab-drift.sh"
PASS=0; FAIL=0
ok(){   printf '  ok   %s\n' "$1"; PASS=$((PASS+1)); }
bad(){  printf '  FAIL %s\n     %s\n' "$1" "$2"; FAIL=$((FAIL+1)); }

gitc(){ git -C "$T/repo" -c user.email=t@t -c user.name=t "$@"; }

setup(){ # чисто, записано репо: $T/repo/homelab/{cron,system} и $T/live за таргети
  T="$(mktemp -d)"
  mkdir -p "$T/repo/homelab/cron" "$T/repo/homelab/system" "$T/repo/tools" "$T/live"
  : > "$T/repo/homelab/cron/casaos.crontab"
  : > "$T/repo/homelab/system/.gitkeep"
  git -C "$T/repo" init -q
  gitc add -A && gitc commit -q -m init
}
teardown(){ rm -rf "$T"; }

run(){ HOMELAB_REPO="$T/repo/homelab" \
       HOMELAB_CRONTAB_CMD="${STUB_CRON:-true}" HOMELAB_ROOT_CRONTAB_CMD="${STUB_ROOT:-true}" \
       bash "$DRIFT" "$@" 2>&1; }

# --- чист случай ------------------------------------------------------------------------
setup
out="$(run)"; rc=$?
[ $rc -eq 0 ] && ok "чисто състояние → изход 0" || bad "чисто състояние → изход 0" "rc=$rc: $out"
echo "$out" | grep -q 'дрейф: няма' && ok "и го казва" || bad "и го казва" "$out"
teardown

# --- cron сочи към липсващ файл (аварията от юли) ---------------------------------------
setup
printf '0 6 * * * bash /nowhere/missing.sh\n' > "$T/repo/homelab/cron/casaos.crontab"
gitc add -A && gitc commit -q -m c
out="$(run)"
echo "$out" | grep -q 'cron вика липсващ файл: /nowhere/missing.sh' \
  && ok "cron към липсващ файл се лови" || bad "cron към липсващ файл се лови" "$out"
teardown

# --- коментиран cron ред не се брои ------------------------------------------------------
setup
printf '# 0 6 * * * bash /nowhere/missing.sh\n' > "$T/repo/homelab/cron/casaos.crontab"
gitc add -A && gitc commit -q -m c
out="$(run)"
echo "$out" | grep -q 'липсващ файл' && bad "коментар се пропуска" "$out" || ok "коментар се пропуска"
teardown

# --- съществуващ cron таргет не вдига находка --------------------------------------------
setup
echo x > "$T/repo/tools/real.sh"
printf "0 6 * * * bash $T/repo/tools/real.sh\n" > "$T/repo/homelab/cron/casaos.crontab"
gitc add -A && gitc commit -q -m c
out="$(run)"
echo "$out" | grep -q 'липсващ файл' && bad "съществуващ таргет мълчи" "$out" || ok "съществуващ таргет мълчи"
teardown

# --- празен crontab при непразно репо ----------------------------------------------------
setup
printf '0 6 * * * echo hi\n' > "$T/repo/homelab/cron/casaos.crontab"
gitc add -A && gitc commit -q -m c
out="$(run)"                       # стъбът връща празно, репото описва един ред
echo "$out" | grep -q 'casaos crontab е ПРАЗЕН' \
  && ok "празен crontab при непразно репо се лови" || bad "празен crontab при непразно репо се лови" "$out"
teardown

# --- разминат crontab -------------------------------------------------------------------
setup
printf '0 6 * * * echo hi\n' > "$T/repo/homelab/cron/casaos.crontab"
gitc add -A && gitc commit -q -m c
out="$(STUB_CRON='echo 0 7 * * * echo drugo' run)"
echo "$out" | grep -q 'casaos crontab се разминава' \
  && ok "разминат crontab се лови" || bad "разминат crontab се лови" "$out"
teardown

# --- съвпадащ crontab мълчи -------------------------------------------------------------
setup
printf '0 6 * * * echo hi\n' > "$T/repo/homelab/cron/casaos.crontab"
gitc add -A && gitc commit -q -m c
out="$(STUB_CRON='echo 0 6 * * * echo hi' run)"; rc=$?
[ $rc -eq 0 ] && ok "съвпадащ crontab мълчи" || bad "съвпадащ crontab мълчи" "rc=$rc: $out"
teardown

# --- разхвърлян файл извън репото --------------------------------------------------------
setup
out="$(STUB_CRON='echo 0 6 * * * bash /home/nobody/loose.sh' run)"
echo "$out" | grep -q 'cron изпълнява файл извън репото: /home/nobody/loose.sh' \
  && ok "файл извън репото се лови" || bad "файл извън репото се лови" "$out"
teardown

# --- път вътре в git дървото (извън homelab/) не е находка -------------------------------
setup
out="$(STUB_CRON="echo 0 6 * * * bash $T/repo/tools/x.sh" run)"
echo "$out" | grep -q 'извън репото' && bad "път в дървото мълчи" "$out" || ok "път в дървото мълчи"
teardown

# --- root crontab също се проверява ------------------------------------------------------
setup
out="$(STUB_ROOT='echo 5 3 * * * /opt/loose.py' run)"
echo "$out" | grep -q 'извън репото: /opt/loose.py' \
  && ok "root crontab също се проверява" || bad "root crontab също се проверява" "$out"
teardown

# --- коментиран ред в живия crontab се пропуска ------------------------------------------
setup
out="$(STUB_CRON='echo # 0 6 * * * bash /home/nobody/old.sh' run)"
echo "$out" | grep -q 'извън репото' && bad "коментар в живия се пропуска" "$out" || ok "коментар в живия се пропуска"
teardown

# --- разрешен външен път мълчи -----------------------------------------------------------
setup
out="$(HOMELAB_DRIFT_EXTERNAL_OK="/mnt/x/backup.sh" STUB_CRON='echo 0 3 * * * /mnt/x/backup.sh' run)"
echo "$out" | grep -q 'извън репото' && bad "разрешен външен път мълчи" "$out" || ok "разрешен външен път мълчи"
teardown

# --- незаписана промяна под homelab/ -----------------------------------------------------
setup
echo 'нещо' > "$T/repo/homelab/system/new.conf"
out="$(run)"; rc=$?
echo "$out" | grep -q 'незаписани промени в homelab/: 1 файла' && ok "незаписана промяна се лови" || bad "незаписана промяна се лови" "$out"
echo "$out" | grep -q 'new.conf' && ok "и назовава файла" || bad "и назовава файла" "$out"
[ $rc -eq 1 ] && ok "изход 1" || bad "изход 1" "rc=$rc"
teardown

# --- неследен файл извън homelab/ мълчи --------------------------------------------------
setup
echo 'x' > "$T/repo/tools/untracked.txt"
out="$(run)"; rc=$?
[ $rc -eq 0 ] && ok "промяна извън homelab/ мълчи" || bad "промяна извън homelab/ мълчи" "rc=$rc: $out"
teardown

# --- не е git репо → изход 2 -------------------------------------------------------------
setup
mkdir -p "$T/plain"
out="$(GIT_CEILING_DIRECTORIES="$T" HOMELAB_REPO="$T/plain" HOMELAB_CRONTAB_CMD=true HOMELAB_ROOT_CRONTAB_CMD=true bash "$DRIFT" 2>&1)"; rc=$?
[ $rc -eq 2 ] && ok "не е git репо → изход 2" || bad "не е git репо → изход 2" "rc=$rc: $out"
teardown

# --- --adopt не пипа нищо сам ------------------------------------------------------------
setup
echo 'нещо' > "$T/repo/homelab/system/new.conf"
before="$(git -C "$T/repo" status --porcelain)"
out="$(run --adopt)"; rc=$?
[ "$(git -C "$T/repo" status --porcelain)" = "$before" ] && ok "--adopt не пипа репото" || bad "--adopt не пипа репото" "състоянието се промени"
echo "$out" | grep -q 'crontab -l >' && ok "--adopt показва ръчната команда" || bad "--adopt показва ръчната команда" "$out"
[ $rc -eq 0 ] && ok "--adopt излиза с 0" || bad "--adopt излиза с 0" "rc=$rc"
teardown

# --- --adopt без находки -----------------------------------------------------------------
setup
out="$(run --adopt)"; rc=$?
echo "$out" | grep -q 'няма какво да се приеме' && [ $rc -eq 0 ] && ok "--adopt без находки" || bad "--adopt без находки" "rc=$rc: $out"
teardown

echo
echo "passed: $PASS  failed: $FAIL"
[ $FAIL -eq 0 ]
