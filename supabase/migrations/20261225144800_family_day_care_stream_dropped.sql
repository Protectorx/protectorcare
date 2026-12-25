-- CHC1 (owner, 25 Dec 2026): the SCHADS award's family day care stream is childcare-sector work, and no ProtectorCare
-- staff fall under it (only the social and community services, home care and disability streams). It leaves the two
-- stream checks. New organisations' rates come from _schads_award_baseline() and other organisations' award rows,
-- neither of which carries it once its rows are gone; the annual refresh script no longer reads its pay-guide sheets.
--
-- The rows are counted first: if any rate or worker mapping still uses the stream, the migration stops and changes
-- nothing. (On production 2,200 rate rows used it on 25 Dec 2026: the owner removes them first, see tasks/CHC1.md.)

do $$
declare
  v_rates bigint;
  v_mappings bigint;
begin
  select count(*) into v_rates from public.schads_pay_rates where stream = 'family_day_care';
  select count(*) into v_mappings from public.schads_worker_mapping where stream = 'family_day_care';
  if v_rates > 0 or v_mappings > 0 then
    raise exception 'CHC1: % award rate row(s) and % worker mapping(s) still use the family day care stream; nothing was changed',
      v_rates, v_mappings;
  end if;
end $$;

alter table public.schads_pay_rates drop constraint if exists schads_stream_chk;
alter table public.schads_pay_rates add constraint schads_stream_chk
  check (stream = any (array['sacs'::text, 'crisis_accommodation'::text, 'home_care_disability'::text, 'home_care_aged'::text,
                             'legacy_placeholder'::text]));

alter table public.schads_worker_mapping drop constraint if exists swm_stream_chk;
alter table public.schads_worker_mapping add constraint swm_stream_chk
  check (stream = any (array['sacs'::text, 'crisis_accommodation'::text, 'home_care_disability'::text, 'home_care_aged'::text]));
