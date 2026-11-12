do $smoke$
declare
  r text := '';
  v_ta uuid; v_tb uuid; v_ma uuid := gen_random_uuid(); v_mb uuid := gen_random_uuid(); c_a uuid; c_b uuid;
  v_n int; v_tag text := substr(md5(random()::text), 1, 8);
begin
  insert into public.tenants (name, slug, plan) values ('SMOKE A', 'smoke-a-' || v_tag, 'starter') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('SMOKE B', 'smoke-b-' || v_tag, 'starter') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'smoke-' || substr(md5(random()::text), 1, 10) || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_ma, v_mb]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_ma, v_ta, 'Smoke Manager A'), (v_mb, v_tb, 'Smoke Manager B')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_ma, 'manager'), (v_mb, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment) values (v_ta, 'Smoke Client A', 'ndis') returning id into c_a;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'Smoke Client B', 'ndis') returning id into c_b;

  -- pure path rules
  r := r || 'path_own=' || public.storage_path_ok('files', v_ta || '/x.pdf', jsonb_build_object('tenant_id', v_ta))::text
         || ' path_other=' || public.storage_path_ok('files', v_tb || '/x.pdf', jsonb_build_object('tenant_id', v_ta))::text
         || ' path_v4=' || public.storage_path_ok('files', v_tb || '/' || v_ta || '/x.pdf', jsonb_build_object('tenant_id', v_ta))::text
         || ' path_dotdot=' || public.storage_path_ok('files', v_ta || '/%2e%2e/' || v_tb || '/x.pdf', jsonb_build_object('tenant_id', v_ta))::text
         || ' path_cut=' || public.storage_path_ok('files', v_ta || '/..?/x.pdf', jsonb_build_object('tenant_id', v_ta))::text;

  -- as manager A
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ma, 'role', 'authenticated')::text, true);
  begin
    insert into public.client_contacts (tenant_id, client_id, name) values (v_ta, c_b, 'x');
    get diagnostics v_n = row_count; r := r || ' | ref_other=ALLOWED(bad,' || v_n || ')';
  exception when others then r := r || ' | ref_other=' || sqlstate;
  end;
  begin
    insert into public.client_contacts (tenant_id, client_id, name) values (v_ta, c_a, 'x');
    get diagnostics v_n = row_count; r := r || ' ref_own=ok(' || v_n || ')';
  exception when others then r := r || ' ref_own=ERR(' || sqlstate || ' ' || sqlerrm || ')';
  end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_ta, v_mb, 'exported', 'report');
    get diagnostics v_n = row_count; r := r || ' | audit_forged_actor=ALLOWED(bad,' || v_n || ')';
  exception when others then r := r || ' | audit_forged_actor=' || sqlstate;
  end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_ta, v_ma, 'subcontractor_claim_authorized', 'shift');
    get diagnostics v_n = row_count; r := r || ' audit_server_action=ALLOWED(bad,' || v_n || ')';
  exception when others then r := r || ' audit_server_action=' || sqlstate;
  end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (v_ta, v_ma, 'exported', 'report');
    get diagnostics v_n = row_count; r := r || ' audit_own=ok(' || v_n || ')';
  exception when others then r := r || ' audit_own=ERR(' || sqlstate || ' ' || sqlerrm || ')';
  end;
  begin
    update public.profiles set basiq_user_id = 'someone-else' where id = v_ma;
    get diagnostics v_n = row_count; r := r || ' | basiq_id=ALLOWED(bad,' || v_n || ')';
  exception when others then r := r || ' | basiq_id=' || sqlstate;
  end;
  begin
    update public.profiles set full_name = 'Smoke A renamed' where id = v_ma;
    get diagnostics v_n = row_count; r := r || ' profile_name=ok(' || v_n || ')';
  exception when others then r := r || ' profile_name=ERR(' || sqlstate || ')';
  end;
  -- anon
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  begin
    insert into public.family_verification_attempts (ip_address) values ('203.0.113.9');
    r := r || ' | anon_fva=ALLOWED(bad)';
  exception when others then r := r || ' | anon_fva=' || sqlstate;
  end;
  perform set_config('role', 'postgres', true);
  r := r || ' | gate_rows=' || (select count(*) from public.client_write_tie_gaps())::text
         || ' gate_non_task10=' || (select count(*) from public.client_write_tie_gaps() g where g::text not like '%ndis_claims%')::text;
  raise exception 'SMOKE12 (rolled back): %', r;
end
$smoke$;
