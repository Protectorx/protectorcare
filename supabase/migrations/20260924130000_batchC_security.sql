-- Batch C (QA audit 2026-09-24): three findings that all share one shape — a check that exists,
-- is correct about what it measures, and is reachable by someone it was never meant to answer.
--
--   1. The consent oracle. has_active_consent / has_participant_consent are SECURITY DEFINER and
--      take a bare client id. Any authenticated user could ask them about ANY client in ANY tenant.
--   2. The employees RLS fall-through. worker_self_scope said "…OR my_employee_id() IS NULL", so a
--      user holding the `employee` role with no linked employees row was treated as "not a worker"
--      and fell through to the tenant-wide permissive policy — bank, super and salary included.
--   3. ABN durability. The ATO checksum lived only in TypeScript, so every non-UI write path
--      (the public registration edge function, an import, a direct RPC) could store a made-up ABN.
--
-- Nothing here changes a single answer for a legitimate caller; each change removes a caller who
-- was never legitimate.


-- ===========================================================================================
-- 1. The consent oracle — a tenant guard on both consent predicates
-- ===========================================================================================
--
-- WHAT WAS WRONG. Both functions are SECURITY DEFINER (they must be: client_consents is append-only
-- and its RLS is deliberately narrow) and both take a client id with no tenant in sight. They are
-- granted to `authenticated`. So any signed-in user of any tenant could call
--
--     select has_participant_consent('<some uuid>');
--
-- and learn, one uuid at a time, whether that person has consent on record — and with
-- has_active_consent, whether they consented to share health information with a plan manager, and
-- whether that consent has since been withdrawn. No row is returned, so nothing in the RLS layer
-- objects; the answer itself is the disclosure. A boolean that discloses is still a disclosure, and
-- "is this person a participant at all?" is the first question you would want answered if you were
-- fishing. It is also trivially enumerable — client ids appear in URLs, exports and shared links.
--
-- THE GUARD. Two admissible callers, and only two:
--
--   * service_role — the edge functions. supabase/functions/family-verify calls has_active_consent
--     with the service key, where auth.uid() is NULL and there is no tenant to compare against;
--     that path is server-side code we wrote, and it does its own participant matching first.
--   * a tenant user asking about a client of THEIR OWN tenant.
--
-- WHICH TENANT COLUMN IS AUTHORITATIVE. client_consents carries its own tenant_id (NOT NULL, FK to
-- tenants, migration 20260405112835). It is a denormalised copy: the participant belongs to a tenant
-- via public.clients, and a consent belongs to a participant. The gate is therefore on
-- clients.tenant_id — the owning record — and the consent predicate below is left byte-identical to
-- the live definition. Filtering the consent rows by tenant as well would look stricter but would
-- change an answer for a legitimate caller if a single legacy row's denormalised copy had drifted:
-- a consent would silently read as absent, which in compute_intake_completeness means a participant
-- who cannot be activated. A guard must refuse the wrong caller, not quietly rewrite the answer for
-- the right one.
--
-- WHO THIS CHANGES. Nobody who was working:
--   * evaluate_change_request_gates (definer, run by tenant staff over their own tenant's requests)
--     — SECURITY DEFINER does not replace the request's JWT, so auth.uid() inside it is still the
--     caller and get_user_tenant_id() still resolves. Unchanged.
--   * compute_intake_completeness — already returns access_denied for a cross-tenant client, so the
--     guard can only agree with it.
--   * FamilyPortalTab — tenant staff, own tenant's clients. Unchanged.
--   * family-verify — service_role. Takes the first branch.
--   * A platform_admin asking about a client outside their own tenant now gets false rather than an
--     answer. That path does not exist in the app (every caller is tenant-scoped) and a platform
--     admin who needs it should be reading the consent record, not a boolean about it.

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
  -- TENANT GUARD. Evaluated first so a caller with no business asking gets `false` without the
  -- consent table ever being read. Fails closed: no tenant, no profile, no client → false.
  select (
      -- coalesce, not a bare comparison: auth.role() is NULL on a connection with no JWT, and
      -- `NULL or false` is NULL, which would make the whole function return NULL instead of false.
      -- A NULL consent answer is worse than a wrong one — `if not v_consent` in the change-request
      -- gate does not fire on NULL, so the caller would sail past the check. Three-valued logic is
      -- how a guard fails open; this keeps the guard strictly boolean.
      coalesce(auth.role(), '') = 'service_role'
      or exists (
        select 1 from public.clients cl
         where cl.id = _client_id
           and cl.tenant_id = public.get_user_tenant_id(auth.uid())
      )
    )
    and exists (
      select 1 from public.client_consents c
       where c.client_id = _client_id
         and c.consent_type = _consent_type
         and c.revoked_at is null
         and (c.expires_at is null or c.expires_at > now())
         and (_scope_item is null or _scope_item = any(c.scope))
         and (_share_with_kind is null or c.share_with_kind = _share_with_kind)
         and (_share_with_entity_id is null or c.share_with_entity_id = _share_with_entity_id)
    );
$$;

revoke all on function public.has_active_consent(uuid,text,text,text,uuid) from public, anon;
grant execute on function public.has_active_consent(uuid,text,text,text,uuid) to authenticated, service_role;

comment on function public.has_active_consent(uuid,text,text,text,uuid) is
  'Answers "may I disclose THIS to THEM?". A consent whose scope array does not name the category '
  'being asked about does NOT cover it — silence is not consent. Tenant-guarded: service_role, or a '
  'caller whose tenant owns the client. Any other caller gets false without the table being read, so '
  'the function cannot be used as a cross-tenant oracle.';

create or replace function public.has_participant_consent(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  -- The same tenant guard as has_active_consent, for the same reasons: see that function for why
  -- the gate is on clients.tenant_id rather than the denormalised client_consents.tenant_id, and
  -- why the service_role test is wrapped in coalesce rather than left to three-valued logic.
  select (
      coalesce(auth.role(), '') = 'service_role'
      or exists (
        select 1 from public.clients cl
         where cl.id = _client_id
           and cl.tenant_id = public.get_user_tenant_id(auth.uid())
      )
    )
    and exists (
      select 1 from public.client_consents
       where client_id = _client_id
         and granted_at is not null
         and revoked_at is null
         and (expires_at is null or expires_at > now())
         -- A third party's attestation is evidence, not the participant's own act.
         and coalesce(source, 'portal') <> 'referral_attestation'
    );
$$;

revoke all on function public.has_participant_consent(uuid) from public, anon;
grant execute on function public.has_participant_consent(uuid) to authenticated, service_role;

comment on function public.has_participant_consent(uuid) is
  'True only for consent the participant (or their nominee) gave directly. Excludes referral '
  'attestations, so a referrer ticking a box on a public form can never activate someone for '
  'service. Tenant-guarded: service_role, or a caller whose tenant owns the client.';


-- ===========================================================================================
-- 2. employees RLS — remove the unlinked-worker fall-through
-- ===========================================================================================
--
-- WHAT WAS WRONG. The restrictive pair read:
--
--   worker_self_scope  USING/CHECK (is_tenant_staff(uid) OR my_employee_id() IS NULL OR id = my_employee_id())
--   worker_no_delete   USING       (is_tenant_staff(uid) OR my_employee_id() IS NULL)
--
-- The middle branch was written to mean "this caller is not a worker, so worker scoping does not
-- apply to them" — and for a client, a family member or an auditor that reading is harmless because
-- some OTHER policy is what lets them in. But my_employee_id() returns NULL for two very different
-- people: someone who is not a worker, and a worker whose login is not linked to their employees row
-- yet. Batch A (20260924100000) documented exactly how common the second case is: every staff member
-- created in HR or by the CSV bulk invite starts unlinked, including the admin who signed the tenant
-- up. For those users the restrictive policy evaluated to true, the permissive "Tenant isolation"
-- policy admitted them on tenant_id alone, and they could SELECT every employees row in the tenant —
-- bank_bsb, bank_account_number, super fund, TFN, salary — and INSERT new ones. The person most
-- likely to be unlinked was a line worker, which is precisely who the policy exists to contain.
--
-- THE FIX. Say the thing the policy was always trying to say:
--   * tenant staff (manager / company_admin / platform_admin) see and write every row in the tenant;
--   * anyone else sees exactly the row that is theirs;
--   * `id = my_employee_id()` is NULL — i.e. false to RLS — for an unlinked caller, so they see
--     nothing. That is the correct answer: an unlinked account has no employee record to see.
--
-- HOW AN UNLINKED WORKER GETS OUT OF IT. link_my_employee_record() (Batch A) is SECURITY DEFINER,
-- runs as the function owner and is therefore unaffected by any policy on employees. It matches the
-- caller's own auth email to an unlinked row in their own tenant and writes only user_id. It is
-- already called by attendance check-in and on sign-in. So the self-service escape hatch still
-- works, and it is the only one — which is the point.
--
-- THE OTHER CALLERS, EACH CHECKED:
--   * INSERT by staff (HR, the guided onboarding wizard, BulkInviteWorkers, data import) —
--     is_tenant_staff is true, WITH CHECK passes. Unchanged.
--   * INSERT by a non-staff caller — now refused. It used to be allowed for anyone unlinked, which
--     meant an `employee`-role user could mint employee rows in their tenant. No app path did this.
--   * platform_admin — inside is_tenant_staff, and still bounded to their own tenant by the
--     permissive policy, exactly as before.
--   * auditors — never relied on this. Their own restrictive policies (auditor_no_insert/update/
--     delete, migration 20260630000400) are write-blocks only; their READ of employees goes through
--     list_tenant_employees_for_auditor(), a SECURITY DEFINER helper gated on an active
--     auditor_assignments row, which returns name/email/SCHADS level and no bank details. Unaffected.
--   * _provision_entity_worker() and accept_entity_worker_invitation() (the entity-worker handshake)
--     are SECURITY DEFINER and owned by postgres, so RLS does not apply to them at all. They insert
--     the employees row AND grant the `employee` role, so an entity worker is linked from the first
--     moment and sees their own row. Unaffected.
--   * service_role (edge functions, seeds, the test harness) — these policies are TO authenticated.
--     Unaffected.
--
-- KNOWN, ACCEPTED CONSEQUENCE. A non-staff tenant member with no employees row — a `viewer`, or a
-- `client`/`family` login — now reads zero rows from employees instead of all of them. The only
-- visible effect is that a worker-picker dropdown on a care-delivery screen renders empty for a
-- viewer. A linked worker already saw only their own row there, so this is not a new shape of
-- breakage; and "the read-only role can list everyone's bank account" was never the intended trade.
-- If a viewer genuinely needs name lookups, the answer is a name-only definer helper of the shape
-- list_tenant_employees_for_auditor already has — not a tenant-wide read of the payroll table.

drop policy if exists worker_self_scope on public.employees;
create policy worker_self_scope on public.employees as restrictive for all to authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR id = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR id = public.my_employee_id());

drop policy if exists worker_no_delete on public.employees;
create policy worker_no_delete on public.employees as restrictive for delete to authenticated
  USING (public.is_tenant_staff(auth.uid()));

comment on policy worker_self_scope on public.employees is
  'Restrictive: tenant staff see every row; everyone else sees only the row their login is linked '
  'to. An unlinked caller matches nothing (id = NULL is not true), which is deliberate — the old '
  '"OR my_employee_id() IS NULL" branch handed every unlinked account the whole payroll table.';
comment on policy worker_no_delete on public.employees is
  'Restrictive: only tenant staff may DELETE an employees row. Everyone else soft-deletes or asks.';


-- ===========================================================================================
-- 3. ABN durability — the ATO checksum, in the database
-- ===========================================================================================
--
-- WHAT WAS WRONG. src/lib/abn.ts has the real modulus-89 check and src/test/abn.test.ts pins it, but
-- it is client-side TypeScript. business_entities.abn is plain `text` with no constraint, and the
-- write paths that matter are not the ones that load that module: register-business-entity is a
-- public edge function that accepted `String(body.abn).trim()` verbatim, and update_my_onboarding is
-- an RPC anyone with the entity membership can call directly. An ABN is the only cheap offline proof
-- that a business exists before the umbrella starts paying it, so "the form checks it" is not a
-- control — it is a suggestion to whoever chooses to use the form.
--
-- THE ALGORITHM (ATO, "Format of the ABN"), identical to src/lib/abn.ts so the two can never
-- disagree about an input:
--   1. Subtract 1 from the FIRST of the 11 digits.
--   2. Multiply each digit by its positional weight (10,1,3,5,7,9,11,13,15,17,19).
--   3. Valid iff the sum is divisible by 89.
-- Worked example — 51 824 753 556 → 40+1+24+10+28+63+55+39+75+85+114 = 534 = 89 x 6.
--
-- Two deliberate details:
--   * It normalises first (strips anything that is not a digit) because people paste
--     "51 824 753 556" and "ABN 51824753556". src/lib/abn.ts does the same, and if the database were
--     STRICTER than the form, the form would cheerfully accept a value the insert then rejects.
--   * A leading zero is refused even when the arithmetic passes (00000000019 does). The ATO does not
--     issue one, and a checksum that accepts a number the registrar could not have issued is not
--     doing its job.

create or replace function public.is_valid_abn(_abn text)
returns boolean
language plpgsql
immutable
parallel safe
set search_path to 'pg_catalog'
as $$
declare
  d      text;
  w      int[] := array[10,1,3,5,7,9,11,13,15,17,19];
  total  int   := 0;
  i      int;
begin
  if _abn is null then return false; end if;
  d := regexp_replace(_abn, '[^0-9]', '', 'g');
  if length(d) <> 11 then return false; end if;
  if left(d, 1) = '0' then return false; end if;
  -- Step 1 applies to the first digit only; it can never go negative here because of the check above.
  total := (substr(d, 1, 1)::int - 1) * w[1];
  for i in 2..11 loop
    total := total + substr(d, i, 1)::int * w[i];
  end loop;
  return total % 89 = 0;
end;
$$;

comment on function public.is_valid_abn(text) is
  'ATO modulus-89 ABN checksum. Normalises (digits only) before checking, and refuses a leading zero '
  'the ATO never issues. IMMUTABLE so it can back a CHECK constraint. The exact twin of '
  'src/lib/abn.ts — change one and you must change the other.';

-- Pure arithmetic over a string: no table is read, nothing is disclosed. It must be executable by
-- every role that can write a row the constraint guards, because a permission error raised from
-- inside a CHECK is an outage, not a defence.
revoke all on function public.is_valid_abn(text) from public;
grant execute on function public.is_valid_abn(text) to anon, authenticated, service_role;

-- An empty string and NULL both mean "no ABN was given", but only one of them satisfies the
-- constraint below. Collapse the ambiguity now so a later edit to an otherwise untouched legacy row
-- cannot fail on a value nobody typed. This is the only data this migration writes.
update public.business_entities set abn = null where abn is not null and btrim(abn) = '';

-- ADDED **NOT VALID** ON PURPOSE. NOT VALID skips the one-time scan of existing rows, so:
--   * no existing business_entities row is touched, rejected or "fixed" by this migration, and no
--     PM/SC/provider already onboarded is retroactively invalidated by a number we cannot re-verify
--     from here (we have no ABR lookup, and a wrong-looking ABN may still be a real business whose
--     record simply needs correcting by a human);
--   * every INSERT and every UPDATE from now on IS checked — NOT VALID only ever means "past rows
--     were not scanned", never "future rows are not enforced". That is the whole point: the leak was
--     new bad data arriving, not old data sitting there.
-- To close the historical tail later, correct the offending rows and then run
--   alter table public.business_entities validate constraint business_entities_abn_ck;
-- which takes only a SHARE UPDATE EXCLUSIVE lock and will name any row still failing.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'business_entities_abn_ck'
                    and conrelid = 'public.business_entities'::regclass) then
    alter table public.business_entities
      add constraint business_entities_abn_ck
      check (abn is null or public.is_valid_abn(abn)) not valid;
  end if;
end $$;

comment on constraint business_entities_abn_ck on public.business_entities is
  'An ABN on file must pass the ATO modulus-89 checksum. Added NOT VALID so pre-existing rows are '
  'left for a human to correct; all new writes are enforced.';


-- ===========================================================================================
-- Assertions — this migration must fail loudly rather than half-apply
-- ===========================================================================================
do $$
declare v_fail text := '';
begin
  -- 1. Consent guard
  if position('get_user_tenant_id' in pg_get_functiondef('public.has_active_consent(uuid,text,text,text,uuid)'::regprocedure)) = 0
     or position('service_role' in pg_get_functiondef('public.has_active_consent(uuid,text,text,text,uuid)'::regprocedure)) = 0 then
    v_fail := v_fail || ' [has_active_consent has no tenant guard]';
  end if;
  if position('get_user_tenant_id' in pg_get_functiondef('public.has_participant_consent(uuid)'::regprocedure)) = 0
     or position('service_role' in pg_get_functiondef('public.has_participant_consent(uuid)'::regprocedure)) = 0 then
    v_fail := v_fail || ' [has_participant_consent has no tenant guard]';
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('has_active_consent','has_participant_consent')
         and p.prosecdef) <> 2 then
    v_fail := v_fail || ' [a consent predicate stopped being SECURITY DEFINER]';
  end if;
  if has_function_privilege('anon', 'public.has_active_consent(uuid,text,text,text,uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.has_participant_consent(uuid)', 'EXECUTE') then
    v_fail := v_fail || ' [anon can execute a consent predicate]';
  end if;
  if not has_function_privilege('authenticated', 'public.has_active_consent(uuid,text,text,text,uuid)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.has_active_consent(uuid,text,text,text,uuid)', 'EXECUTE') then
    v_fail := v_fail || ' [the consent grants were not preserved]';
  end if;

  -- 2. employees fall-through
  if exists (select 1 from pg_policies
              where schemaname = 'public' and tablename = 'employees'
                and policyname in ('worker_self_scope','worker_no_delete')
                and (coalesce(qual,'') like '%my_employee_id() IS NULL%'
                  or coalesce(with_check,'') like '%my_employee_id() IS NULL%')) then
    v_fail := v_fail || ' [the employees worker scope still falls through on my_employee_id() IS NULL]';
  end if;
  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'employees'
                    and policyname = 'worker_self_scope' and permissive = 'RESTRICTIVE') then
    v_fail := v_fail || ' [worker_self_scope on employees is missing or no longer RESTRICTIVE]';
  end if;

  -- 3. ABN. The ATO's own worked example, two listed companies, the shapes a form actually sees.
  if not (public.is_valid_abn('51824753556')                      -- ATO documented example
      and public.is_valid_abn('51 824 753 556')                   -- pasted with spaces
      and public.is_valid_abn('53004085616')                      -- Telstra
      and public.is_valid_abn('33051775556')) then                -- CBA
    v_fail := v_fail || ' [is_valid_abn rejects a real ABN]';
  end if;
  if public.is_valid_abn('12345678901')                           -- 11 digits, not an ABN
     or public.is_valid_abn('51824753557')                        -- one digit mistyped
     or public.is_valid_abn('51824753565')                        -- last two transposed
     or public.is_valid_abn('5182475355')                         -- 10 digits
     or public.is_valid_abn('00000000019')                        -- passes the modulus, never issued
     or public.is_valid_abn('')
     or public.is_valid_abn(null::text) then
    v_fail := v_fail || ' [is_valid_abn accepts something it must not]';
  end if;
  if not exists (select 1 from pg_constraint
                  where conname = 'business_entities_abn_ck'
                    and conrelid = 'public.business_entities'::regclass) then
    v_fail := v_fail || ' [the business_entities ABN constraint is missing]';
  end if;

  if v_fail <> '' then
    raise exception 'batchC_security migration failed its own assertions:%', v_fail;
  end if;
end $$;
