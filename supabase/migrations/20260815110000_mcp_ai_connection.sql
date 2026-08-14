-- MCP / bring-your-own-AI: let a tenant point AI-assisted onboarding at their own Claude, ChatGPT or
-- MCP endpoint, so inference runs on their account and their key.
--
-- WHY THIS MATTERS COMMERCIALLY. The A$20/mo AI add-on was blocked on a fair-use allowance number
-- nobody had measured. A tenant that brings its own connection has no allowance to police — the cost
-- sits with them — which removes both the add-on and the measurement problem for those customers.
-- Tenants without a connection keep the fair-use allowance and then fall back to the full manual flow.
--
-- SECRET HANDLING. The customer's API key is a third-party credential; leaking it would be worse than
-- leaking our own. So:
--   * it is stored encrypted with pgp_sym_encrypt under the SAME key source the client-PII columns use
--     (public._pii_key()) — not a second, parallel scheme
--   * public.tenant_ai_connections has RLS enabled and NO policy granting any client role SELECT, so
--     no PostgREST request can read the row at all, encrypted or otherwise
--   * clients interact only through definer RPCs that return status, never the secret
--   * exactly one function returns the decrypted key, and it refuses any caller that is not
--     service_role — edge functions, nothing else

create table if not exists public.tenant_ai_connections (
  tenant_id     uuid primary key references public.tenants(id) on delete cascade,
  provider      text not null check (provider in ('anthropic', 'openai', 'mcp_endpoint', 'ollama')),
  endpoint_url  text,
  model         text,
  api_key_enc   bytea,
  is_active     boolean not null default false,
  verified_at   timestamptz,
  last_used_at  timestamptz,
  last_error    text,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- A self-hosted endpoint is meaningless without its URL; a hosted provider is meaningless without
  -- a key. Enforced here so a half-configured connection cannot be marked active.
  constraint ai_conn_endpoint_required check (
    provider not in ('mcp_endpoint', 'ollama') or coalesce(btrim(endpoint_url), '') <> ''
  ),
  constraint ai_conn_key_required check (
    provider not in ('anthropic', 'openai') or api_key_enc is not null
  )
);

comment on table public.tenant_ai_connections is
  'Per-tenant bring-your-own-AI connection. The API key is encrypted under _pii_key() and is NOT readable by any client role — RLS grants no SELECT to authenticated, and only get_ai_connection_secret() (service_role only) can decrypt it.';

alter table public.tenant_ai_connections enable row level security;

-- Deliberately NO select/insert/update/delete policy for `authenticated`. RLS with no permissive
-- policy denies everything, which is exactly right: every client interaction goes through the definer
-- RPCs below, so the encrypted key never travels to a browser even in ciphertext.
-- Restrictive auditor policies are unnecessary here for the same reason — there is nothing to restrict.

drop trigger if exists trg_tenant_ai_connections_updated_at on public.tenant_ai_connections;
create trigger trg_tenant_ai_connections_updated_at
  before update on public.tenant_ai_connections
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Configure a connection (company_admin / platform_admin)
-- ---------------------------------------------------------------------------
create or replace function public.set_ai_connection(
  _provider text,
  _endpoint_url text default null,
  _model text default null,
  _api_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_key text;
  v_enc bytea;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'company_admin'::public.app_role)
          or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required to configure an AI connection'
      using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant' using errcode = '42501'; end if;

  if _provider not in ('anthropic', 'openai', 'mcp_endpoint', 'ollama') then
    raise exception 'unsupported provider: %', _provider using errcode = '22023';
  end if;
  if _provider in ('mcp_endpoint', 'ollama') and coalesce(btrim(_endpoint_url), '') = '' then
    raise exception 'this provider needs an endpoint URL' using errcode = '22023';
  end if;
  if coalesce(btrim(_endpoint_url), '') <> '' and _endpoint_url !~* '^https://' then
    -- https only: the key travels over this connection.
    raise exception 'endpoint URL must be https' using errcode = '22023';
  end if;

  -- An empty key on update means "keep the existing one", so rotating the model or endpoint does not
  -- force the operator to re-enter their secret.
  if coalesce(btrim(_api_key), '') <> '' then
    v_key := public._pii_key();
    v_enc := pgp_sym_encrypt(btrim(_api_key), v_key);
  else
    select api_key_enc into v_enc from public.tenant_ai_connections where tenant_id = v_tenant;
  end if;

  if _provider in ('anthropic', 'openai') and v_enc is null then
    raise exception 'this provider needs an API key' using errcode = '22023';
  end if;

  insert into public.tenant_ai_connections
    (tenant_id, provider, endpoint_url, model, api_key_enc, is_active, created_by, verified_at, last_error)
  values
    (v_tenant, _provider, nullif(btrim(coalesce(_endpoint_url, '')), ''), nullif(btrim(coalesce(_model, '')), ''),
     v_enc, true, v_uid, null, null)
  on conflict (tenant_id) do update set
    provider = excluded.provider,
    endpoint_url = excluded.endpoint_url,
    model = excluded.model,
    api_key_enc = excluded.api_key_enc,
    is_active = true,
    -- Changing the connection invalidates any previous verification; it has not been proven to work.
    verified_at = null,
    last_error = null,
    updated_at = now();

  return jsonb_build_object('connected', true, 'provider', _provider, 'verified', false);
end;
$$;

revoke all on function public.set_ai_connection(text, text, text, text) from public, anon;
grant execute on function public.set_ai_connection(text, text, text, text) to authenticated;

comment on function public.set_ai_connection(text, text, text, text) is
  'Store or update the caller tenant''s bring-your-own-AI connection. Encrypts the key under _pii_key(); an empty key keeps the existing one so endpoint/model can be changed without re-entering the secret. Any change clears verified_at, because the new configuration has not been proven to work.';

-- ---------------------------------------------------------------------------
-- Status (never the secret)
-- ---------------------------------------------------------------------------
create or replace function public.ai_connection_status()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; r public.tenant_ai_connections;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null then return jsonb_build_object('connected', false); end if;
  select * into r from public.tenant_ai_connections where tenant_id = v_tenant;
  if r.tenant_id is null then
    return jsonb_build_object('connected', false);
  end if;
  return jsonb_build_object(
    'connected', r.is_active,
    'provider', r.provider,
    'endpoint_url', r.endpoint_url,
    'model', r.model,
    -- Presence only. The key itself never leaves the database.
    'has_key', r.api_key_enc is not null,
    'verified_at', r.verified_at,
    'last_used_at', r.last_used_at,
    'last_error', r.last_error
  );
end;
$$;

revoke all on function public.ai_connection_status() from public, anon;
grant execute on function public.ai_connection_status() to authenticated;

comment on function public.ai_connection_status() is
  'Non-secret status of the caller tenant''s AI connection. Reports whether a key is present, never the key.';

-- ---------------------------------------------------------------------------
-- Disconnect
-- ---------------------------------------------------------------------------
create or replace function public.clear_ai_connection()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'company_admin'::public.app_role)
          or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  -- Delete rather than deactivate: a disconnected connection should not leave the customer's
  -- credential sitting in our database.
  delete from public.tenant_ai_connections where tenant_id = v_tenant;
end;
$$;

revoke all on function public.clear_ai_connection() from public, anon;
grant execute on function public.clear_ai_connection() to authenticated;

comment on function public.clear_ai_connection() is
  'Disconnect and DELETE the tenant''s AI connection row, so a disconnected customer''s credential is not retained.';

-- ---------------------------------------------------------------------------
-- The only path to the decrypted key — service_role exclusively
-- ---------------------------------------------------------------------------
create or replace function public.get_ai_connection_secret(_tenant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_role text := current_setting('role', true); r public.tenant_ai_connections;
begin
  -- Edge functions only. `authenticated` and `anon` must never reach this, and a definer function
  -- cannot rely on RLS to stop them, so the check is explicit.
  if coalesce(v_role, '') not in ('service_role', 'postgres', 'supabase_admin', 'none') then
    raise exception 'forbidden: service_role only' using errcode = '42501';
  end if;

  select * into r from public.tenant_ai_connections where tenant_id = _tenant_id and is_active;
  if r.tenant_id is null then return jsonb_build_object('connected', false); end if;

  update public.tenant_ai_connections set last_used_at = now() where tenant_id = _tenant_id;

  return jsonb_build_object(
    'connected', true,
    'provider', r.provider,
    'endpoint_url', r.endpoint_url,
    'model', r.model,
    'api_key', case when r.api_key_enc is not null
                    then pgp_sym_decrypt(r.api_key_enc, public._pii_key()) end
  );
end;
$$;

revoke all on function public.get_ai_connection_secret(uuid) from public, anon, authenticated;
grant execute on function public.get_ai_connection_secret(uuid) to service_role;

comment on function public.get_ai_connection_secret(uuid) is
  'Returns the tenant''s decrypted AI credential for an edge function to use. service_role ONLY — revoked from authenticated and anon, and it re-checks the role itself because a SECURITY DEFINER function cannot lean on RLS. Stamps last_used_at.';

-- ---------------------------------------------------------------------------
-- Verification outcome, recorded by the edge function that actually called out
-- ---------------------------------------------------------------------------
create or replace function public.record_ai_connection_check(_tenant_id uuid, _ok boolean, _error text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_role text := current_setting('role', true);
begin
  if coalesce(v_role, '') not in ('service_role', 'postgres', 'supabase_admin', 'none') then
    raise exception 'forbidden: service_role only' using errcode = '42501';
  end if;
  update public.tenant_ai_connections
     set verified_at = case when _ok then now() else null end,
         last_error  = case when _ok then null else left(coalesce(_error, 'connection check failed'), 500) end,
         updated_at  = now()
   where tenant_id = _tenant_id;
end;
$$;

revoke all on function public.record_ai_connection_check(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.record_ai_connection_check(uuid, boolean, text) to service_role;

comment on function public.record_ai_connection_check(uuid, boolean, text) is
  'Records whether a live call through the tenant''s connection succeeded. Only an edge function that actually made the call may set verified_at — a client cannot mark its own connection working.';
