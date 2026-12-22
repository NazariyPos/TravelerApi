-- Користувач, під яким standby отримує WAL з primary.
-- Логін та пароль передаються через змінні оточення контейнера.
\getenv repl_user REPLICATION_USER
\getenv repl_password REPLICATION_PASSWORD
CREATE ROLE :"repl_user" WITH LOGIN REPLICATION PASSWORD :'repl_password';
