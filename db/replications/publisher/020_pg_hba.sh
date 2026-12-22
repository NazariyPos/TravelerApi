#!/usr/bin/env bash
set -euo pipefail
# Дозволити subscriber підключатися за паролем під користувачем repuser
echo "host all repuser 0.0.0.0/0 scram-sha-256" >> "${PGDATA}/pg_hba.conf"
