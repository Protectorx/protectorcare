-- Message queues: the pgmq project's own install script (vendor/pgmq-1.5.1.sql, pure SQL, PostgreSQL licence),
-- loaded as plain objects instead of as an extension.
create schema if not exists pgmq;
\ir vendor/pgmq-1.5.1.sql
