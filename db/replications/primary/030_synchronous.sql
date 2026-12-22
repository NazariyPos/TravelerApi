-- Параметри набувають чинності після завершення ініціалізації та перезапуску сервера.
-- Якби вони діяли одразу, ініціалізація чекала б на standby, якого ще не існує.
ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (tp_replica)';
-- COMMIT завершується лише після того, як standby застосував зміни
ALTER SYSTEM SET synchronous_commit = 'remote_apply';
