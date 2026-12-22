#!/usr/bin/env bash
set -euo pipefail

# Під час першого запуску standby копіює весь кластер з primary.
# Параметр -R створює standby.signal та записує primary_conninfo.
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "Copying data from primary..."
  mkdir -p "$PGDATA"
  # Залишки перерваного копіювання
  find "$PGDATA" -mindepth 1 -delete
  chown -R postgres:postgres /var/lib/postgresql
  chmod 700 "$PGDATA"
  gosu postgres pg_basebackup \
    -d "host=postgres port=5432 user=repuser password=rep_pass application_name=tp_replica" \
    -D "$PGDATA" -S tp_replica_slot -X stream -c fast -R
  echo "Base backup completed"
fi

exec docker-entrypoint.sh "$@"
