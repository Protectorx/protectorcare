
-- Manufacturing enums
CREATE TYPE public.mo_status AS ENUM ('draft', 'confirmed', 'in_progress', 'done', 'cancelled');

-- Bill of Materials
CREATE TABLE public.bill_of_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  name text NOT NULL,
  quantity numeric NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- BOM line items (components)
CREATE TABLE public.bom_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bom_id uuid NOT NULL REFERENCES public.bill_of_materials(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id),
  quantity numeric NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Manufacturing Orders
CREATE TABLE public.manufacturing_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  bom_id uuid NOT NULL REFERENCES public.bill_of_materials(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  order_number text NOT NULL,
  quantity numeric NOT NULL DEFAULT 1,
  status public.mo_status NOT NULL DEFAULT 'draft',
  scheduled_date date DEFAULT CURRENT_DATE,
  completed_date date,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- RLS
ALTER TABLE public.bill_of_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bom_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manufacturing_orders ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation" ON public.bill_of_materials FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant isolation via bom" ON public.bom_items FOR ALL TO authenticated
  USING (bom_id IN (SELECT id FROM public.bill_of_materials WHERE tenant_id = get_user_tenant_id(auth.uid())))
  WITH CHECK (bom_id IN (SELECT id FROM public.bill_of_materials WHERE tenant_id = get_user_tenant_id(auth.uid())));

CREATE POLICY "Tenant isolation" ON public.manufacturing_orders FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Atomic function: complete manufacturing order
CREATE OR REPLACE FUNCTION public.complete_manufacturing_order(_order_id uuid, _user_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_mo record;
  v_bom_item record;
  v_tenant_id uuid;
  v_insufficient text[];
BEGIN
  SELECT * INTO v_mo FROM manufacturing_orders WHERE id = _order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Manufacturing order not found'; END IF;
  IF v_mo.status NOT IN ('confirmed', 'in_progress') THEN
    RAISE EXCEPTION 'Order must be confirmed or in progress to complete';
  END IF;

  v_tenant_id := v_mo.tenant_id;

  -- Check raw material availability
  FOR v_bom_item IN
    SELECT bi.product_id, bi.quantity * v_mo.quantity AS needed, p.stock_qty, p.name
    FROM bom_items bi
    JOIN products p ON p.id = bi.product_id
    WHERE bi.bom_id = v_mo.bom_id
  LOOP
    IF v_bom_item.stock_qty < v_bom_item.needed THEN
      v_insufficient := array_append(v_insufficient, v_bom_item.name || ' (need ' || v_bom_item.needed || ', have ' || v_bom_item.stock_qty || ')');
    END IF;
  END LOOP;

  IF array_length(v_insufficient, 1) > 0 THEN
    RAISE EXCEPTION 'Insufficient raw materials: %', array_to_string(v_insufficient, ', ');
  END IF;

  -- Consume raw materials
  FOR v_bom_item IN
    SELECT bi.product_id, bi.quantity * v_mo.quantity AS needed
    FROM bom_items bi WHERE bi.bom_id = v_mo.bom_id
  LOOP
    INSERT INTO stock_movements (tenant_id, product_id, type, quantity, reference, created_by)
    VALUES (v_tenant_id, v_bom_item.product_id, 'out', v_bom_item.needed, 'MO:' || v_mo.order_number || ' (consumed)', _user_id);

    UPDATE products SET stock_qty = stock_qty - v_bom_item.needed, updated_at = now()
    WHERE id = v_bom_item.product_id;
  END LOOP;

  -- Produce finished goods
  INSERT INTO stock_movements (tenant_id, product_id, type, quantity, reference, created_by)
  VALUES (v_tenant_id, v_mo.product_id, 'in', v_mo.quantity, 'MO:' || v_mo.order_number || ' (produced)', _user_id);

  UPDATE products SET stock_qty = stock_qty + v_mo.quantity, updated_at = now()
  WHERE id = v_mo.product_id;

  -- Update MO status
  UPDATE manufacturing_orders SET status = 'done', completed_date = CURRENT_DATE, updated_at = now()
  WHERE id = _order_id;

  -- Activity log
  INSERT INTO activities (tenant_id, entity_type, entity_id, activity_type, summary, created_by)
  VALUES (v_tenant_id, 'manufacturing_order', _order_id, 'note',
    'Manufacturing order ' || v_mo.order_number || ' completed. ' || v_mo.quantity || ' units produced.', _user_id);

  RETURN json_build_object(
    'produced_qty', v_mo.quantity,
    'components_consumed', (SELECT COUNT(*) FROM bom_items WHERE bom_id = v_mo.bom_id)
  );
END;
$$;
