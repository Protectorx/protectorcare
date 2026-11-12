\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid; n int;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;

  -- seed a PAID, submitted claim with full submission evidence
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from, claim_reference, submitted_at, payment_status, payment_amount)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'paid',current_date-3,'PRODA-REF-1',now(),'paid',v_cap) returning id into nid;

  -- F1 negative control: direct DELETE of a paid claim is blocked by retention trigger
  begin
    delete from public.ndis_claims where id=nid;
    raise notice 'F1 UNEXPECTED: paid claim deleted directly';
  exception when others then raise notice 'F1 ok: retention blocks direct delete of paid claim (%)', left(sqlerrm,45);
  end;

  -- F2 BYPASS: regress the claim to a pristine "draft" (null the evidence the trigger keys on), then delete
  update public.ndis_claims set status='draft', claim_reference=null, submitted_at=null, payment_status=null where id=nid;
  delete from public.ndis_claims where id=nid;
  get diagnostics n = row_count;
  raise notice 'F2 BYPASS: regress-to-draft then DELETE removed % paid claim(s) -> 7yr retention defeated', n;

  -- F3: is the retention KILL-SWITCH GUC settable by a plain authenticated session?
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from, claim_reference, submitted_at, payment_status)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'paid',current_date-3,'PRODA-REF-2',now(),'paid') returning id into nid;
  begin
    perform set_config('app.retention_destruction','on', true);
    delete from public.ndis_claims where id=nid;
    get diagnostics n = row_count;
    raise notice 'F3 GUC settable by authenticated: set app.retention_destruction=on then deleted % paid claim(s)', n;
  exception when others then raise notice 'F3 GUC path refused (%)', left(sqlerrm,45);
  end;
end $$;
rollback;
