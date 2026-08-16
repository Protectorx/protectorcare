-- Bridge public privacy-complaint submissions into the register.
--
-- Same pattern as the Phase 1 incident bridge, and for the same reason: a submission sitting in
-- form_submissions is a message in a queue, not a complaint on a clock. Without this the new public
-- form would be exactly as inert as the redirect it replaces.
create or replace function public.tg_bridge_privacy_complaint()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_acting boolean; v_when date; v_anon boolean;
begin
  if new.form_type::text <> 'privacy_complaint' then return new; end if;

  if exists (select 1 from public.privacy_complaints
              where tenant_id = new.tenant_id
                and oaic_reference is null
                and what_happened = coalesce(nullif(btrim(new.payload->>'what_happened'),''), '(not stated)')
                and received_at = new.created_at) then
    return new;
  end if;

  v_acting := lower(coalesce(new.payload->>'acting_for_individual','no')) in ('yes','true','1');
  begin
    v_when := nullif(btrim(new.payload->>'occurred_on'),'')::date;
  exception when others then v_when := null; end;

  -- No contact details means anonymous. The table refuses a named complaint with no way to reply, so
  -- this must be derived rather than trusted from the form.
  v_anon := coalesce(nullif(btrim(new.payload->>'email'),''), '') = ''
        and coalesce(nullif(btrim(new.payload->>'phone'),''), '') = '';

  insert into public.privacy_complaints (
    tenant_id, what_happened, complainant_name, complainant_email, complainant_phone,
    is_anonymous, acting_for_individual, information_involved, occurred_on, desired_outcome,
    received_at)
  values (
    new.tenant_id,
    coalesce(nullif(btrim(new.payload->>'what_happened'),''), '(not stated)'),
    nullif(btrim(new.payload->>'name'),''),
    nullif(btrim(new.payload->>'email'),''),
    nullif(btrim(new.payload->>'phone'),''),
    v_anon, v_acting,
    nullif(btrim(new.payload->>'information_involved'),''),
    v_when,
    nullif(btrim(new.payload->>'desired_outcome'),''),
    new.created_at);

  return new;
end $$;

drop trigger if exists trg_bridge_privacy_complaint on public.form_submissions;
create trigger trg_bridge_privacy_complaint
  after insert on public.form_submissions
  for each row execute function public.tg_bridge_privacy_complaint();

comment on function public.tg_bridge_privacy_complaint() is
  'Turns a public privacy_complaint submission into a row on the statutory register. Without it the form would be as inert as the /complaints redirect it replaces — a message in a queue rather than a complaint on a clock.';
