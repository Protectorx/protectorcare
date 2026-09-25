-- JOB BOARD FLOW — portal requests become listings, and everyone involved is notified.
--
-- A client or family member asks for a service (or more hours) in their portal. Provider staff turn
-- that request into a job-board listing; like any listing it waits for the participant's support
-- coordinator to approve it (with the client's consent) before any subcontractor sees it.
--
-- Notifications (in-app bell; partner members carry the entity's tenant):
--   listing raised (pending approval) → the participant's coordinator(s)
--   listing approved / rejected       → whoever raised it; the portal requester when it came from a request
--   offer made                        → the subcontractor's owners/admins
--   listing filled                    → whoever raised it; the portal requester

create or replace function public.convert_portal_request_to_listing(
  _request_id uuid,
  _service_summary text,
  _frequency text default null,
  _hours_per_visit numeric default null,
  _starts_on date default null,
  _details text default null
) returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.portal_requests%rowtype; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.portal_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if r.tenant_id is distinct from public.get_user_tenant_id(v_uid) or not public.is_tenant_staff(v_uid) then
    raise exception 'not_authorised';
  end if;
  if r.request_type not in ('service', 'additional_hours') then raise exception 'not_a_service_request'; end if;
  if r.client_id is null then raise exception 'request_has_no_client'; end if;
  if r.status not in ('pending', 'approved') then raise exception 'request_closed'; end if;
  if exists (select 1 from public.job_board_listings l where l.source_request_id = r.id and l.status not in ('rejected', 'withdrawn')) then
    raise exception 'already_listed';
  end if;

  v_id := public.raise_job_listing(
    r.client_id, _service_summary, _frequency, _hours_per_visit, _starts_on, null, null,
    coalesce(nullif(btrim(_details), ''), nullif(btrim(r.message), '')),
    case r.requester_role when 'family' then 'family_request' else 'client_request' end,
    r.id);

  update public.portal_requests set status = 'actioned', reviewed_by = v_uid, reviewed_at = now(),
         review_notes = 'Sent to the job board — waiting for the support coordinator’s approval'
   where id = r.id;
  return v_id;
end; $$;
revoke all on function public.convert_portal_request_to_listing(uuid, text, text, numeric, date, text) from public, anon;
grant execute on function public.convert_portal_request_to_listing(uuid, text, text, numeric, date, text) to authenticated;

-- One notification per user, tenant taken from the listing.
create or replace function public._notify_user(_tenant uuid, _user uuid, _title text, _msg text, _type text, _link text)
returns void language sql security definer set search_path to 'public', 'pg_catalog' as $$
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select _tenant, _user, _title, _msg, coalesce(_type, 'info'), _link where _tenant is not null and _user is not null;
$$;
revoke all on function public._notify_user(uuid, uuid, text, text, text, text) from public, anon, authenticated;

create or replace function public.tg_job_listing_notify() returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare e record; ca record; v_requester uuid; v_title text; v_msg text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending_approval' then return new; end if;
    -- SC firms engaged with the participant
    for e in select distinct pe.entity_id from public.participant_engagements pe
              where pe.participant_id = new.participant_id and pe.service_kind = 'sc' and pe.status = 'active' loop
      perform public._notify_entity_members(e.entity_id, 'Job board approval needed',
        new.service_summary || ' — waiting for your approval before it is offered.', 'info', '/entity?s=job-board', false);
    end loop;
    -- in-house coordinators
    for ca in select distinct user_id from public.coordinator_assignments
               where client_id = new.participant_id and is_active and tenant_id = new.tenant_id loop
      perform public._notify_user(new.tenant_id, ca.user_id, 'Job board approval needed',
        new.service_summary || ' — waiting for your approval before it is offered.', 'info', '/job-board-approvals');
    end loop;
    return new;
  end if;

  if new.status is not distinct from old.status or new.status not in ('open', 'rejected', 'filled') then return new; end if;
  v_title := case new.status when 'open' then 'Listed on the job board' when 'rejected' then 'Job board request not approved' else 'Service placed' end;
  v_msg := new.service_summary || case new.status
             when 'open' then ' was approved and offered to subcontractors.'
             when 'rejected' then coalesce(' — ' || new.decision_notes, ' was not approved.')
             else ' has a provider — they will be in touch.' end;
  if new.raised_by is distinct from new.decided_by or new.status = 'filled' then
    perform public._notify_user(new.tenant_id, new.raised_by, v_title, v_msg,
      case new.status when 'rejected' then 'warning' else 'success' end, '/job-board-approvals');
  end if;
  if new.source_request_id is not null then
    select requested_by into v_requester from public.portal_requests where id = new.source_request_id;
    if v_requester is not null and v_requester is distinct from new.raised_by then
      perform public._notify_user(new.tenant_id, v_requester,
        case new.status when 'open' then 'Your request was approved' when 'rejected' then 'Your request was not approved' else 'A provider was found' end,
        case new.status when 'open' then new.service_summary || ' — we are finding a provider.'
                        when 'rejected' then new.service_summary || coalesce(' — ' || new.decision_notes, '')
                        else new.service_summary || ' — a provider has taken it on.' end,
        case new.status when 'rejected' then 'warning' else 'success' end, null);
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists job_listing_notify on public.job_board_listings;
create trigger job_listing_notify after insert or update of status on public.job_board_listings
  for each row execute function public.tg_job_listing_notify();

create or replace function public.tg_job_offer_notify() returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare l record;
begin
  if new.status <> 'offered' then return new; end if;
  select service_summary, suburb, respond_by into l from public.job_board_listings where id = new.listing_id;
  perform public._notify_entity_members(new.entity_id, 'New job offer',
    l.service_summary || coalesce(' · ' || l.suburb, '') || coalesce(' — respond by ' || to_char(l.respond_by, 'DD Mon'), ''),
    'info', '/provider-portal/jobs', true);
  return new;
end; $$;
drop trigger if exists job_offer_notify on public.job_board_offers;
create trigger job_offer_notify after insert on public.job_board_offers for each row execute function public.tg_job_offer_notify();

revoke all on function public.tg_job_listing_notify() from public, anon, authenticated;
revoke all on function public.tg_job_offer_notify() from public, anon, authenticated;
