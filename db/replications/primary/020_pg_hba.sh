#!/usr/bin/env bash
set -euo pipefail
# Дозволити standby підключатися за протоколом реплікації
echo "host replication repuser 0.0.0.0/0 scram-sha-256" >> "${PGDATA}/pg_hba.conf"
