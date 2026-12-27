-- Q49: referral_save refuses to edit a decided referral (accepted, declined or withdrawn)
--
-- The Referrals tab hides Edit for decided rows, but referral_save with an _id never checked the referral's status:
-- a decided referral's person, referrer, notes and services could be rewritten through the API, changing the
-- register's record of what was decided. referral_decide and referral_record_contact already refuse on a decided
-- referral ('the referral is already decided: reopen it first', 55000); referral_save now does the same, so the
-- details change only after referral_reopen. Body otherwise byte-faithful to 20261225094100 (R03).

set lock_timeout = '10s';

create or replace function public.referral_save(_id uuid, _fields jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid; r public.client_referrals; f jsonb := coalesce(_fields, '{}'::jsonb); k text;
  v_keys text[] := array['source', 'received_at', 'referrer_name', 'referrer_org', 'referrer_phone', 'referrer_email',
                         'person_name', 'person_phone', 'person_email', 'contact_preferences', 'funding', 'services',
                         'suburb', 'postcode', 'notes'];
begin
  v_tenant := public._referral_gate();
  if jsonb_typeof(f) <> 'object' then
    raise exception 'the referral''s details are a JSON object' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(f) loop
    if not (k = any (v_keys)) then
      raise exception '% is not a referral field', k using errcode = '22023';
    end if;
  end loop;
  if _id is null then
    r.id := gen_random_uuid(); r.tenant_id := v_tenant; r.status := 'new'; r.funding := 'unknown'; r.services := '{}';
    r.created_by := auth.uid(); r.created_at := now(); r.updated_at := now();
    r.source := nullif(f->>'source', '');
    if r.source is null or r.source = 'web_form' then
      raise exception 'say who referred the person (a web-form referral arrives by itself)' using errcode = '22023';
    end if;
    begin
      r.received_at := coalesce(nullif(f->>'received_at', '')::timestamptz, now());
    exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
      raise exception 'when the referral arrived is not a valid time' using errcode = '22023';
    end;
    if r.received_at > now() + interval '5 minutes' or r.received_at < now() - interval '90 days' then
      raise exception 'a referral arrived in the last 90 days, and not in the future' using errcode = '22023';
    end if;
    r.received_on := public._referral_local_day(v_tenant, r.received_at);
    r.due_on := public._referral_due_on(v_tenant, r.received_on);
  else
    r := public._referral_load(v_tenant, _id);
    -- Q49: a decided referral is the record of what was decided; its details change only after referral_reopen
    if r.status not in ('new', 'contacted') then
      raise exception 'the referral is already decided: reopen it first' using errcode = '55000';
    end if;
    if f ? 'source' or f ? 'received_at' then
      raise exception 'who referred the person and when it arrived are set when the referral is logged' using errcode = '22023';
    end if;
  end if;
  begin
    if f ? 'referrer_name' then r.referrer_name := nullif(btrim(f->>'referrer_name'), ''); end if;
    if f ? 'referrer_org' then r.referrer_org := nullif(btrim(f->>'referrer_org'), ''); end if;
    if f ? 'referrer_phone' then r.referrer_phone := nullif(btrim(f->>'referrer_phone'), ''); end if;
    if f ? 'referrer_email' then r.referrer_email := nullif(lower(btrim(f->>'referrer_email')), ''); end if;
    if f ? 'person_name' then r.person_name := nullif(btrim(f->>'person_name'), ''); end if;
    if f ? 'person_phone' then r.person_phone := nullif(btrim(f->>'person_phone'), ''); end if;
    if f ? 'person_email' then r.person_email := nullif(lower(btrim(f->>'person_email')), ''); end if;
    if f ? 'contact_preferences' then r.contact_preferences := nullif(btrim(f->>'contact_preferences'), ''); end if;
    if f ? 'funding' then r.funding := coalesce(nullif(f->>'funding', ''), 'unknown'); end if;
    if f ? 'services' then
      if jsonb_typeof(f->'services') <> 'array' then
        raise exception 'services is a list' using errcode = '22023';
      end if;
      r.services := array(select distinct x from jsonb_array_elements_text(f->'services') x order by x);
    end if;
    if f ? 'suburb' then r.suburb := nullif(btrim(f->>'suburb'), ''); end if;
    if f ? 'postcode' then r.postcode := nullif(btrim(f->>'postcode'), ''); end if;
    if f ? 'notes' then r.notes := nullif(btrim(f->>'notes'), ''); end if;
  exception when invalid_text_representation then
    raise exception 'a referral field is not valid' using errcode = '22023';
  end;
  if r.person_name is null then
    raise exception 'the person''s name is needed' using errcode = '22023';
  end if;
  if r.referrer_email is not null and r.referrer_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     or r.person_email is not null and r.person_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'an email address is not valid' using errcode = '22023';
  end if;
  r.updated_by := auth.uid();
  begin
    if _id is null then
      insert into public.client_referrals select r.*;
      insert into public.client_referral_events (tenant_id, referral_id, kind, created_by) values (v_tenant, r.id, 'received', auth.uid());
    else
      update public.client_referrals
         set referrer_name = r.referrer_name, referrer_org = r.referrer_org, referrer_phone = r.referrer_phone,
             referrer_email = r.referrer_email, person_name = r.person_name, person_phone = r.person_phone,
             person_email = r.person_email, contact_preferences = r.contact_preferences, funding = r.funding,
             services = r.services, suburb = r.suburb, postcode = r.postcode, notes = r.notes, updated_by = r.updated_by
       where id = r.id;
      insert into public.client_referral_events (tenant_id, referral_id, kind, created_by) values (v_tenant, r.id, 'updated', auth.uid());
    end if;
  exception when check_violation then
    raise exception 'a referral field is out of range (source, services, funding, postcode or length)' using errcode = '22023';
  end;
  return r.id;
end $$;
revoke all on function public.referral_save(uuid, jsonb) from public, anon;
grant execute on function public.referral_save(uuid, jsonb) to authenticated;
comment on function public.referral_save(uuid, jsonb) is 'Staff: log a referral that arrived by phone, email or letter, or change a referral''s details.';

-- structural self-check: the decided guard is in place (LF-normalised first)
do $$
declare d text := replace(pg_get_functiondef('public.referral_save(uuid,jsonb)'::regprocedure), E'\r\n', E'\n');
begin
  if d not like '%Q49: a decided referral is the record of what was decided%'
     or d not like '%the referral is already decided: reopen it first%' then
    raise exception 'Q49: referral_save does not refuse to edit a decided referral';
  end if;
end $$;
