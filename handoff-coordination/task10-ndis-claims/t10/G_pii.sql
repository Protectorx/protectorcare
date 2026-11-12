\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid; v_enc bytea; v_mask text;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;

  -- baseline: the intended path. Supplying cleartext ndis_number -> trigger encrypts + masks + nulls cleartext.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from, ndis_number)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3,'430000001') returning id into nid;
  select ndis_number_mask into v_mask from public.ndis_claims where id=nid;
  raise notice 'G0 intended path: cleartext encrypted, mask=%', v_mask;

  -- G1: write the ENCRYPTED columns DIRECTLY (leave ndis_number null) -> encrypt trigger is a no-op -> forged ciphertext/mask stored
  update public.ndis_claims
     set ndis_number_enc = convert_to('NOT REALLY ENCRYPTED - garbage','utf8'),
         ndis_number_mask = '***999999'
   where id=nid;
  select ndis_number_enc, ndis_number_mask into v_enc, v_mask from public.ndis_claims where id=nid;
  raise notice 'G1 forged at-rest PII: mask now=% ; enc bytes=% (arbitrary, not a valid ciphertext)', v_mask, length(v_enc);

  -- G2: destroy PII at rest entirely
  update public.ndis_claims set ndis_number_enc=null, ndis_number_mask=null where id=nid;
  select (ndis_number_enc is null and ndis_number_mask is null) into v_mask from public.ndis_claims where id=nid;
  raise notice 'G2 PII wiped (enc+mask both null)=%', v_mask;
end $$;

\echo ---- G3 (disprove PII READ): can an authenticated staff member decrypt a claims PII? ----
do $$
declare ok boolean;
begin
  begin
    perform pgp_sym_decrypt((select ndis_number_enc from public.ndis_claims where ndis_number_enc is not null limit 1), public._pii_key());
    raise notice 'G3 WARNING: authenticated could call _pii_key()/decrypt';
  exception when others then raise notice 'G3 ok (cannot decrypt as authenticated): %', left(sqlerrm,60);
  end;
end $$;
rollback;
