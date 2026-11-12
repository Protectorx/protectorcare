\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; sh1 uuid; itm text; v_cap numeric; a uuid; b uuid; n int;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1'; select v into sh1 from _ids where k='sh1';
  select item, cap into itm, v_cap from _item;

  -- E1: TWO claims for the SAME shift (no unique constraint on shift_id) -> double claim
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from, shift_id)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'submitted',current_date-3,sh1) returning id into a;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from, shift_id)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'submitted',current_date-3,sh1) returning id into b;
  select count(*) into n from public.ndis_claims where shift_id=sh1;
  raise notice 'E1 % claims now exist for ONE shift (double-claim; no uniqueness)', n;

  -- E2: tenant turns require_attendance ON. sh1 has NO attendance recorded.
  insert into public.claim_gate_config (tenant_id, require_attendance) values (t1,true)
    on conflict (tenant_id) do update set require_attendance=true;
  -- negative control: INSERT tied to the unattended shift is refused
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from, shift_id)
    values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3,sh1);
    raise notice 'E2 UNEXPECTED: insert for unattended shift allowed despite require_attendance';
  exception when others then raise notice 'E2 ok: require_attendance blocks INSERT for unattended shift (%)', left(sqlerrm,40);
  end;
  -- bypass: insert with NO shift (passes), then UPDATE shift_id to the unattended shift (not in gate UPDATE-OF list)
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into a;
  update public.ndis_claims set shift_id=sh1 where id=a;
  raise notice 'E2 BYPASS: inserted shiftless, then UPDATE shift_id -> unattended shift accepted (attendance never re-checked)';
end $$;
rollback;
