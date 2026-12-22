-- Слот не дозволяє primary видалити WAL, який standby ще не отримав
SELECT pg_create_physical_replication_slot('tp_replica_slot');
