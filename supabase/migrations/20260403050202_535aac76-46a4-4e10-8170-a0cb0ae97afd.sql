ALTER TABLE public.client_shifts
  ADD COLUMN IF NOT EXISTS ndis_support_item_number text,
  ADD COLUMN IF NOT EXISTS unit_price numeric DEFAULT 0;