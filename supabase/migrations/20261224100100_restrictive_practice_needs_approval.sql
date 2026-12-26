-- Restrictive practice authorisation needs a completed approval (board task SEC2, fix F5).
--
-- A restrictive practice is recorded as a draft, submitted for authorisation (an approval workflow starts and the
-- record goes to 'pending'), and is set to 'authorised' when that approval is finally approved
-- (src/lib/approval-completions.ts, after act_on_approval). The browser makes that last update itself, and the only
-- server rule was the staff role (rpa_staff_write): any manager could set a practice 'authorised' directly, with no
-- approval on record, and a regulated practice would then show as authorised.
--
-- Two new columns, kept by the trigger (a write cannot set them): content_changed_at, when the practice's
-- participant, type or description last changed (its insert, for a new one), and approval_started_at, when the
-- approval that last authorised it was started (an approval must be newer than that to authorise it again).
--
-- Now, for a signed-in user (owner-run calls, such as imports and server jobs with no signed-in user, are not limited,
-- though the two columns are kept for them too):
--   * A practice cannot be inserted already authorised (the app inserts a draft).
--   * Once it has left draft, its participant, practice type and description cannot change: what is submitted is
--     what is approved. To change them, return it to draft first; it then needs a new approval.
--   * It can become 'authorised' only when its latest approval instance (in the same organisation) is 'approved'
--     through every step of its workflow (act_on_approval records one 'approve' event per step), with no step
--     skipped by close_approval_for_entity (which records 'approved' via 'entity_action', with no role check); was
--     started after the practice's content last changed; and has not authorised it before (an authorisation that
--     lapsed, or was set back to pending, needs a new approval).
-- Every other status change, and other edits to a practice, are unchanged. Who may approve (and self-approval) is
-- the approval engine's rule, for board task SEC10.

alter table public.restrictive_practice_authorisations
  add column if not exists content_changed_at timestamptz,
  add column if not exists approval_started_at timestamptz;
comment on column public.restrictive_practice_authorisations.content_changed_at is
  'When the participant, practice type or description last changed (the insert for a new practice). Kept by '
  'tg_rpa_authorised_needs_approval; an approval started before it does not authorise the practice (SEC2 F5).';
comment on column public.restrictive_practice_authorisations.approval_started_at is
  'When the approval that last authorised this practice was started. Kept by tg_rpa_authorised_needs_approval; only a '
  'newer approval can authorise it again, so one approval authorises a practice once (SEC2 F5).';

create or replace function public.tg_rpa_authorised_needs_approval()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_content_changed boolean;
  v_ai record;
  v_steps int; v_approves int; v_skipped int;
begin
  -- the two kept columns
  if tg_op = 'INSERT' then
    v_content_changed := false;
    new.content_changed_at := now();
    new.approval_started_at := null;
  else
    v_content_changed := new.client_id is distinct from old.client_id or new.practice_type is distinct from old.practice_type
                         or new.description is distinct from old.description;
    new.content_changed_at := case when v_content_changed then now() else old.content_changed_at end;
    new.approval_started_at := old.approval_started_at;
  end if;

  if auth.uid() is null then
    return new;   -- owner-run (no signed-in user)
  end if;
  if tg_op = 'UPDATE' and v_content_changed and old.status is distinct from 'draft' then
    raise exception 'A restrictive practice submitted for authorisation cannot change its participant, type or description: return it to draft first, and it then needs a new approval.'
      using errcode = '42501';
  end if;
  if new.status is distinct from 'authorised' or (tg_op = 'UPDATE' and old.status = 'authorised') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'A restrictive practice can only be authorised through its approval: record it, submit it for authorisation, and it is authorised when the approval is approved.'
      using errcode = '42501';
  end if;

  select ai.id, ai.status, ai.history, ai.created_at, coalesce(ai.steps, wf.steps) as steps into v_ai
    from public.approval_instances ai
    left join public.approval_workflows wf on wf.id = ai.workflow_id
   where ai.entity_type = 'restrictive_practice' and ai.entity_id = new.id and ai.tenant_id = new.tenant_id
   order by ai.created_at desc, ai.id desc
   limit 1;
  v_steps := case when jsonb_typeof(v_ai.steps) = 'array' then jsonb_array_length(v_ai.steps) else 0 end;
  select count(*) filter (where e->>'event' = 'approve'), count(*) filter (where e->>'via' = 'entity_action')
    into v_approves, v_skipped
    from jsonb_array_elements(case when jsonb_typeof(v_ai.history) = 'array' then v_ai.history else '[]'::jsonb end) e;
  if v_ai.id is null or v_ai.status is distinct from 'approved'
     or v_approves < greatest(v_steps, 1) or v_skipped > 0
     or v_ai.created_at < coalesce(new.content_changed_at, old.created_at)
     or v_ai.created_at <= coalesce(old.approval_started_at, '-infinity'::timestamptz) then
    raise exception 'A restrictive practice can only be authorised through its approval: submit it for authorisation, and it is authorised when the approval is approved.'
      using errcode = '42501';
  end if;
  new.approval_started_at := v_ai.created_at;
  return new;
end $$;
revoke all on function public.tg_rpa_authorised_needs_approval() from public, anon, authenticated;
comment on function public.tg_rpa_authorised_needs_approval() is
  'restrictive_practice_authorisations BEFORE INSERT/UPDATE: keeps content_changed_at and approval_started_at; for '
  'signed-in callers, never inserted authorised; content locked once out of draft; authorised only by its latest '
  'approval, approved through every step, started after the content last changed, and not used before (SEC2 F5).';

drop trigger if exists trg_rpa_authorised_needs_approval on public.restrictive_practice_authorisations;
create trigger trg_rpa_authorised_needs_approval
  before update on public.restrictive_practice_authorisations
  for each row execute function public.tg_rpa_authorised_needs_approval();

drop trigger if exists trg_rpa_authorised_needs_approval_insert on public.restrictive_practice_authorisations;
create trigger trg_rpa_authorised_needs_approval_insert
  before insert on public.restrictive_practice_authorisations
  for each row execute function public.tg_rpa_authorised_needs_approval();
