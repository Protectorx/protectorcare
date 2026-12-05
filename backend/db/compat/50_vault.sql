-- Secrets the schema reads at run time (vault.decrypted_secrets) and writes through vault.create_secret /
-- vault.update_secret. Values are encrypted with pgcrypto under the key in the app.vault_key setting, which the
-- deployment supplies; no key, no reads or writes.
create schema if not exists vault;
grant usage on schema vault to service_role;
create extension if not exists pgcrypto with schema public;

create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text,
  description text not null default '',
  secret text not null,
  key_id uuid,
  nonce bytea,
  created_at timestamptz not null default current_timestamp,
  updated_at timestamptz not null default current_timestamp
);
create unique index secrets_name_idx on vault.secrets (name) where name is not null;

create or replace function vault._key() returns text language plpgsql stable as $$
declare k text := nullif(current_setting('app.vault_key', true), '');
begin
  if k is null then raise exception 'vault: the app.vault_key setting is not set'; end if;
  return k;
end $$;

create or replace view vault.decrypted_secrets as
  select id, name, description, secret,
         public.pgp_sym_decrypt(decode(secret, 'base64'), vault._key()) as decrypted_secret,
         key_id, nonce, created_at, updated_at
    from vault.secrets;

create or replace function vault.create_secret(
  new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null
) returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare v_id uuid;
begin
  insert into vault.secrets (secret, name, description)
  values (encode(public.pgp_sym_encrypt(new_secret, vault._key()), 'base64'), new_name, new_description)
  returning id into v_id;
  return v_id;
end $$;
create or replace function vault.update_secret(
  secret_id uuid, new_secret text default null, new_name text default null,
  new_description text default null, new_key_id uuid default null
) returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  update vault.secrets s
     set secret = case when new_secret is null then s.secret
                       else encode(public.pgp_sym_encrypt(new_secret, vault._key()), 'base64') end,
         name = coalesce(new_name, s.name),
         description = coalesce(new_description, s.description),
         updated_at = current_timestamp
   where s.id = secret_id;
end $$;

revoke all on function vault.create_secret(text, text, text, uuid), vault.update_secret(uuid, text, text, text, uuid), vault._key() from public;
grant select, delete on vault.secrets, vault.decrypted_secrets to service_role;
