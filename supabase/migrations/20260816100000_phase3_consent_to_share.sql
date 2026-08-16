-- Phase 3 slice 2 — consent to share (spec §8.2).
--
-- WHAT WAS WRONG. `client_consents` existed but was a schema-only feature: the only writer in the
-- whole codebase was the demo seeder. Worse, it could not express the thing the spec actually asks
-- for. A consent record said "this client consented to <type>" and nothing about WHO the information
-- may go to, WHICH information, or WHY — so it could not answer the only question a disclosure
-- decision ever asks: "am I allowed to send THIS to THEM?"
--
-- Three consequences, all live:
--   * `compute_intake_completeness` requires an active consent to set can_activate. Nothing writes
--     consents, so that check could never pass and the activation gate was permanently unsatisfiable.
--   * Withdrawal was a bare `revoked_at` with no actor and no reason — useless as evidence, and the
--     one thing a complaint or an audit will ask about first.
--   * RLS was a single FOR ALL tenant policy, so a consent record could be edited or deleted after
--     the fact by anyone in the tenant. A consent you can silently rewrite is not evidence of consent.
--
-- MODEL. A consent row is an immutable record of something a person did at a point in time. The only
-- state change permitted is a one-way grant -> revoked transition, and even that is append-in-place
-- through a definer function that stamps who/when/why and can never touch anything else. Correcting
-- a mistake means superseding the row, not editing it — `supersedes` keeps the chain intact.

-- ---------------------------------------------------------------------------
-- 1. Say who, what and why
-- ---------------------------------------------------------------------------
alter table public.client_consents
  -- WHO the information may be disclosed to.
  add column if not exists share_with_kind text,
  add column if not exists share_with_entity_id uuid,
  add column if not exists share_with_name text,
  -- WHICH categories. Deliberately an array of coarse categories, not field paths: a person consents
  -- to "my health information", not to `clients.gp_name`, and a consent that enumerates columns
  -- silently narrows the moment someone adds one.
  add column if not exists scope text[] not null default '{}',
  -- WHY. Free text, because purpose limitation is a sentence, not an enum.
  add column if not exists purpose text,
  -- HOW it was captured, and the evidence.
  add column if not exists source text not null default 'portal',
  add column if not exists evidence_ref text,
  -- Withdrawal, as evidence rather than a flag.
  add column if not exists revoked_by uuid,
  add column if not exists revocation_reason text,
  -- Correction chain: a superseding row points at the one it replaces.
  add column if not exists supersedes uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_consents_supersedes_fk') then
    alter table public.client_consents
      add constraint client_consents_supersedes_fk
      foreign key (supersedes) references public.client_consents(id) on delete set null;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'client_consents_share_with_kind_ck') then
    alter table public.client_consents
      add constraint client_consents_share_with_kind_ck check (
        share_with_kind is null or share_with_kind in (
          'provider','subcontractor','plan_manager','support_coordinator','family','advocate',
          'health_service','government','other'
        ));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'client_consents_source_ck') then
    alter table public.client_consents
      add constraint client_consents_source_ck
      check (source in ('portal','paper','verbal','imported'));
  end if;

  -- A revocation is only meaningful with an actor. Enforced as a pair so a bare revoked_at — the
  -- exact useless shape this migration is replacing — cannot be written again.
  if not exists (select 1 from pg_constraint where conname = 'client_consents_revocation_ck') then
    alter table public.client_consents
      add constraint client_consents_revocation_ck
      check ((revoked_at is null and revoked_by is null) or (revoked_at is not null and revoked_by is not null));
  end if;
end $$;

comment on column public.client_consents.scope is
  'Coarse categories of information this consent covers (personal_details, health_information, '
  'plan_and_funding, incidents, progress_notes, financial, photos_media). Categories, not column '
  'names: a person consents to "my health information", and a field-path list would silently narrow '
  'the moment a column is added.';
comment on column public.client_consents.share_with_kind is
  'The KIND of party information may be disclosed to. Paired with share_with_entity_id for a party '
  'we hold a record for, or share_with_name for an external one.';

create index if not exists client_consents_lookup_idx
  on public.client_consents (client_id, consent_type, revoked_at);
create index if not exists client_consents_share_idx
  on public.client_consents (client_id, share_with_kind, share_with_entity_id);

-- ---------------------------------------------------------------------------
-- 2. Append-only: a consent record cannot be edited or deleted
-- ---------------------------------------------------------------------------
drop policy if exists "Tenant isolation for client_consents" on public.client_consents;

create policy cc_tenant_read on public.client_consents
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Staff record consent on a person's behalf (paper form, verbal in a meeting). The client and their
-- family record their own. `viewer` and `auditor` never write.
create policy cc_insert on public.client_consents
  for insert to authenticated
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (
      public.has_role(auth.uid(), 'company_admin')
      or public.has_role(auth.uid(), 'platform_admin')
      or public.has_role(auth.uid(), 'manager')
      or public.has_role(auth.uid(), 'employee')
      or public.has_role(auth.uid(), 'client')
      or public.has_role(auth.uid(), 'family')
    )
  );

-- No UPDATE and no DELETE policy at all. RLS with no permissive policy denies absolutely, so the
-- ONLY way a row can change is revoke_client_consent() below, which is SECURITY DEFINER and can
-- write exactly three columns. This is what makes the record evidence rather than a note.
comment on table public.client_consents is
  'Append-only record of consent. No UPDATE or DELETE policy exists by design — the sole permitted '
  'mutation is the one-way grant->revoked transition performed by revoke_client_consent(). Correct a '
  'mistake by inserting a superseding row (supersedes), never by editing history.';

drop trigger if exists trg_client_consents_audit on public.client_consents;
create trigger trg_client_consents_audit
  after insert or update or delete on public.client_consents
  for each row execute function public.tg_audit_row();

-- ---------------------------------------------------------------------------
-- 3. Grant, revoke, and the question that actually gets asked
-- ---------------------------------------------------------------------------
create or replace function public.grant_client_consent(
  _client_id uuid,
  _consent_type text,
  _scope text[] default '{}',
  _share_with_kind text default null,
  _share_with_entity_id uuid default null,
  _share_with_name text default null,
  _purpose text default null,
  _expires_at timestamptz default null,
  _source text default 'portal',
  _evidence_ref text default null,
  _consent_text_version text default null,
  _supersedes uuid default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then
    raise exception 'client not found' using errcode = '42704';
  end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden: client belongs to another organisation' using errcode = '42501';
  end if;

  insert into public.client_consents (
    tenant_id, client_id, consent_type, scope, share_with_kind, share_with_entity_id,
    share_with_name, purpose, granted_by, granted_at, expires_at, source, evidence_ref,
    consent_text_version, supersedes
  ) values (
    v_tenant, _client_id, _consent_type, coalesce(_scope, '{}'), _share_with_kind,
    _share_with_entity_id, _share_with_name, _purpose, auth.uid(), now(), _expires_at,
    coalesce(_source, 'portal'), _evidence_ref, _consent_text_version, _supersedes
  )
  returning id into v_id;

  return v_id;
end $$;

revoke all on function public.grant_client_consent(uuid,text,text[],text,uuid,text,text,timestamptz,text,text,text,uuid) from public, anon;
grant execute on function public.grant_client_consent(uuid,text,text[],text,uuid,text,text,timestamptz,text,text,text,uuid) to authenticated, service_role;

create or replace function public.revoke_client_consent(
  _consent_id uuid,
  _reason text
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_revoked timestamptz;
begin
  if coalesce(btrim(_reason), '') = '' then
    raise exception 'a withdrawal needs a reason' using errcode = '22023';
  end if;

  select tenant_id, revoked_at into v_tenant, v_revoked
    from public.client_consents where id = _consent_id;
  if v_tenant is null then
    raise exception 'consent not found' using errcode = '42704';
  end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Idempotent but not silently so: re-revoking would overwrite the original actor and timestamp,
  -- which is precisely the history this table exists to protect.
  if v_revoked is not null then
    raise exception 'this consent was already withdrawn on %', v_revoked using errcode = '22023';
  end if;

  update public.client_consents
     set revoked_at = now(), revoked_by = auth.uid(), revocation_reason = _reason
   where id = _consent_id;
end $$;

revoke all on function public.revoke_client_consent(uuid,text) from public, anon;
grant execute on function public.revoke_client_consent(uuid,text) to authenticated, service_role;

comment on function public.revoke_client_consent(uuid,text) is
  'The ONLY permitted mutation of a consent row. Stamps revoked_at/revoked_by/revocation_reason and '
  'nothing else; refuses to re-revoke, because overwriting the original actor and timestamp would '
  'destroy the very history this table exists to hold.';

-- The question every disclosure decision actually asks.
create or replace function public.has_active_consent(
  _client_id uuid,
  _consent_type text,
  _scope_item text default null,
  _share_with_kind text default null,
  _share_with_entity_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (
    select 1 from public.client_consents c
     where c.client_id = _client_id
       and c.consent_type = _consent_type
       and c.revoked_at is null
       and (c.expires_at is null or c.expires_at > now())
       -- A consent with no scope recorded covers only the bare type; asking about a specific
       -- category requires that category to have been named. Silence is not consent.
       and (_scope_item is null or _scope_item = any(c.scope))
       and (_share_with_kind is null or c.share_with_kind = _share_with_kind)
       and (_share_with_entity_id is null or c.share_with_entity_id = _share_with_entity_id)
  );
$$;

revoke all on function public.has_active_consent(uuid,text,text,text,uuid) from public, anon;
grant execute on function public.has_active_consent(uuid,text,text,text,uuid) to authenticated, service_role;

comment on function public.has_active_consent(uuid,text,text,text,uuid) is
  'Answers "may I disclose THIS to THEM?". A consent whose scope array does not name the category '
  'being asked about does NOT cover it — silence is not consent.';

-- ---------------------------------------------------------------------------
-- 4. Assertions
-- ---------------------------------------------------------------------------
do $$
declare n int;
begin
  select count(*) into n from pg_policies
   where schemaname='public' and tablename='client_consents'
     and permissive='PERMISSIVE' and cmd in ('UPDATE','DELETE','ALL');
  if n > 0 then
    raise exception 'client_consents must have no permissive UPDATE/DELETE/ALL policy — found %', n;
  end if;

  if not exists (select 1 from pg_policies
                  where schemaname='public' and tablename='client_consents' and policyname='cc_insert') then
    raise exception 'the consent insert policy is missing';
  end if;

  -- The revocation pair constraint is the one that stops a bare revoked_at reappearing.
  if not exists (select 1 from pg_constraint where conname='client_consents_revocation_ck') then
    raise exception 'the revocation actor constraint is missing';
  end if;
end $$;
