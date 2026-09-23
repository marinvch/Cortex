# Общи помощници за тестовете. Всеки тест файл ги source-ва.
#
# Правило: нито един тест не докосва живата машина — без Docker, без мрежа, без
# RAID масива, без истински API ключове. Каквото не може да се тества така, не се
# тества; вместо това се казва защо в началото на файла.

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PASS=0; FAIL=0

ok(){  printf '  ok   %s\n' "$1"; PASS=$((PASS+1)); }
bad(){ printf '  FAIL %s\n     %s\n' "$1" "$2"; FAIL=$((FAIL+1)); }

# has <етикет> <очакван подниз> <реален изход>
has(){
  case "$3" in
    *"$2"*) ok "$1" ;;
    *)      bad "$1" "очаквах да съдържа: $2"$'\n     '"получих: $3" ;;
  esac
}

# hasnt <етикет> <нежелан подниз> <реален изход>
hasnt(){
  case "$3" in
    *"$2"*) bad "$1" "не биваше да съдържа: $2"$'\n     '"получих: $3" ;;
    *)      ok "$1" ;;
  esac
}

# eq <етикет> <очаквано> <получено>
eq(){ [ "$2" = "$3" ] && ok "$1" || bad "$1" "очаквах '$2', получих '$3'"; }

# Стъб за `docker`, поставен най-отпред в PATH. Скриптовете четат Immich базата през
# `docker exec … psql`; стъбът връща фикстура, вместо да пита живия контейнер.
# stub_docker <изход на stdout> [код за изход]
stub_docker(){
  mkdir -p "$T/bin"
  { echo '#!/bin/bash'
    printf 'cat <<%s\n%s\n%s\n' "'HOMELAB_EOF'" "$1" "HOMELAB_EOF"
    echo "exit ${2:-0}"
  } > "$T/bin/docker"
  chmod +x "$T/bin/docker"
  PATH="$T/bin:$PATH"
}

summary(){
  echo
  echo "passed: $PASS  failed: $FAIL"
  [ "$FAIL" -eq 0 ]
}
