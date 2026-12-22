#!/usr/bin/env bash
set -euo pipefail

# Повністю замінює стандартний pg_hba.conf образу, який дозволяє
# підключення будь-якого користувача до будь-якої бази з будь-якої адреси.
# samenet - лише адреси з внутрішньої мережі Docker, до якої підключено сервер.
cat > "${PGDATA}/pg_hba.conf" <<EOF
# TYPE  DATABASE        USER                 ADDRESS        METHOD
local   all             all                                 trust
host    all             all                  127.0.0.1/32   scram-sha-256
host    ${POSTGRES_DB}  ${POSTGRES_USER}     samenet        scram-sha-256
host    replication     ${REPLICATION_USER}  samenet        scram-sha-256
EOF
