
-- Add source tracking columns to invoices
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS source_type text;
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS source_id uuid;

-- Add invoice_id FK to sales_orders
ALTER TABLE public.sales_orders ADD COLUMN IF NOT EXISTS invoice_id uuid REFERENCES public.invoices(id);

-- Add order_id to stock_movements for delivery tracking
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.sales_orders(id);

-- Create the atomic confirm_sales_order function
CREATE OR REPLACE FUNCTION public.confirm_sales_order(_order_id uuid, _user_id uuid)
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
  v_total numeric := 0;
BEGIN
  -- Get the order
  SELECT * INTO v_order FROM sales_orders WHERE id = _order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;
  IF v_order.status != 'draft' THEN
    RAISE EXCEPTION 'Order must be in draft status to confirm';
  END IF;

  v_tenant_id := v_order.tenant_id;

  -- 1. Set order status to confirmed
  UPDATE sales_orders SET status = 'confirmed', updated_at = now() WHERE id = _order_id;

  -- 2. Create stock movements (out) for each order line item
  FOR v_item IN SELECT * FROM sales_order_items WHERE order_id = _order_id
  LOOP
    INSERT INTO stock_movements (tenant_id, product_id, type, quantity, reference, created_by, order_id)
    VALUES (v_tenant_id, v_item.product_id, 'out', v_item.quantity, 'SO:' || v_order.order_number, _user_id, _order_id);

    -- Update product stock
    UPDATE products SET stock_qty = stock_qty - v_item.quantity, updated_at = now()
    WHERE id = v_item.product_id;

    v_subtotal := v_subtotal + v_item.subtotal;
  END LOOP;

  -- If no line items, use order total
  IF v_subtotal = 0 THEN
    v_subtotal := v_order.total;
  END IF;
  v_total := v_subtotal;

  -- 3. Generate invoice number
  SELECT 'INV-' || LPAD((COUNT(*) + 1)::text, 4, '0') INTO v_invoice_number
  FROM invoices WHERE tenant_id = v_tenant_id;

  -- 4. Create draft invoice
  INSERT INTO invoices (tenant_id, partner_id, invoice_number, subtotal, tax_amount, total, 
    due_date, created_by, source_type, source_id, order_id)
  VALUES (v_tenant_id, v_order.partner_id, v_invoice_number, v_subtotal, 0, v_total,
    (CURRENT_DATE + interval '30 days')::date, _user_id, 'sales_order', _order_id, _order_id)
  RETURNING id INTO v_invoice_id;

  -- 5. Link invoice back to order
  UPDATE sales_orders SET invoice_id = v_invoice_id, updated_at = now() WHERE id = _order_id;

  -- 6. Create activity log
  INSERT INTO activities (tenant_id, entity_type, entity_id, activity_type, summary, created_by)
  VALUES (v_tenant_id, 'sales_order', _order_id, 'note', 'Order confirmed. Invoice ' || v_invoice_number || ' created. Stock movements generated.', _user_id);

  RETURN json_build_object(
    'invoice_id', v_invoice_id,
    'invoice_number', v_invoice_number,
    'stock_movements_created', (SELECT COUNT(*) FROM stock_movements WHERE order_id = _order_id)
  );
END;
$$;
