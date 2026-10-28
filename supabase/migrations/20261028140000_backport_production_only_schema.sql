-- Backport the schema that production has and no migration creates (2026-10-28 drift check).
--
-- Production was compared with a database built from main's migrations: every function, table, column,
-- constraint, index, trigger, policy, grant, type, view, cron job, publication and bucket. Three applied
-- migrations were never committed, so production is stricter than a replay in these places:
--
--   prod 20260718134409 shift_authorization_f2
--     client_shifts.authorization_status is NOT NULL with CHECK client_shifts_authorization_status_chk,
--     and client_shifts.subcontractor_liability is NOT NULL. 20260807100000's replay guard re-created both
--     columns by hand without them.
--   prod 20260718135100 provider_remittances_f7
--     provider_remittances has FORCE ROW LEVEL SECURITY. 20260719175000 re-created the table without it.
--   prod 20260718133858 employee_provider_umbrella_link
--     employees_provider_id_idx and the comment on employees.provider_id. 20260718235000 added only the column.
--
-- Plus one comment production has that no migration sets: tg_remove_infected_public_object().
--
-- Production is right in each case; nothing in the repo writes NULL or another value to these columns
-- (checked: every SQL writer, src/, supabase/functions, supabase/tests). Every step is guarded, so on
-- production this changes nothing: the column, constraint, FORCE and index checks skip, and the comments
-- are rewritten with the text they already have. CREATE INDEX IF NOT EXISTS still takes a brief SHARE lock
-- on employees (28 rows in production).
--
-- A database that already holds NULLs gets them backfilled with the column default; one with an
-- authorization_status outside pending/authorized/rejected stops with an error instead of being rewritten.

do $$
begin
  if exists (select 1 from pg_attribute
              where attrelid = 'public.client_shifts'::regclass and attname = 'authorization_status'
                and not attisdropped and not attnotnull) then
    update public.client_shifts set authorization_status = 'pending' where authorization_status is null;
    alter table public.client_shifts alter column authorization_status set not null;
  end if;

  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.client_shifts'::regclass
                    and conname = 'client_shifts_authorization_status_chk') then
    if exists (select 1 from public.client_shifts
                where authorization_status not in ('pending', 'authorized', 'rejected')) then
      raise exception 'client_shifts has authorization_status values outside pending/authorized/rejected; '
                      'correct them before adding client_shifts_authorization_status_chk';
    end if;
    alter table public.client_shifts
      add constraint client_shifts_authorization_status_chk
      check (authorization_status in ('pending', 'authorized', 'rejected'));
  end if;

  if exists (select 1 from pg_attribute
              where attrelid = 'public.client_shifts'::regclass and attname = 'subcontractor_liability'
                and not attisdropped and not attnotnull) then
    update public.client_shifts set subcontractor_liability = false where subcontractor_liability is null;
    alter table public.client_shifts alter column subcontractor_liability set not null;
  end if;

  if not (select relforcerowsecurity from pg_class where oid = 'public.provider_remittances'::regclass) then
    alter table public.provider_remittances force row level security;
  end if;
end $$;

create index if not exists employees_provider_id_idx
  on public.employees (provider_id)
  where provider_id is not null;

comment on column public.employees.provider_id is
  'Subcontractor/umbrella provider this worker belongs to (logically references ndis.providers.id). NULL = in-house PRTCAS staff. Used to keep sick-leave reallocation within the same umbrella.';

comment on function public.tg_remove_infected_public_object() is
  'Deletes an infected object from a PUBLIC bucket. Those objects are served by CDN without RLS, so the read gate cannot bind and quarantining the row would protect nothing — removal is the only enforcement available.';
