-- ─────────────────────────────────────────────────────────────────────
-- Enable pgcrypto extension for gen_random_bytes().
--
-- Migration 20260503113332 uses encode(gen_random_bytes(24), 'hex') as a
-- column DEFAULT but never installs the extension. Older Supabase
-- projects had pgcrypto enabled by default; new ones don't. Adding the
-- CREATE EXTENSION here keeps the migration set self-contained.
-- ─────────────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
