#!/usr/bin/env bash
set -euo pipefail

# Виконує *.sql та *.sh з каталогу в порядку числових префіксів
run_dir() {
  local dir="$1" f
  [ -d "$dir" ] || return 0
  for f in "$dir"/*; do
    case "$f" in
      *.sql)
        echo "Applying SQL: $f"
        psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f "$f"
        ;;
      *.sh)
        echo "Running SH: $f"
        bash "$f"
        ;;
    esac
  done
}

run_dir "/docker-entrypoint-migrations"
run_dir "/docker-entrypoint-replications"
