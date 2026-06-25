
-- 1. Function to auto-update invoice status when payment covers total
CREATE OR REPLACE FUNCTION public.check_invoice_paid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  total_paid numeric;
  inv_total numeric;
BEGIN
  SELECT COALESCE(SUM(amount), 0) INTO total_paid
  FROM public.payments
  WHERE invoice_id = NEW.invoice_id;

  SELECT total INTO inv_total
  FROM public.invoices
  WHERE id = NEW.invoice_id;

  IF total_paid >= inv_total AND inv_total > 0 THEN
    UPDATE public.invoices
    SET status = 'paid', updated_at = now()
    WHERE id = NEW.invoice_id AND status != 'paid';
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Trigger on payments insert
DROP TRIGGER IF EXISTS trg_check_invoice_paid ON public.payments;
CREATE TRIGGER trg_check_invoice_paid
  AFTER INSERT ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.check_invoice_paid();

-- 3. File attachments table
CREATE TABLE IF NOT EXISTS public.file_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  file_name text NOT NULL,
  file_path text NOT NULL,
  file_size integer,
  mime_type text,
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.file_attachments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation" ON public.file_attachments
FOR ALL USING (tenant_id = get_user_tenant_id(auth.uid()))
WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

CREATE INDEX IF NOT EXISTS idx_file_attachments_entity
ON public.file_attachments(entity_type, entity_id);

-- 4. Create general files storage bucket
INSERT INTO storage.buckets (id, name, public)
VALUES ('files', 'files', false)
ON CONFLICT (id) DO NOTHING;

-- 5. Storage RLS for files bucket
CREATE POLICY "Authenticated users can upload files"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'files');

CREATE POLICY "Authenticated users can read own tenant files"
ON storage.objects FOR SELECT
TO authenticated
USING (bucket_id = 'files');

CREATE POLICY "Authenticated users can delete own files"
ON storage.objects FOR DELETE
TO authenticated
USING (bucket_id = 'files');
