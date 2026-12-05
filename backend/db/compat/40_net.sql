-- Outbound HTTP from SQL. net.http_post() queues a request and returns its id; the backend's dispatcher sends it
-- after the calling transaction commits and writes the answer to net._http_response. Nothing leaves the database
-- from inside a transaction, so a rolled-back transaction sends nothing.
create schema if not exists net;
grant usage on schema net to anon, authenticated, service_role;

create table net.http_request_queue (
  id bigserial primary key,
  method text not null,
  url text not null,
  headers jsonb not null,
  body bytea,
  timeout_milliseconds integer not null
);
create table net._http_response (
  id bigint,
  status_code integer,
  content_type text,
  headers jsonb,
  content text,
  timed_out boolean,
  error_msg text,
  created timestamptz not null default now()
);
create index _http_response_created_idx on net._http_response (created);

create or replace function net.http_post(
  url text,
  body jsonb default '{}'::jsonb,
  params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
  timeout_milliseconds integer default 5000
) returns bigint
language plpgsql security definer set search_path = net, pg_catalog as $$
declare v_id bigint; v_url text := url; v_qs text;
begin
  select string_agg(format('%s=%s', key, value), '&') into v_qs from jsonb_each_text(params);
  if v_qs is not null then v_url := v_url || case when position('?' in v_url) > 0 then '&' else '?' end || v_qs; end if;
  insert into net.http_request_queue (method, url, headers, body, timeout_milliseconds)
  values ('POST', v_url, headers, convert_to(body::text, 'UTF8'), timeout_milliseconds)
  returning id into v_id;
  return v_id;
end $$;
-- one migration calls it by this name
create or replace function extensions.http_post(
  url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds integer default 5000
) returns bigint language sql as $$ select net.http_post(url, body, params, headers, timeout_milliseconds) $$;
