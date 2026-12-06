-- The childcare (early learning) segment is removed from the product.
--
-- Its screens, its edge functions and its scheduled work are gone from the application. This migration does the
-- part that lives in the database, and only the part that can be undone:
--   * the daily childcare compliance job is unscheduled;
--   * the segment is switched off for every organisation that had it on.
--
-- The childcare tables, their data, their policies and their functions are NOT dropped here. Dropping them
-- cannot be undone once applied, the cross-organisation isolation suites still cover them, and other objects
-- refer to them; that is a separate decision and a separate migration. With the segment switched off the
-- schema's own guard (enforce_childcare_capability) refuses changes to childcare records.

do $$
begin
  if exists (select 1 from cron.job where jobname = 'childcare-compliance-daily-checks') then
    perform cron.unschedule('childcare-compliance-daily-checks');
  end if;
end $$;

update public.tenant_capabilities
   set enabled = false, disabled_at = now()
 where capability = 'care.childcare' and enabled;
