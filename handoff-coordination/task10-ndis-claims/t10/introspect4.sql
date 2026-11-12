\pset pager off
\echo ===== tg_ndis_claims_encrypt_pii =====
select pg_get_functiondef('public.tg_ndis_claims_encrypt_pii()'::regprocedure);
\echo ===== tg_webhook_claim_rejected =====
select pg_get_functiondef('public.tg_webhook_claim_rejected()'::regprocedure);
\echo ===== tg_block_auditor_writes =====
select pg_get_functiondef('public.tg_block_auditor_writes()'::regprocedure);
\echo ===== claim_gates_for =====
select pg_get_functiondef('public.claim_gates_for(uuid)'::regprocedure);
\echo ===== claim_gate_config default columns =====
select column_name, column_default from information_schema.columns where table_schema='public' and table_name='claim_gate_config' order by ordinal_position;
