-- E2E #16 (HIGH) — Plan manager → Onboard client: attaching the NDIS plan and pressing "Send to
-- provider" failed with the raw "new row violates row-level security policy", and nothing was sent.
--
-- Root cause: the storage INSERT policy pm_onboarding_entity_write (20260926120000_pm_workspace.sql)
-- checks the uploader's firm membership by JOINING public.business_entities to confirm the firm is a
-- plan-management entity. Storage policies run as the caller, so that join is filtered by
-- business_entities' only read policy, be_tenant_read (tenant_id = get_user_tenant_id(auth.uid())).
-- The plan-management firm's entity row lives in the provider (PRTCAS) tenant, but an approved plan
-- manager's profile.tenant_id is their own provisioned workspace (record_onboarding_review →
-- provision_subcontractor_workspace sets profiles.tenant_id = business_entities.own_tenant_id). The
-- join therefore found nothing and every upload was refused — for exactly the people the feature is for.
--
-- Fix: the membership check moves into a SECURITY DEFINER helper that reads the membership and the
-- entity without the caller's RLS, but only ever answers for the CALLER (auth.uid()), so it reveals
-- nothing about anybody else. Isolation is unchanged: the first folder of the object key must be a
-- plan-management firm the caller actively owns/administers, the firm must be active (the same rule
-- submit_pm_onboarding applies), and the key must have the {entity}/{request}/{file} shape the app
-- writes and submit_pm_onboarding later pins to the request. Auditors are read-only.

create or replace function public.pm_onboarding_upload_allowed(_object_name text)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select auth.uid() is not null
     and not public.current_user_is_auditor()
     and coalesce(split_part(_object_name, '/', 3), '') <> ''
     and split_part(_object_name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (
       select 1
         from public.business_entity_members m
         join public.business_entities b on b.id = m.entity_id
        where m.user_id = auth.uid()
          and m.active
          and m.role in ('owner', 'admin')
          and b.entity_type = 'plan_management'
          and b.status = 'active'
          and m.entity_id::text = split_part(_object_name, '/', 1)
     );
$$;
comment on function public.pm_onboarding_upload_allowed(text) is
  'Storage policy helper for the pm-onboarding bucket: true when the CALLER is an active owner/admin of the active plan-management firm named by the first folder of the object key ({entity}/{request uuid}/{file}). SECURITY DEFINER so the check does not depend on business_entities RLS (a plan manager''s profile tenant is their own workspace, not the tenant the firm''s entity row lives in).';
-- Storage policies are evaluated as the caller, so authenticated needs EXECUTE. It answers only for
-- auth.uid(), so granting it leaks nothing about other users. anon never uploads here.
revoke all on function public.pm_onboarding_upload_allowed(text) from public, anon;
grant execute on function public.pm_onboarding_upload_allowed(text) to authenticated;

drop policy if exists pm_onboarding_entity_write on storage.objects;
create policy pm_onboarding_entity_write on storage.objects for insert to authenticated
with check (
  bucket_id = 'pm-onboarding'
  and public.pm_onboarding_upload_allowed(name)
);
comment on policy pm_onboarding_entity_write on storage.objects is
  'Plan-management firm owners/admins upload NDIS plans for onboarding requests under {entity}/{request}/{file}. Membership is checked by public.pm_onboarding_upload_allowed (SECURITY DEFINER, caller-only) — E2E #16.';
