-- Attach the uploaded document to an intake record.
--
-- The upload is a three-step dance and the middle step was missing. The storage policy keys on a
-- {entity_id}/{intake_id}/{filename} path, so the intake row must exist BEFORE the file can be
-- uploaded — which means create_pm_invoice_intake is necessarily called with file_path = NULL.
-- Nothing then wrote the path back, so every uploaded invoice was orphaned: a file in the bucket
-- with no row pointing at it, no upload_scans entry, and an intake record the extractor would
-- refuse with "no document attached".
--
-- Idempotent by design: re-attaching the same path is a no-op, and a DIFFERENT path is refused
-- rather than silently swapping the document out from under a record someone may already have
-- reviewed.
create or replace function public.attach_pm_intake_file(
  _intake_id uuid,
  _file_path text,
  _file_mime text default null,
  _file_size_bytes integer default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_entity uuid; v_tenant uuid; v_existing text; v_status text;
begin
  select entity_id, tenant_id, file_path, status
    into v_entity, v_tenant, v_existing, v_status
  from public.pm_invoice_intake where id = _intake_id;
  if v_entity is null then raise exception 'Intake record not found'; end if;

  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_entity and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;

  if v_status in ('converted','rejected') then
    raise exception 'This intake is already %, its document cannot be changed', v_status;
  end if;
  if v_existing is not null and v_existing <> _file_path then
    raise exception 'This intake already has a document attached';
  end if;

  -- The path must sit under this entity's folder, matching the storage policy. Without this a
  -- caller could point their own intake row at another entity's object and read it back through
  -- the signed-URL flow.
  if _file_path is null or split_part(_file_path, '/', 1) <> v_entity::text then
    raise exception 'Document path does not belong to this entity';
  end if;

  update public.pm_invoice_intake
  set file_bucket = 'pm-invoices',
      file_path = _file_path,
      file_mime = coalesce(_file_mime, file_mime),
      file_size_bytes = coalesce(_file_size_bytes, file_size_bytes)
  where id = _intake_id;

  insert into public.upload_scans (bucket, path, tenant_id, declared_type, size_bytes, scan_status)
  values ('pm-invoices', _file_path, v_tenant, _file_mime, _file_size_bytes, 'pending')
  on conflict (bucket, path) do nothing;
end; $$;

comment on function public.attach_pm_intake_file(uuid,text,text,integer) is
  'Record the uploaded document against an intake row and queue it for malware scanning. Refuses a path outside the entity''s own storage folder.';

revoke all on function public.attach_pm_intake_file(uuid,text,text,integer) from public, anon;
grant execute on function public.attach_pm_intake_file(uuid,text,text,integer) to authenticated;
