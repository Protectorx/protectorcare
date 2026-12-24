-- Q23: a worker reads only the clients they care for, and no one but staff changes a client's record.
--
-- Until now clients_select and clients_update checked only the organisation, so any signed-in member (a worker, a
-- partner login) read every client of the organisation and could change any client's record through the data API;
-- client_record_for_caller() checked only the organisation too.
--
-- Who reads a client now (public._can_read_client, used by clients_select and client_record_for_caller):
--   * the organisation's staff (is_tenant_staff: manager, company_admin, platform_admin);
--   * office readers (viewers) and auditors, who read the whole organisation;
--   * the client's assigned support coordinator (_is_client_coordinator);
--   * a worker with a care relationship (is_my_client: assigned, or rostered on a shift).
-- The client's own portal login keeps its own policy ("Client reads own record"). The phone app (worker_mobile_*
-- functions), the family, client and provider portals, plan-management and support-coordination entities, and jobs
-- run as the service role go through SECURITY DEFINER functions or the service role and are not affected. What reads
-- clients through the data API as the caller now sees only the clients the caller may read; for a worker, the
-- clients they care for: the web worker portal's shift and attendance joins, the timesheet tab, the offline client
-- cache, global_search, and for non-staff weekly_invoice_drafts(), ndis_claim_ageing and ndis_claim_pricing_preview
-- (a client's name or postcode comes back null). The print-document edge function and the backend's print_document
-- show a participant only when _can_read_client allows it. A member who is not staff, not an office reader and has
-- no care relationship (a partner login, an office worker holding only the employee role, a viewer who also has an
-- employee record) no longer sees the Clients list.
--
-- Who adds or changes a client: only staff (clients_insert and clients_update need is_tenant_staff). No screen outside
-- Client Management, the onboarding wizard and data migration (all staff) inserts or updates clients. Of the definer
-- functions that update clients, set_firewall_mode() checked only the organisation and is not called by any screen:
-- it now needs staff too; the others check their caller already.

create or replace function public._can_read_client(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.is_tenant_staff(auth.uid())
      or public._worker_scope_office_reader()
      or public.current_user_is_auditor()
      or public._is_client_coordinator(_client_id)
      or public.is_my_client(_client_id)
$$;
revoke all on function public._can_read_client(uuid) from public, anon;
grant execute on function public._can_read_client(uuid) to authenticated, service_role;
comment on function public._can_read_client(uuid) is
  'Q23: whether the signed-in caller may read this client (staff, office readers, auditors, the client''s coordinator, a worker who cares for them). The organisation check is the caller''s job.';

-- (the same terms as _can_read_client, written out so the parts that do not depend on the row run once per query)
drop policy if exists "clients_select" on public.clients;
create policy "clients_select" on public.clients for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and deleted_at is null
         and ((select public.is_tenant_staff(auth.uid()))
              or (select public._worker_scope_office_reader())
              or (select public.current_user_is_auditor())
              or public._is_client_coordinator(id)
              or public.is_my_client(id)));
comment on policy "clients_select" on public.clients is
  'Q23: staff, office readers, auditors, the client''s coordinator and a worker who cares for the client read it (the client''s own login has its own policy).';

drop policy if exists "clients_insert" on public.clients;
create policy "clients_insert" on public.clients for insert to authenticated
  with check (tenant_id = (select public.get_user_tenant_id(auth.uid())) and (select public.is_tenant_staff(auth.uid())));
comment on policy "clients_insert" on public.clients is
  'Q23: only the organisation''s staff add a client directly.';

drop policy if exists "clients_update" on public.clients;
create policy "clients_update" on public.clients for update to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid())) and (select public.is_tenant_staff(auth.uid())))
  with check (tenant_id = (select public.get_user_tenant_id(auth.uid())) and (select public.is_tenant_staff(auth.uid())));
comment on policy "clients_update" on public.clients is
  'Q23: only the organisation''s staff change a client''s record directly.';

CREATE OR REPLACE FUNCTION public.client_record_for_caller(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare c record; v_tenant uuid; out jsonb;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  select * into c from public.clients where id = _client_id and deleted_at is null;
  if c.id is null then return null; end if;
  if c.tenant_id is distinct from v_tenant then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Q23: the same people who may read the client's row (clients_select)
  if not public._can_read_client(c.id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  out := jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'preferred_name', c.preferred_name,
    'date_of_birth', c.date_of_birth,
    'gender', c.gender,
    'segment', c.segment,
    'status', c.status,
    'primary_language', c.primary_language,
    'requires_interpreter', c.requires_interpreter,
    'support_coordination_level', c.support_coordination_level
  );

  -- Each restricted field is added only if the caller's role permits it. Omitted rather than nulled:
  -- a null would be indistinguishable from "not recorded", and a reader deserves to know the
  -- difference between absent data and withheld data.
  if public.can_see_field('clients','cultural_considerations') then
    out := out || jsonb_build_object('cultural_considerations', c.cultural_considerations);
  end if;
  if public.can_see_field('clients','atsi_status') then
    out := out || jsonb_build_object('atsi_status', c.atsi_status);
  end if;
  if public.can_see_field('clients','country_of_birth') then
    out := out || jsonb_build_object('country_of_birth', c.country_of_birth);
  end if;
  if public.can_see_field('clients','means_test_class') then
    out := out || jsonb_build_object('means_test_class', c.means_test_class);
  end if;

  -- So a caller can render "3 fields hidden by your role" rather than silently showing less.
  out := out || jsonb_build_object('_withheld', (
    select coalesce(jsonb_agg(f order by f), '[]'::jsonb)
      from unnest(array['cultural_considerations','atsi_status','country_of_birth','means_test_class']) f
     where not public.can_see_field('clients', f)
  ));

  return out;
end $function$;


-- set_firewall_mode: the organisation's staff only (it was any member)
create or replace function public.set_firewall_mode(_client_id uuid, _mode public.firewall_mode)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  -- staff first, so a member who may not set it learns nothing about which ids are the organisation's clients
  if not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'only a manager or administrator sets a client''s conflict firewall' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'forbidden';
  end if;
  update public.clients set firewall_mode = _mode, firewall_mode_set_at = now(), firewall_mode_set_by = v_uid where id = _client_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'firewall_mode_changed', 'client', _client_id, jsonb_build_object('mode', _mode));
end; $$;
revoke all on function public.set_firewall_mode(uuid, public.firewall_mode) from public, anon;
grant execute on function public.set_firewall_mode(uuid, public.firewall_mode) to authenticated;

-- the migration checks its own claims
do $$
declare v_bad text;
begin
  -- the permissive policies on clients are exactly these five: a policy added here by hand or by another migration
  -- stops this one (any permissive policy, for any command, widens what it allows)
  select string_agg(policyname, ', ' order by policyname) into v_bad from pg_policies
   where schemaname = 'public' and tablename = 'clients' and permissive = 'PERMISSIVE'
     and policyname not in ('clients_select', 'clients_insert', 'clients_update', 'clients_delete', 'Client reads own record');
  if v_bad is not null then
    raise exception 'Q23: unexpected permissive policies on clients: %', v_bad;
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'clients' and permissive = 'PERMISSIVE'
        and (policyname, cmd) in (('clients_select', 'SELECT'), ('clients_insert', 'INSERT'), ('clients_update', 'UPDATE'),
                                  ('clients_delete', 'DELETE'), ('Client reads own record', 'SELECT'))) <> 5 then
    raise exception 'Q23: a permissive policy on clients is missing or covers another command';
  end if;
  -- each write policy needs staff in the check Postgres applies: WITH CHECK (or USING, when there is none) for the
  -- new row, and USING for the row an update or delete reaches
  select string_agg(policyname, ', ') into v_bad from pg_policies
   where schemaname = 'public' and tablename = 'clients' and policyname in ('clients_insert', 'clients_update', 'clients_delete')
     and ((cmd in ('INSERT', 'UPDATE') and coalesce(with_check, qual, '') not like '%is_tenant_staff(auth.uid())%')
          or (cmd in ('UPDATE', 'DELETE') and coalesce(qual, '') not like '%is_tenant_staff(auth.uid())%')
          or (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~* '\mor\M');
  if v_bad is not null then
    raise exception 'Q23: write policies on clients without the staff check (or with an alternative to it): %', v_bad;
  end if;
  if (select qual from pg_policies where schemaname = 'public' and tablename = 'clients' and policyname = 'clients_select')
       !~ 'is_my_client\(id\)' then
    raise exception 'Q23: clients_select does not carry the care-relationship rule';
  end if;
  if position('if not public._can_read_client(c.id) then'
              in (select prosrc from pg_proc where oid = 'public.client_record_for_caller(uuid)'::regprocedure)) = 0 then
    raise exception 'Q23: client_record_for_caller does not check _can_read_client';
  end if;
  if position('if not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then'
              in (select prosrc from pg_proc where oid = 'public.set_firewall_mode(uuid, public.firewall_mode)'::regprocedure)) = 0 then
    raise exception 'Q23: set_firewall_mode does not need staff';
  end if;
end $$;
