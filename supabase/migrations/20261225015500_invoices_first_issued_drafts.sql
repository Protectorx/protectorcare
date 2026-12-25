-- SEC8B: invoices that were still drafts when 20261224220400 ran have not been issued.
--
-- WHY. 20261224220400_invoices_payments_server.sql added invoices.first_issued_at and filled every row
-- that already existed with '-infinity' ("issued at some time before tracking"), drafts included. The
-- browser rule lets a rejected invoice go back to draft only when it was never issued
-- (first_issued_at is null), so a draft that existed at deploy and was then rejected by the approval
-- flow could never be corrected. A draft has not been issued: its stamp is empty.
--
-- WHAT. Existing drafts stamped '-infinity' get null. A weekly invoice put back to draft by
-- reopen_weekly_invoice (reopened_at set) was issued before, so it keeps '-infinity', as do other statuses:
-- whether an existing rejected or cancelled invoice was ever issued is not known, so it stays counted as
-- issued.
--
-- HOW. One UPDATE with the table's user triggers switched off inside this transaction: the column is
-- bookkeeping, so no audit row, workflow event, shift reconcile or weekly guard should run once per draft.
-- ALTER TABLE ... DISABLE TRIGGER USER needs the table's owner (postgres; check before applying) and holds
-- a lock that blocks writes to invoices (not reads) until commit, so no other write runs while they are off;
-- lock_timeout makes it give up instead of queueing every invoice write behind a long transaction. The
-- foreign-key triggers are internal and stay on (invoices has no user-made constraint triggers). If any
-- step fails, everything rolls back and the triggers are on.
--
-- WHEN. In the same session as 20261224220400, right after it. Run later, a draft that existed at deploy
-- and was rejected in between stays counted as issued (it can be cancelled and made again).

begin;

set local lock_timeout = '10s';

-- ENABLE TRIGGER USER below turns every user trigger back on: refuse if one was off (or set to fire only
-- for replicas) on purpose, rather than switch it on.
do $$
begin
  if exists (select 1 from pg_trigger where tgrelid = 'public.invoices'::regclass and not tgisinternal and tgenabled <> 'O') then
    raise exception 'public.invoices has a trigger that is not simply enabled (%); this migration would switch it on. Check it first.',
      (select string_agg(tgname || '=' || tgenabled, ', ') from pg_trigger where tgrelid = 'public.invoices'::regclass and not tgisinternal and tgenabled <> 'O');
  end if;
end $$;

alter table public.invoices disable trigger user;

update public.invoices
   set first_issued_at = null
 where status = 'draft'
   and reopened_at is null
   and first_issued_at = '-infinity'::timestamptz;

alter table public.invoices enable trigger user;

comment on column public.invoices.first_issued_at is
  'When the invoice first left draft for an issued status (sent, approved, overdue, paid, disputed, hold); '
  '-infinity for invoices that existed before 20261224220400 and were not drafts then. Kept by the server.';

commit;
