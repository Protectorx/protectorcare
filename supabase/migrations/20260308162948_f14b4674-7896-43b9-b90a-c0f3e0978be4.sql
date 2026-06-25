
-- Purchase order status enum
CREATE TYPE public.purchase_status AS ENUM ('draft', 'sent', 'confirmed', 'received', 'billed', 'cancelled');

-- Purchase orders table
CREATE TABLE public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  partner_id uuid REFERENCES public.partners(id),
  order_number text NOT NULL,
  status purchase_status NOT NULL DEFAULT 'draft',
  order_date date NOT NULL DEFAULT CURRENT_DATE,
  expected_date date,
  total numeric NOT NULL DEFAULT 0,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation" ON public.purchase_orders FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Purchase order line items
CREATE TABLE public.purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id),
  description text,
  quantity integer NOT NULL DEFAULT 1,
  unit_price numeric NOT NULL DEFAULT 0,
  subtotal numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation via order" ON public.purchase_order_items FOR ALL TO authenticated
  USING (order_id IN (SELECT id FROM purchase_orders WHERE tenant_id = get_user_tenant_id(auth.uid())))
  WITH CHECK (order_id IN (SELECT id FROM purchase_orders WHERE tenant_id = get_user_tenant_id(auth.uid())));

-- Reorder rules table
CREATE TABLE public.reorder_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  vendor_id uuid REFERENCES public.partners(id),
  min_qty integer NOT NULL DEFAULT 0,
  reorder_qty integer NOT NULL DEFAULT 10,
  is_active boolean NOT NULL DEFAULT true,
  last_triggered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, product_id)
);

ALTER TABLE public.reorder_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant isolation" ON public.reorder_rules FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Add invoice_type to invoices (invoice vs vendor_bill)
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS invoice_type text NOT NULL DEFAULT 'invoice';

-- Atomic function to receive a purchase order (goods receipt + vendor bill)
CREATE OR REPLACE FUNCTION public.receive_purchase_order(_order_id uuid, _user_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_order record;
  v_item record;
  v_invoice_id uuid;
  v_invoice_number text;
  v_tenant_id uuid;
  v_subtotal numeric := 0;
BEGIN
  SELECT * INTO v_order FROM purchase_orders WHERE id = _order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;
  IF v_order.status NOT IN ('confirmed', 'sent') THEN
    RAISE EXCEPTION 'Order must be confirmed or sent to receive';
  END IF;

  v_tenant_id := v_order.tenant_id;

  -- 1. Update PO status
  UPDATE purchase_orders SET status = 'received', updated_at = now() WHERE id = _order_id;

  -- 2. Create stock-in movements and update product quantities
  FOR v_item IN SELECT * FROM purchase_order_items WHERE order_id = _order_id
  LOOP
    IF v_item.product_id IS NOT NULL THEN
      INSERT INTO stock_movements (tenant_id, product_id, type, quantity, reference, created_by, order_id)
      VALUES (v_tenant_id, v_item.product_id, 'in', v_item.quantity, 'PO:' || v_order.order_number, _user_id, NULL);

      UPDATE products SET stock_qty = stock_qty + v_item.quantity, updated_at = now()
      WHERE id = v_item.product_id;
    END IF;
    v_subtotal := v_subtotal + v_item.subtotal;
  END LOOP;

  IF v_subtotal = 0 THEN v_subtotal := v_order.total; END IF;

  -- 3. Create vendor bill
  SELECT 'BILL-' || LPAD((COUNT(*) + 1)::text, 4, '0') INTO v_invoice_number
  FROM invoices WHERE tenant_id = v_tenant_id AND invoice_type = 'vendor_bill';

  INSERT INTO invoices (tenant_id, partner_id, invoice_number, subtotal, tax_amount, total,
    due_date, created_by, source_type, source_id, invoice_type)
  VALUES (v_tenant_id, v_order.partner_id, v_invoice_number, v_subtotal, 0, v_subtotal,
    (CURRENT_DATE + interval '30 days')::date, _user_id, 'purchase_order', _order_id, 'vendor_bill')
  RETURNING id INTO v_invoice_id;

  -- 4. Update PO status to billed
  UPDATE purchase_orders SET status = 'billed', updated_at = now() WHERE id = _order_id;

  -- 5. Activity log
  INSERT INTO activities (tenant_id, entity_type, entity_id, activity_type, summary, created_by)
  VALUES (v_tenant_id, 'purchase_order', _order_id, 'note', 
    'Goods received. Vendor bill ' || v_invoice_number || ' created. Stock updated.', _user_id);

  RETURN json_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_invoice_number,
    'items_received', (SELECT COUNT(*) FROM purchase_order_items WHERE order_id = _order_id)
  );
END;
$$;
