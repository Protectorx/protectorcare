UPDATE public.clients SET zip_code = NULL WHERE zip_code IS NOT NULL AND length(trim(zip_code)) = 0;
UPDATE public.clients SET ndis_number = NULL WHERE ndis_number IS NOT NULL AND length(trim(ndis_number)) = 0;

UPDATE public.clients
   SET name = 'Audit Test Client', ndis_number = NULL, zip_code = NULL
 WHERE id = 'cf31a234-e3f9-4d8e-9749-9157efd67eb0';

ALTER TABLE public.clients
  ADD CONSTRAINT clients_ndis_number_format
    CHECK (ndis_number IS NULL OR ndis_number ~ '^43\d{8}$') NOT VALID,
  ADD CONSTRAINT clients_postcode_format
    CHECK (zip_code IS NULL OR zip_code ~ '^\d{4}$') NOT VALID,
  ADD CONSTRAINT clients_name_no_html
    CHECK (name !~ '[<>]' AND length(trim(name)) >= 2) NOT VALID;

UPDATE public.client_shifts
   SET status = 'scheduled'
 WHERE status = 'completed'
   AND (shift_date::timestamp + COALESCE(end_time, '23:59'::time)) > now();

CREATE OR REPLACE FUNCTION public.client_shifts_completion_date_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE shift_end timestamptz;
BEGIN
  IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    shift_end := (NEW.shift_date::timestamp + COALESCE(NEW.end_time, NEW.start_time, '00:00'::time)) AT TIME ZONE 'UTC';
    IF shift_end > now() THEN
      RAISE EXCEPTION 'Cannot mark a future-dated shift as completed (shift on %)', NEW.shift_date
        USING ERRCODE = '22000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_client_shifts_completion_date ON public.client_shifts;
CREATE TRIGGER trg_client_shifts_completion_date
  BEFORE INSERT OR UPDATE ON public.client_shifts
  FOR EACH ROW EXECUTE FUNCTION public.client_shifts_completion_date_check();

-- F-032: clean dupes
WITH dupes AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY employee_id, date_trunc('minute', check_in AT TIME ZONE 'UTC')
    ORDER BY check_in
  ) AS rn
  FROM public.attendances
)
DELETE FROM public.attendances WHERE id IN (SELECT id FROM dupes WHERE rn > 1);

-- Trigger-based dedup guard (60-second rolling window)
CREATE OR REPLACE FUNCTION public.attendances_dedupe_check()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.attendances
     WHERE employee_id = NEW.employee_id
       AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
       AND check_in > NEW.check_in - interval '60 seconds'
       AND check_in < NEW.check_in + interval '60 seconds'
  ) THEN
    RAISE EXCEPTION 'Duplicate attendance: a check-in already exists for this employee within 60 seconds'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendances_dedupe ON public.attendances;
CREATE TRIGGER trg_attendances_dedupe
  BEFORE INSERT ON public.attendances
  FOR EACH ROW EXECUTE FUNCTION public.attendances_dedupe_check();