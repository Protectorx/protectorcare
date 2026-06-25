DO $$
DECLARE
  _existing_id uuid;
  _url text := 'https://rbxlmtspemtkayagsdri.supabase.co';
BEGIN
  SELECT id INTO _existing_id FROM vault.secrets WHERE name = 'supabase_url';

  IF _existing_id IS NULL THEN
    PERFORM vault.create_secret(
      _url,
      'supabase_url',
      'Project URL used by cron jobs to construct HTTP requests via net.http_post'
    );
  ELSE
    PERFORM vault.update_secret(
      _existing_id,
      _url,
      'supabase_url',
      'Project URL used by cron jobs to construct HTTP requests via net.http_post'
    );
  END IF;
END $$;