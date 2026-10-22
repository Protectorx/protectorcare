-- Staff can read each family contact's sharing scope (E2E #10).
--
-- Portals → Family portal listed full-access and care-only contacts alike ("Consented access to care
-- updates"): it never read family_portal_users.access_scope. The page now reads access_scope and
-- access_scope_set_at, and this makes those columns readable.
--
-- 20260925150000_portal_access_hardening replaced the table-level SELECT on family_portal_users with a
-- column list, so the token material (access_token, access_token_hash) is never readable through the
-- API. A column grant does not cover columns added later, and these were never granted:
--   access_scope, access_scope_set_at, access_scope_set_by   (20260928150000_mobile_portals)
--   nominated_by, nominated_at, nomination_note               (20261002030000_participant_docs_agreement_nomination)
-- so an API read of any of them as a signed-in user failed with "permission denied for table
-- family_portal_users" (Portals → Family portal, and Client Management → the client → Family Portal).
--
-- Re-grant every column except the token material, exactly as 20260925150000 did (revoke the table-level
-- SELECT first, which also drops the old column grants, so a database whose grants drifted back to a
-- table-level SELECT ends up with the token columns hidden again too). Which ROWS a user sees is
-- unchanged: RLS still limits it to tenant staff (family_portal_users_staff_read) and a family member's
-- own row. anon gets nothing. No function, table or policy changes.
revoke select on public.family_portal_users from authenticated, anon;
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'family_portal_users'
     and column_name not in ('access_token', 'access_token_hash');
  execute format('grant select (%s) on public.family_portal_users to authenticated', v_cols);
end $$;
