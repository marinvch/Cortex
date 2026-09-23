#!/bin/bash
# Пуска всички тестове на репото. Изход 0 = всичко минава.
#
# Гледай БРОЯ, не само „0 failed". Празен списък от тестове също дава 0 failed —
# точно този капан е погълнал цял тестов пакет в ai-os веднъж (виж cortex.md).
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
total_pass=0; total_fail=0; files=0

for t in "$HERE"/*.test.sh; do
  [ -e "$t" ] || continue
  files=$((files+1))
  echo "== $(basename "$t")"
  out="$(bash "$t" 2>&1)"; rc=$?
  echo "$out" | sed 's/^/  /'
  line="$(echo "$out" | grep -oE 'passed: [0-9]+  failed: [0-9]+' | tail -1)"
  p="$(echo "$line" | grep -oE 'passed: [0-9]+' | grep -oE '[0-9]+')"
  f="$(echo "$line" | grep -oE 'failed: [0-9]+' | grep -oE '[0-9]+')"
  if [ -z "$p" ]; then
    echo "  !! $(basename "$t") не отчете брой (изход $rc) — броя го за провал"
    total_fail=$((total_fail+1)); continue
  fi
  total_pass=$((total_pass+p)); total_fail=$((total_fail+f))
  echo
done

echo "======================================================"
if [ "$files" -eq 0 ]; then
  echo "НИТО ЕДИН тестов файл не беше намерен в $HERE — това е провал, не успех."
  exit 2
fi
echo "$files файла · $total_pass passed · $total_fail failed"
[ "$total_fail" -eq 0 ]
