-- Q61: notifications that open a page the app has.
--
-- WHY: a worker's phone timesheet entry (worker_mobile_add_manual_timesheet hands off to
-- worker_mobile_add_manual_timesheet__pre_br1) notified the organisation's managers with link '/timesheet-approvals',
-- but the approvals page is routed at /admin/timesheet-approvals. A manager who clicked the bell item landed on the
-- not-found page. Two more functions that notify managers had the same fault: sc_release_shift ('/billing-ops'; the
-- page is /admin/billing-ops) and sc_request_instrument ('/clients'; participants live at /client-management, which
-- has Service Agreements and Consent tabs).
-- WHAT: the three links now name routed pages, and notifications already stored with the old links are corrected.
-- supabase/tests/notification_links_regression.sql checks every link literal in a function that writes notifications
-- against the list of pages the app routes (src/test/notification-links-routes.test.ts keeps that list in step with
-- src/App.tsx).
-- HOW: patched in place on the live definitions (LF-normalised, exactly once, skipped when already applied), so owner,
-- grants, SECURITY DEFINER and settings stay as they are. Nothing else in the functions changes.

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.worker_mobile_add_manual_timesheet__pre_br1(text, date, time without time zone, time without time zone, text)',
          E'''info'', ''/timesheet-approvals'')',
          E'''info'', ''/admin/timesheet-approvals'')'),
      (2, 'public.sc_release_shift(uuid)',
          E'''success'', ''/billing-ops'')',
          E'''success'', ''/admin/billing-ops'')'),
      (3, 'public.sc_request_instrument(uuid, text)',
          E'''info'', ''/clients'')',
          E'''info'', case _kind when ''agreement'' then ''/client-management?tab=agreements'' else ''/client-management?tab=consent'' end)')
    ) as t(ord, sig, old, new)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    -- already applied: the new text once and the old text nowhere
    continue when m = 1 and n = 0;
    if n <> 1 or m <> 0 then
      raise exception 'Q61: patch % of % expected the old link once and the new one nowhere, found % and %; nothing was changed',
        r.ord, r.sig, n, m;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- Notifications already sent with the old links. sc_request_instrument's kind is not stored on the notification, so its
-- title tells the two apart ('Service agreement signature awaited' is the agreement one).
update public.notifications set link = '/admin/timesheet-approvals' where link = '/timesheet-approvals';
update public.notifications set link = '/admin/billing-ops' where link = '/billing-ops';
update public.notifications
   set link = case when title = 'Service agreement signature awaited' then '/client-management?tab=agreements'
                   else '/client-management?tab=consent' end
 where link = '/clients';
