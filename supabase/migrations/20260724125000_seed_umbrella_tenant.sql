-- Fresh-replay prerequisite (surfaced by the db-regression gate): the NDIS knowledge-hub content
-- seeds (20260724130000..20260724180000) INSERT public.knowledge_articles rows keyed to the PRTCAS
-- umbrella tenant 3db2f3f3-58b7-444b-a559-8bce95368eec via a tenant_id FK. That tenant exists in
-- production but nothing creates it on a fresh build, so replay fails:
--   insert or update on "knowledge_articles" violates FK "knowledge_articles_tenant_id_fkey"
--
-- Seed the umbrella tenant here — before the first content batch — so the public articles load on a
-- fresh build too. Idempotent (ON CONFLICT DO NOTHING); a no-op against production, which already has
-- this tenant. (The per-persona test-account seeds that also reference this tenant are self-guarded:
-- they skip unless app.test_account_password is set, so they need nothing here.)

insert into public.tenants (id, name, slug)
values ('3db2f3f3-58b7-444b-a559-8bce95368eec', 'Protector & Care', 'prtcas-umbrella')
on conflict (id) do nothing;
