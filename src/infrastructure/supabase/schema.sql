CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. المتاجر والفروع والأعضاء
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_store_id UUID NULL REFERENCES public.stores(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS parent_store_id UUID NULL REFERENCES public.stores(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.store_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_store_members_user ON public.store_members(user_id);

-- ----------------------------------------------------------------------------
-- 2. دوال مساعدة
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_store_member(p_store_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$SELECT EXISTS ( SELECT 1 FROM public.store_members WHERE store_id = p_store_id AND user_id = auth.uid() );$$;

CREATE OR REPLACE FUNCTION public.has_store_role(p_store_id UUID, p_roles TEXT[])
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$SELECT EXISTS ( SELECT 1 FROM public.store_members WHERE store_id = p_store_id AND user_id = auth.uid() AND role = ANY(p_roles) );$$;

CREATE OR REPLACE FUNCTION public.get_server_time()
RETURNS TIMESTAMPTZ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$SELECT now();$$;

CREATE OR REPLACE FUNCTION public.set_server_synced_at()
RETURNS TRIGGER LANGUAGE plpgsql
AS $$ BEGIN NEW.synced_at := clock_timestamp(); RETURN NEW; END; $$;

-- ----------------------------------------------------------------------------
-- 3. الجداول
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'عام',
  barcode TEXT NOT NULL,
  cost_piasters BIGINT NOT NULL DEFAULT 0,
  price_piasters BIGINT NOT NULL DEFAULT 0,
  wholesale_price_piasters BIGINT NULL,
  wholesale_min_qty INTEGER NULL,
  unit_name TEXT NULL,
  pack_name TEXT NULL,
  pack_barcode TEXT NULL,
  pack_size INTEGER NULL,
  pack_price_piasters BIGINT NULL,
  expiry_date TEXT NULL,
  nearest_expiry_date TEXT NULL,
  min_stock INTEGER NOT NULL DEFAULT 5,
  is_active BOOLEAN NOT NULL DEFAULT true,
  vat_percent NUMERIC(5,2) NULL,
  sub_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS sub_items JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS uq_products_store_barcode ON public.products(store_id, barcode);

CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  credit_limit_piasters BIGINT NOT NULL DEFAULT 0,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  company_name TEXT NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.shifts (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  opened_by_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opening_cash_piasters BIGINT NOT NULL DEFAULT 0,
  expected_cash_piasters BIGINT NULL,
  actual_cash_piasters BIGINT NULL,
  closing_notes TEXT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  shift_id UUID NULL REFERENCES public.shifts(id) ON DELETE SET NULL,
  customer_id UUID NULL REFERENCES public.customers(id) ON DELETE SET NULL,
  invoice_no TEXT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'credit', 'split')),
  subtotal_piasters BIGINT NOT NULL,
  discount_piasters BIGINT NOT NULL DEFAULT 0,
  vat_piasters BIGINT NOT NULL DEFAULT 0,
  total_piasters BIGINT NOT NULL,
  client_created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  qty NUMERIC(12,3) NOT NULL,
  price_piasters BIGINT NOT NULL,
  cost_piasters BIGINT NOT NULL DEFAULT 0,
  vat_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  vat_piasters BIGINT NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.sale_returns (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
  shift_id UUID NULL REFERENCES public.shifts(id) ON DELETE SET NULL,
  customer_id UUID NULL REFERENCES public.customers(id) ON DELETE SET NULL,
  refund_method TEXT NOT NULL CHECK (refund_method IN ('cash', 'credit_note', 'exchange')),
  return_total_piasters BIGINT NOT NULL,
  vat_piasters BIGINT NOT NULL DEFAULT 0,
  exchange_sale_id UUID NULL,
  net_difference_piasters BIGINT NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.sale_returns
  ADD COLUMN IF NOT EXISTS vat_piasters BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  sale_id UUID NULL REFERENCES public.sales(id) ON DELETE SET NULL,
  shift_id UUID NULL REFERENCES public.shifts(id) ON DELETE SET NULL,
  customer_id UUID NULL REFERENCES public.customers(id) ON DELETE SET NULL,
  amount_piasters BIGINT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'credit')),
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('sale', 'purchase', 'adjustment')),
  qty_delta NUMERIC(12,3) NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.customer_ledger (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('debit', 'credit')),
  amount_piasters BIGINT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.purchase_invoices (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'credit')),
  total_piasters BIGINT NOT NULL,
  paid_piasters BIGINT NOT NULL DEFAULT 0,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.supplier_ledger (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  purchase_invoice_id UUID NULL REFERENCES public.purchase_invoices(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('debit', 'credit')),
  amount_piasters BIGINT NOT NULL,
  payment_source TEXT NULL CHECK (payment_source IN ('drawer', 'external')),
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.shift_expenses (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  shift_id UUID NOT NULL REFERENCES public.shifts(id) ON DELETE RESTRICT,
  amount_piasters BIGINT NOT NULL,
  category TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NULL,
  details TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- ----------------------------------------------------------------------------
-- 4. فهارس السحب + trigger الـ synced_at وتكلفة بنود البيع
-- ----------------------------------------------------------------------------
DO $$ DECLARE t TEXT; BEGIN FOREACH t IN ARRAY ARRAY[ 'products','customers','suppliers','shifts','sales','sale_items', 'sale_returns','payments','stock_movements','customer_ledger', 'purchase_invoices','supplier_ledger','shift_expenses','audit_logs' ] LOOP EXECUTE format('CREATE INDEX IF NOT EXISTS idx_\%I_store_synced ON public.\%I(store_id, synced_at, id)', t, t); EXECUTE format('DROP TRIGGER IF EXISTS trg_\%I_synced_at ON public.\%I', t, t); EXECUTE format('CREATE TRIGGER trg_\%I_synced_at BEFORE INSERT OR UPDATE ON public.\%I FOR EACH ROW EXECUTE FUNCTION public.set_server_synced_at()', t, t); END LOOP; END $$;

CREATE OR REPLACE FUNCTION public.set_sale_item_cost()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_cost BIGINT;
  v_sub_items JSONB;
  v_sub_cost BIGINT;
BEGIN
  SELECT p.cost_piasters, p.sub_items
  INTO v_cost, v_sub_items
  FROM public.products p
  WHERE p.id = NEW.product_id AND p.store_id = NEW.store_id;

  IF COALESCE(v_cost, 0) > 0 THEN
    NEW.cost_piasters := v_cost;
  ELSIF v_sub_items IS NOT NULL AND jsonb_typeof(v_sub_items) = 'array' AND jsonb_array_length(v_sub_items) > 0 THEN
    SELECT COALESCE(SUM(ROUND(cp.cost_piasters * COALESCE((elem->>'qty_per_unit')::numeric, 0))), 0)::bigint
    INTO v_sub_cost
    FROM jsonb_array_elements(v_sub_items) AS elem
    JOIN public.products cp
      ON cp.id = (elem->>'sub_product_id')::uuid
     AND cp.store_id = NEW.store_id;

    NEW.cost_piasters := COALESCE(v_sub_cost, 0);
  ELSE
    NEW.cost_piasters := 0;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sale_items_cost ON public.sale_items;
CREATE TRIGGER trg_sale_items_cost BEFORE INSERT ON public.sale_items
FOR EACH ROW EXECUTE FUNCTION public.set_sale_item_cost();

-- ----------------------------------------------------------------------------
-- 5. RLS
-- ----------------------------------------------------------------------------
DO $$ DECLARE t TEXT; BEGIN FOREACH t IN ARRAY ARRAY[ 'stores','store_members','products','customers','suppliers','shifts','sales', 'sale_items','sale_returns','payments','stock_movements','customer_ledger', 'purchase_invoices','supplier_ledger','shift_expenses','audit_logs' ] LOOP EXECUTE format('ALTER TABLE public.\%I ENABLE ROW LEVEL SECURITY', t); END LOOP; END $$;

DROP POLICY IF EXISTS stores_select_member ON public.stores;
CREATE POLICY stores_select_member ON public.stores
  FOR SELECT USING (public.is_store_member(id));

DROP POLICY IF EXISTS store_members_select ON public.store_members;
CREATE POLICY store_members_select ON public.store_members
  FOR SELECT USING (user_id = auth.uid() OR public.has_store_role(store_id, ARRAY['owner']));

DROP POLICY IF EXISTS store_members_manage_owner ON public.store_members;
CREATE POLICY store_members_manage_owner ON public.store_members
  FOR ALL USING (public.has_store_role(store_id, ARRAY['owner']))
  WITH CHECK (public.has_store_role(store_id, ARRAY['owner']));

DROP POLICY IF EXISTS products_select ON public.products;
CREATE POLICY products_select ON public.products
  FOR SELECT USING (public.is_store_member(store_id));

DROP POLICY IF EXISTS products_delete ON public.products;
CREATE POLICY products_delete ON public.products
  FOR DELETE USING (public.has_store_role(store_id, ARRAY['owner']));

DROP POLICY IF EXISTS customers_select ON public.customers;
CREATE POLICY customers_select ON public.customers
  FOR SELECT USING (public.is_store_member(store_id));

DROP POLICY IF EXISTS customers_insert ON public.customers;
CREATE POLICY customers_insert ON public.customers
  FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS customers_update ON public.customers;
CREATE POLICY customers_update ON public.customers
  FOR UPDATE USING (public.has_store_role(store_id, ARRAY['owner','manager']))
  WITH CHECK (public.has_store_role(store_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS suppliers_manager_all ON public.suppliers;
CREATE POLICY suppliers_manager_all ON public.suppliers
  FOR ALL USING (public.has_store_role(store_id, ARRAY['owner','manager']))
  WITH CHECK (public.has_store_role(store_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS purchase_invoices_select ON public.purchase_invoices;
CREATE POLICY purchase_invoices_select ON public.purchase_invoices
  FOR SELECT USING (public.has_store_role(store_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS purchase_invoices_insert ON public.purchase_invoices;
CREATE POLICY purchase_invoices_insert ON public.purchase_invoices
  FOR INSERT WITH CHECK (public.has_store_role(store_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS supplier_ledger_select ON public.supplier_ledger;
CREATE POLICY supplier_ledger_select ON public.supplier_ledger
  FOR SELECT USING (public.has_store_role(store_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS supplier_ledger_insert ON public.supplier_ledger;
CREATE POLICY supplier_ledger_insert ON public.supplier_ledger
  FOR INSERT WITH CHECK (public.has_store_role(store_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS shifts_select ON public.shifts;
CREATE POLICY shifts_select ON public.shifts
  FOR SELECT USING (public.is_store_member(store_id));

DROP POLICY IF EXISTS shifts_insert ON public.shifts;
CREATE POLICY shifts_insert ON public.shifts
  FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS shifts_update ON public.shifts;
CREATE POLICY shifts_update ON public.shifts
  FOR UPDATE USING (public.is_store_member(store_id))
  WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS sales_select ON public.sales;
CREATE POLICY sales_select ON public.sales FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS sales_insert ON public.sales;
CREATE POLICY sales_insert ON public.sales FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS sale_items_select ON public.sale_items;
CREATE POLICY sale_items_select ON public.sale_items FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS sale_items_insert ON public.sale_items;
CREATE POLICY sale_items_insert ON public.sale_items FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS sale_returns_select ON public.sale_returns;
CREATE POLICY sale_returns_select ON public.sale_returns FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS sale_returns_insert ON public.sale_returns;
CREATE POLICY sale_returns_insert ON public.sale_returns FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS payments_select ON public.payments;
CREATE POLICY payments_select ON public.payments FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS payments_insert ON public.payments;
CREATE POLICY payments_insert ON public.payments FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS stock_movements_select ON public.stock_movements;
CREATE POLICY stock_movements_select ON public.stock_movements FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS stock_movements_insert ON public.stock_movements;
CREATE POLICY stock_movements_insert ON public.stock_movements FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS customer_ledger_select ON public.customer_ledger;
CREATE POLICY customer_ledger_select ON public.customer_ledger FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS customer_ledger_insert ON public.customer_ledger;
CREATE POLICY customer_ledger_insert ON public.customer_ledger FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS shift_expenses_select ON public.shift_expenses;
CREATE POLICY shift_expenses_select ON public.shift_expenses FOR SELECT USING (public.is_store_member(store_id));
DROP POLICY IF EXISTS shift_expenses_insert ON public.shift_expenses;
CREATE POLICY shift_expenses_insert ON public.shift_expenses FOR INSERT WITH CHECK (public.is_store_member(store_id));

DROP POLICY IF EXISTS audit_logs_select ON public.audit_logs;
CREATE POLICY audit_logs_select ON public.audit_logs FOR SELECT USING (public.has_store_role(store_id, ARRAY['owner','manager']));
DROP POLICY IF EXISTS audit_logs_insert ON public.audit_logs;
CREATE POLICY audit_logs_insert ON public.audit_logs FOR INSERT WITH CHECK (public.is_store_member(store_id));

-- ----------------------------------------------------------------------------
-- 6. صلاحيات الجداول والأعمدة والدوال السحابية
-- ----------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

GRANT SELECT ON public.stores, public.store_members TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.store_members TO authenticated;

GRANT SELECT, INSERT, UPDATE ON public.customers, public.shifts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suppliers TO authenticated;
GRANT SELECT, INSERT ON
  public.sales, public.sale_items, public.sale_returns, public.payments,
  public.stock_movements, public.customer_ledger, public.purchase_invoices,
  public.supplier_ledger, public.shift_expenses, public.audit_logs
TO authenticated;

GRANT SELECT (
  id, store_id, name, category, barcode, price_piasters,
  wholesale_price_piasters, wholesale_min_qty, unit_name,
  pack_name, pack_barcode, pack_size, pack_price_piasters,
  expiry_date, nearest_expiry_date, min_stock, is_active,
  vat_percent, sub_items, updated_at, synced_at
) ON public.products TO authenticated;
GRANT DELETE ON public.products TO authenticated;

CREATE OR REPLACE FUNCTION public.get_products_with_cost(
  p_store_id UUID, p_since TIMESTAMPTZ DEFAULT '-infinity', p_after_id UUID DEFAULT NULL
)
RETURNS SETOF public.products
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT * FROM public.products WHERE store_id = p_store_id AND public.has_store_role(p_store_id, ARRAY['owner','manager']) AND (synced_at > p_since OR (synced_at = p_since AND (p_after_id IS NULL OR id > p_after_id))) ORDER BY synced_at ASC, id ASC LIMIT 500; $$;

CREATE OR REPLACE FUNCTION public.upsert_products(p_rows JSONB)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r JSONB;
  n INTEGER := 0;
  sid UUID;
BEGIN
  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    sid := (r->>'store_id')::uuid;
    IF NOT public.has_store_role(sid, ARRAY['owner','manager']) THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.products AS p (
      id, store_id, name, category, barcode, cost_piasters, price_piasters,
      wholesale_price_piasters, wholesale_min_qty, unit_name,
      pack_name, pack_barcode, pack_size, pack_price_piasters,
      expiry_date, nearest_expiry_date, min_stock, is_active,
      vat_percent, sub_items, updated_at
    ) VALUES (
      (r->>'id')::uuid,
      sid,
      r->>'name',
      COALESCE(r->>'category', 'عام'),
      r->>'barcode',
      COALESCE((r->>'cost_piasters')::bigint, 0),
      COALESCE((r->>'price_piasters')::bigint, 0),
      (r->>'wholesale_price_piasters')::bigint,
      (r->>'wholesale_min_qty')::int,
      r->>'unit_name',
      r->>'pack_name',
      r->>'pack_barcode',
      (r->>'pack_size')::int,
      (r->>'pack_price_piasters')::bigint,
      r->>'expiry_date',
      r->>'nearest_expiry_date',
      COALESCE((r->>'min_stock')::int, 5),
      COALESCE((r->>'is_active')::boolean, true),
      (r->>'vat_percent')::numeric,
      CASE
        WHEN jsonb_typeof(r->'sub_items') = 'array' THEN r->'sub_items'
        ELSE '[]'::jsonb
      END,
      COALESCE((r->>'updated_at')::timestamptz, now())
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      category = EXCLUDED.category,
      barcode = EXCLUDED.barcode,
      cost_piasters = EXCLUDED.cost_piasters,
      price_piasters = EXCLUDED.price_piasters,
      wholesale_price_piasters = EXCLUDED.wholesale_price_piasters,
      wholesale_min_qty = EXCLUDED.wholesale_min_qty,
      unit_name = EXCLUDED.unit_name,
      pack_name = EXCLUDED.pack_name,
      pack_barcode = EXCLUDED.pack_barcode,
      pack_size = EXCLUDED.pack_size,
      pack_price_piasters = EXCLUDED.pack_price_piasters,
      expiry_date = EXCLUDED.expiry_date,
      nearest_expiry_date = EXCLUDED.nearest_expiry_date,
      min_stock = EXCLUDED.min_stock,
      is_active = EXCLUDED.is_active,
      vat_percent = EXCLUDED.vat_percent,
      sub_items = EXCLUDED.sub_items,
      updated_at = EXCLUDED.updated_at
    WHERE p.store_id = EXCLUDED.store_id;

    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

-- مزامنة إعدادات المتجر ورمز PIN سحابياً للمدير والمالك
CREATE OR REPLACE FUNCTION public.update_store_settings(p_store_id UUID, p_settings JSONB)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.has_store_role(p_store_id, ARRAY['owner','manager']) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.stores
  SET settings = COALESCE(settings, '{}'::jsonb) || COALESCE(p_settings, '{}'::jsonb)
  WHERE id = p_store_id;
END;
$$;

-- إنشاء فرع جديد وربط المالك به تلقائياً
CREATE OR REPLACE FUNCTION public.create_store_branch(p_parent_store_id UUID, p_branch_name TEXT)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_new_store_id UUID;
  v_parent_settings JSONB;
BEGIN
  IF NOT public.has_store_role(p_parent_store_id, ARRAY['owner']) THEN
    RAISE EXCEPTION 'only owner can create branches' USING ERRCODE = '42501';
  END IF;

  SELECT settings INTO v_parent_settings FROM public.stores WHERE id = p_parent_store_id;

  INSERT INTO public.stores (parent_store_id, name, settings)
  VALUES (p_parent_store_id, trim(p_branch_name), COALESCE(v_parent_settings, '{}'::jsonb))
  RETURNING id INTO v_new_store_id;

  INSERT INTO public.store_members (store_id, user_id, role)
  VALUES (v_new_store_id, auth.uid(), 'owner');

  RETURN v_new_store_id;
END;
$$;

-- جلب موظفي المتجر للمالك
CREATE OR REPLACE FUNCTION public.get_store_members(p_store_id UUID)
RETURNS TABLE (member_id UUID, user_id UUID, email TEXT, role TEXT, created_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT public.has_store_role(p_store_id, ARRAY['owner']) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT sm.id, sm.user_id, u.email::TEXT, sm.role, sm.created_at
  FROM public.store_members sm
  JOIN auth.users u ON u.id = sm.user_id
  WHERE sm.store_id = p_store_id
  ORDER BY sm.created_at ASC;
END;
$$;

-- إضافة أو تحديث دور موظف بالبريد الإلكتروني
CREATE OR REPLACE FUNCTION public.assign_store_member_by_email(p_store_id UUID, p_email TEXT, p_role TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
BEGIN
  IF NOT public.has_store_role(p_store_id, ARRAY['owner']) THEN
    RAISE EXCEPTION 'only owner can manage staff' USING ERRCODE = '42501';
  END IF;

  IF p_role NOT IN ('owner', 'manager', 'cashier') THEN
    RAISE EXCEPTION 'invalid role';
  END IF;

  SELECT id INTO v_user_id FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1;
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'المستخدم غير مسجل في النظام بعد — يجب إنشاء حساب له أولاً';
  END IF;

  INSERT INTO public.store_members (store_id, user_id, role)
  VALUES (p_store_id, v_user_id, p_role)
  ON CONFLICT (store_id, user_id) DO UPDATE SET role = EXCLUDED.role;
END;
$$;

GRANT EXECUTE ON FUNCTION public.upsert_products(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_store_settings(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_store_branch(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_store_members(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_store_member_by_email(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_server_time() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_products_with_cost(UUID, TIMESTAMPTZ, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_store_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_store_role(UUID, TEXT[]) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.upsert_products(JSONB) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.update_store_settings(UUID, JSONB) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.create_store_branch(UUID, TEXT) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.get_store_members(UUID) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.assign_store_member_by_email(UUID, TEXT, TEXT) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.get_products_with_cost(UUID, TIMESTAMPTZ, UUID) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.get_server_time() FROM anon, public;