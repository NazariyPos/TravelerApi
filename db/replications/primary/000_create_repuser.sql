-- Користувач, під яким standby отримує WAL з primary
CREATE ROLE repuser WITH LOGIN REPLICATION PASSWORD 'rep_pass';
