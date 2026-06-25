
ALTER TABLE public.invoice_settings
  ADD COLUMN IF NOT EXISTS payment_method text DEFAULT '',
  ADD COLUMN IF NOT EXISTS bank_name text DEFAULT '',
  ADD COLUMN IF NOT EXISTS bsb text DEFAULT '',
  ADD COLUMN IF NOT EXISTS account_number text DEFAULT '',
  ADD COLUMN IF NOT EXISTS client_abn_label text DEFAULT 'ABN';
