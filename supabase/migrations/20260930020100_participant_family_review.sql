-- Participant & family gaps — review fixes on top of 20260930020000.
--
-- 1. Notifications to the client side followed no consent. _mportal_notify_client_side sent request
--    decisions (with the coordinator's note) and invoice-query outcomes (invoice numbers — money) to
--    EVERY active family contact: care-updates-only contacts, contacts the participant had not yet
--    chosen for, and unapproved or expired ones. The consent screen promises "no money, approvals or
--    changes" to care-only contacts. Now: request and invoice news reaches the participant and
--    full-access contacts only; visit cancellations (visit times are shared with every valid
--    contact, as on the home screen) reach every approved, unexpired, unrevoked contact.
-- 2. Family incident alerts and safeguarding. An automatic "incident reported" alert must not go
--    out for the incident kinds where the family contact may be the person involved, or where the
--    news has to be given in person: death, abuse or neglect, unlawful sexual or physical contact,
--    sexual misconduct, unauthorised restrictive practice (the NDIS reportable categories, or the
--    same words in incident_type). For those the care team is told the family was NOT alerted
--    automatically, so a person decides who to tell and how.
-- 3. The legacy family access token ignored approval: family_portal_user_from_token checked revoked
--    and expiry but not approval_status, so a pending family access request that carried a token
--    could open the web family portal. It now requires approval, like every other path.
-- 4. Feedback, complaints and incident reports from the care app went to the PRTCAS public forms,
--    which file everything under the platform tenant — a participant's complaint about their
--    provider never reached that provider. mportal_speak_up files them with the participant's own
--    provider (feedback register /admin/submissions, and the intake queue for incident reports),
--    optionally anonymous, and tells the provider's managers — never the coordinator by name, since
--    a complaint may be about them.

-- ── 1. consent-scoped client-side notifications ─────────────────────────────────────────────────
create or replace function public._mportal_notify_client_side_scoped(
  _tenant uuid, _client_id uuid, _title text, _msg text, _type text, _scope text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record;
begin
  if _scope not in ('visits', 'full') then raise exception 'invalid_scope'; end if;
  for r in select c.user_id from public.clients c
            where c.id = _client_id and c.tenant_id = _tenant and c.user_id is not null and c.deleted_at is null
           union
           select f.user_id from public.family_portal_users f
            where f.client_id = _client_id and f.tenant_id = _tenant and f.user_id is not null
              and coalesce(f.is_active, true) and f.revoked_at is null
              and coalesce(f.approval_status, 'approved') = 'approved'
              and (f.expires_at is null or f.expires_at > now())
              and (_scope = 'visits' or (f.access_scope = 'full' and f.access_scope_set_at is not null)) loop
    perform public._notify_user(_tenant, r.user_id, _title, _msg, _type, null);
  end loop;
end; $$;
revoke all on function public._mportal_notify_client_side_scoped(uuid, uuid, text, text, text, text) from public, anon, authenticated;

-- The existing callers (mportal_coord_decide_request, mportal_coord_resolve_invoice, _mportal_cancel)
-- keep their 5-argument call. Only the visit-cancellation notice is visit-scoped; everything else
-- (request decisions, invoice outcomes) is full-access news. Anything new defaults to full access.
create or replace function public._mportal_notify_client_side(_tenant uuid, _client_id uuid, _title text, _msg text, _type text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._mportal_notify_client_side_scoped(_tenant, _client_id, _title, _msg, _type,
    case when _title = 'Visit cancelled' then 'visits' else 'full' end);
end; $$;
revoke all on function public._mportal_notify_client_side(uuid, uuid, text, text, text) from public, anon, authenticated;

-- ── 2. incident alert with safeguarding hold ────────────────────────────────────────────────────
create or replace function public._incident_family_alert_held(_reportable text, _type text)
returns boolean language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(_reportable, '') in ('death', 'abuse_or_neglect', 'unlawful_sexual_or_physical_contact',
                                        'sexual_misconduct', 'unauthorised_restrictive_practice')
      or lower(coalesce(_type, '')) ~ '(death|died|abuse|neglect|assault|sexual|restrictive|exploitation|unlawful)';
$$;
revoke all on function public._incident_family_alert_held(text, text) from public, anon, authenticated;

create or replace function public.tg_incident_notify_family() returns trigger
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record; v_first text; v_client text; v_day text; v_n int := 0;
begin
  if new.client_id is null or coalesce(new.is_demo_data, false) then return new; end if;
  select coalesce(nullif(btrim(c.preferred_name), ''), split_part(c.name, ' ', 1)), c.name into v_first, v_client
    from public.clients c where c.id = new.client_id;
  v_day := to_char((coalesce(new.occurred_at, new.created_at, now()) at time zone public.tenant_tz(new.tenant_id)), 'Dy DD Mon');

  if public._incident_family_alert_held(new.reportable_category::text, new.incident_type) then
    -- Safeguarding hold: no automatic family alert. Tell the care team a person must decide.
    select count(*) into v_n from public.family_portal_users f
     where f.client_id = new.client_id and f.tenant_id = new.tenant_id and f.user_id is not null
       and coalesce(f.is_active, true) and f.revoked_at is null
       and coalesce(f.approval_status, 'approved') = 'approved'
       and (f.expires_at is null or f.expires_at > now()) and f.access_scope_set_at is not null;
    if v_n > 0 then
      perform public._mportal_notify_team(new.tenant_id, new.client_id,
        'Family not alerted — ' || coalesce(v_client, 'participant'),
        'The incident reported on ' || v_day || ' is a kind where the family is not alerted automatically. '
          || 'Decide who in the family should be told, and tell them in person.',
        'warning', '/incidents');
    end if;
    return new;
  end if;

  for r in select distinct f.user_id from public.family_portal_users f
            where f.client_id = new.client_id and f.tenant_id = new.tenant_id and f.user_id is not null
              and coalesce(f.is_active, true) and f.revoked_at is null
              and coalesce(f.approval_status, 'approved') = 'approved'
              and (f.expires_at is null or f.expires_at > now())
              and f.access_scope_set_at is not null loop
    perform public._notify_user(new.tenant_id, r.user_id,
      'Incident reported — ' || coalesce(v_first, 'your family member'),
      'An incident involving ' || coalesce(v_first, 'your family member') || ' was reported on ' || v_day
        || '. The care team is following it up and will contact you if anything is needed.',
      'warning', null);
  end loop;
  return new;
exception when others then
  -- An incident report must never be lost because an alert could not be written; staff still see
  -- the incident in the register. Surface the failure in the database log.
  raise warning 'incident family alert failed for %: %', new.id, sqlerrm;
  return new;
end; $$;
revoke all on function public.tg_incident_notify_family() from public, anon, authenticated;

-- ── 3. legacy token requires approval ───────────────────────────────────────────────────────────
create or replace function public.family_portal_user_from_token(_token text)
returns table (user_id uuid, tenant_id uuid, client_id uuid, guardian_id uuid)
language sql stable security definer set search_path to 'public', 'extensions' as $$
  select fpu.id, fpu.tenant_id, fpu.client_id, fpu.guardian_id
  from public.family_portal_users fpu
  where fpu.is_active = true
    and fpu.revoked_at is null
    and coalesce(fpu.approval_status, 'approved') = 'approved'
    and (fpu.expires_at is null or fpu.expires_at > now())
    and (
      fpu.access_token_hash = encode(digest(_token, 'sha256'), 'hex')
      or (fpu.access_token_hash is null and fpu.access_token = _token)
    )
  limit 1;
$$;
revoke all on function public.family_portal_user_from_token(text) from public;
grant execute on function public.family_portal_user_from_token(text) to anon, authenticated, service_role;

-- ── 4. feedback, complaints and incident reports to the participant's own provider ───────────────
create or replace function public._mportal_notify_managers(_tenant uuid, _title text, _msg text, _type text, _link text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record;
begin
  for r in select distinct ur.user_id from public.user_roles ur join public.profiles p on p.id = ur.user_id
            where p.tenant_id = _tenant and ur.role in ('manager'::app_role, 'company_admin'::app_role) loop
    perform public._notify_user(_tenant, r.user_id, _title, _msg, _type, _link);
  end loop;
end; $$;
revoke all on function public._mportal_notify_managers(uuid, text, text, text, text) from public, anon, authenticated;

create or replace function public.mportal_speak_up(_kind text, _body text, _anonymous boolean default false,
                                                   _confidential boolean default false, _incident_date date default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_body text := nullif(btrim(coalesce(_body, '')), ''); v_email text; v_name text; v_id uuid;
        v_anon boolean := coalesce(_anonymous, false); v_today date; v_label text; v_recent int;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _kind not in ('compliment', 'feedback', 'complaint', 'incident') then raise exception 'invalid_kind'; end if;
  if v_body is null then raise exception 'details_required'; end if;
  if length(v_body) > 4000 then raise exception 'body_too_long'; end if;
  v_today := (now() at time zone public.tenant_tz(v.vtenant))::date;
  if _incident_date is not null and (_incident_date > v_today or _incident_date < v_today - 366) then raise exception 'invalid_incident_date'; end if;
  if not v_anon then
    select u.email into v_email from auth.users u where u.id = auth.uid();
    v_name := v.vname;
  end if;
  v_label := case _kind when 'compliment' then 'Compliment' when 'feedback' then 'Feedback'
                        when 'complaint' then 'Complaint' else 'Incident report' end;

  if _kind = 'incident' then
    -- Flood guard (named reports only; anonymous reports leave no trace of who sent them).
    select count(*) into v_recent from public.form_submissions fs
     where fs.created_by = auth.uid() and fs.form_type = 'incident' and fs.submitted_at > now() - interval '1 hour';
    if v_recent >= 10 then raise exception 'rate_limited'; end if;
    insert into public.form_submissions (tenant_id, form_type, participant_id, submitted_by_email, payload, status, created_by)
    values (v.vtenant, 'incident', v.vclient, v_email,
            jsonb_strip_nulls(jsonb_build_object(
              'description', v_body, 'incident_date', _incident_date,
              'involvement', case v.vrole when 'family' then 'family_or_carer' else 'participant' end,
              'reporter_name', v_name, 'email', v_email, 'source', 'care_app', 'anonymous', v_anon)),
            'received', case when v_anon then null else auth.uid() end)
    returning id into v_id;
    insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    values (v.vtenant, v_id, 'received', 'care_app', jsonb_build_object('form_type', 'incident'));
    perform public._mportal_notify_managers(v.vtenant, 'Incident reported in the care app',
      'An incident report ' || case when v_anon then 'was filed anonymously' else 'was filed by ' || case v.vrole when 'family' then 'a family contact' else 'a participant' end end
        || '. Triage it in Submissions.', 'warning', '/admin/submissions');
  else
    insert into public.feedback_submissions (tenant_id, submission_type, name, email, involvement, is_confidential, body)
    values (v.vtenant, _kind::public.feedback_submission_type, v_name, v_email,
            (case v.vrole when 'family' then 'family_or_carer' else 'participant' end)::public.feedback_involvement,
            coalesce(_confidential, false), v_body)
    returning id into v_id;
    perform public._mportal_notify_managers(v.vtenant, v_label || ' received in the care app',
      v_label || case when v_anon then ' (anonymous)' else '' end || ' — review it in Submissions.',
      case when _kind = 'complaint' then 'warning' else 'info' end, '/admin/submissions');
  end if;
  return jsonb_build_object('id', v_id, 'kind', _kind, 'anonymous', v_anon);
end; $$;
revoke all on function public.mportal_speak_up(text, text, boolean, boolean, date) from public, anon;
grant execute on function public.mportal_speak_up(text, text, boolean, boolean, date) to authenticated;

-- ── 5. a withdrawn contact stays withdrawn ──────────────────────────────────────────────────────
-- After the participant stops sharing (mportal_revoke_family_access), nothing may quietly restore
-- the contact: the staff "Active" switch only flipped is_active (the contact still had no access,
-- but the switch showed "Active"), recording a paper choice opened a fresh consent record for a
-- withdrawn contact, and clearing revoked_at would have restored the old sharing choice without the
-- participant. Sharing again means adding the person as a new contact, with a new choice.
create or replace function public.tg_family_revoked_is_final() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if old.revoked_at is not null and (
       new.revoked_at is null
       or (coalesce(new.is_active, true) and not coalesce(old.is_active, true))
       or new.access_scope is distinct from old.access_scope
       or new.access_scope_set_at is distinct from old.access_scope_set_at
       or new.access_scope_set_by is distinct from old.access_scope_set_by) then
    raise exception 'This contact''s access was withdrawn. To share again, add them as a new contact so the participant can choose again.'
      using errcode = 'P0001', hint = 'contact_revoked';
  end if;
  return new;
end; $$;
revoke all on function public.tg_family_revoked_is_final() from public, anon, authenticated;
drop trigger if exists family_revoked_is_final on public.family_portal_users;
create trigger family_revoked_is_final before update on public.family_portal_users
  for each row execute function public.tg_family_revoked_is_final();
