-- "Unknown/null management-type claims should not exist."
--
-- The claim logic already refuses to lodge an NDIA claim for a null/unknown management type — but
-- the DATA allowed the unknown state to exist (plan_management_type was nullable, no default, and
-- 9 of 10 participants were null). This closes the data-model gap so the unknown state can never
-- arise, which means the "no claim for unknown" branch can never actually be reached in practice.
--
-- Every participant now has a defined management type:
--   * backfill existing nulls to 'plan_managed' — the safe, statistically-dominant NDIS default:
--     it routes collection to the plan-manager review queue and NEVER auto-lodges a PRODA claim,
--     so no government claim is ever fired off an unconfirmed participant. Operators should still
--     confirm each participant's real type at intake (agency/plan/self).
--   * a column DEFAULT covers inserts that omit the field.
--   * a BEFORE trigger coerces an explicit NULL to the default, so no writer — even one passing
--     plan_management_type => null — can reintroduce the unknown state.
--   * NOT NULL enforces the invariant declaratively (safe: the trigger runs first and fills it).
--
-- Note: plan_management_type is an NDIS concept. Aged-care / childcare participants carry the
-- default but it is inert for them — their shifts are gated out of NDIS claiming by segment.

update public.clients
set plan_management_type = 'plan_managed'
where plan_management_type is null;

create or replace function public.tg_clients_default_plan_mgmt()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.plan_management_type is null then
    new.plan_management_type := 'plan_managed';
  end if;
  return new;
end; $$;

drop trigger if exists clients_default_plan_mgmt on public.clients;
create trigger clients_default_plan_mgmt
  before insert or update on public.clients
  for each row execute function public.tg_clients_default_plan_mgmt();

alter table public.clients alter column plan_management_type set default 'plan_managed';
alter table public.clients alter column plan_management_type set not null;

comment on column public.clients.plan_management_type is
  'NDIS management type (self_managed | plan_managed | ndia_managed). NOT NULL — never unknown; a BEFORE trigger + default coerce any null to plan_managed. Only ndia_managed triggers an NDIA/PRODA claim; plan_managed routes to plan-manager review; self_managed is participant-paid. Inert for aged-care/childcare participants.';
