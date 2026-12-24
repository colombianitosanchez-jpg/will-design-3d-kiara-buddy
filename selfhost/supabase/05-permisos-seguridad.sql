-- Correcciones seleccionadas de permisos. Ejecutar tras 01 en el alojamiento propio.
-- No modifica datos, imágenes, secretos ni variables de Cloudflare.
CREATE OR REPLACE FUNCTION private.guard_creation_date()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'La fecha de creación no se puede modificar' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_creation_date() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS quotes_guard_creation_date ON public.quotes;
CREATE TRIGGER quotes_guard_creation_date BEFORE UPDATE ON public.quotes
FOR EACH ROW EXECUTE FUNCTION private.guard_creation_date();
DROP TRIGGER IF EXISTS orders_guard_creation_date ON public.orders;
CREATE TRIGGER orders_guard_creation_date BEFORE UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION private.guard_creation_date();

CREATE OR REPLACE FUNCTION private.guard_order_status_progress()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE steps text[] := ARRAY['pendiente','empacando','enviado','entregado'];
BEGIN
  IF auth.uid() IS NULL OR NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF OLD.status::text IN ('cancelado','entregado') OR
     (NEW.status::text <> 'cancelado' AND
       COALESCE(array_position(steps, NEW.status::text), 0) <= COALESCE(array_position(steps, OLD.status::text), 0)) THEN
    RAISE EXCEPTION 'No se puede retroceder o reabrir un pedido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_order_status_progress() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS orders_guard_status_progress ON public.orders;
CREATE TRIGGER orders_guard_status_progress BEFORE UPDATE OF status ON public.orders
FOR EACH ROW EXECUTE FUNCTION private.guard_order_status_progress();

-- Todos los creadores de pedidos de la web ya calculan precios en el servidor.
-- Ninguna inserción directa desde el navegador debe eludir ese cálculo.
REVOKE INSERT ON public.orders, public.order_items FROM anon, authenticated;
GRANT INSERT ON public.orders, public.order_items TO service_role;

-- Las pantallas autorizadas usan funciones de servidor que ocultan las claves
-- y verifican Super Admin antes de leer o modificar la cola o secretos.
ALTER TABLE public.notifications_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.llm_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hero_carousel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quoter_fields ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "llm_providers admin read" ON public.llm_providers;
DROP POLICY IF EXISTS "llm_providers admin write" ON public.llm_providers;
DROP POLICY IF EXISTS "notif queue team read" ON public.notifications_queue;
DROP POLICY IF EXISTS "notif queue team write" ON public.notifications_queue;

REVOKE ALL ON public.notifications_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.notifications_queue TO service_role;
REVOKE ALL ON public.llm_providers FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.llm_providers TO service_role;
REVOKE ALL ON public.integration_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.integration_secrets TO service_role;

-- Inventario: el empleado conserva cambios de stock, no de precio ni contenido.
CREATE OR REPLACE FUNCTION private.guard_product_inventory_fields()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old_options jsonb; new_options jsonb;
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role'
     OR private.is_super_admin(auth.uid())
     OR (session_user IN ('postgres', 'supabase_admin') AND auth.uid() IS NULL AND COALESCE(auth.role(), '') = '') THEN
    RETURN NEW;
  END IF;
  IF NOT private.has_role(auth.uid(), 'staff'::public.app_role) THEN
    RAISE EXCEPTION 'No tienes permiso para modificar inventario' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['stock','variants','updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['stock','variants','updated_at']) THEN
    RAISE EXCEPTION 'Solo el Super Admin puede editar precios y contenido' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(jsonb_agg(value - 'stock' ORDER BY ord), '[]'::jsonb)
    INTO old_options
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(OLD.variants) = 'array' THEN OLD.variants ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS v(value, ord);
  SELECT COALESCE(jsonb_agg(value - 'stock' ORDER BY ord), '[]'::jsonb)
    INTO new_options
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(NEW.variants) = 'array' THEN NEW.variants ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS v(value, ord);
  IF old_options IS DISTINCT FROM new_options THEN
    RAISE EXCEPTION 'Los empleados solo pueden cambiar stock de variantes' USING ERRCODE = '42501';
  END IF;
  IF NEW.stock < 0 OR EXISTS (
    SELECT 1
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(NEW.variants) = 'array' THEN NEW.variants ELSE '[]'::jsonb END
    ) v
    WHERE v ? 'stock' AND v->'stock' <> 'null'::jsonb
      AND (jsonb_typeof(v->'stock') <> 'number' OR (v->>'stock')::numeric < 0
        OR (v->>'stock')::numeric <> trunc((v->>'stock')::numeric))
  ) THEN
    RAISE EXCEPTION 'Stock inválido' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_product_inventory_fields() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS products_guard_inventory_fields ON public.products;
CREATE TRIGGER products_guard_inventory_fields BEFORE UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION private.guard_product_inventory_fields();
DROP POLICY IF EXISTS "products staff write" ON public.products;
DROP POLICY IF EXISTS "products staff inventory update" ON public.products;
CREATE POLICY "products staff inventory update" ON public.products FOR UPDATE TO authenticated
USING (private.has_role(auth.uid(), 'staff'::public.app_role))
WITH CHECK (private.has_role(auth.uid(), 'staff'::public.app_role));
-- Restrictive rules also guard against older permissive policies.
DROP POLICY IF EXISTS products_owner_insert_only ON public.products;
CREATE POLICY products_owner_insert_only ON public.products AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (private.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS products_owner_delete_only ON public.products;
CREATE POLICY products_owner_delete_only ON public.products AS RESTRICTIVE FOR DELETE TO authenticated
USING (private.is_super_admin(auth.uid()));

DROP POLICY IF EXISTS "hero_carousel_staff_insert" ON public.hero_carousel;
DROP POLICY IF EXISTS "hero_carousel_staff_update" ON public.hero_carousel;
DROP POLICY IF EXISTS "hero_carousel_staff_delete" ON public.hero_carousel;
DROP POLICY IF EXISTS hero_owner_insert_only ON public.hero_carousel;
CREATE POLICY hero_owner_insert_only ON public.hero_carousel AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (private.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS hero_owner_update_only ON public.hero_carousel;
CREATE POLICY hero_owner_update_only ON public.hero_carousel AS RESTRICTIVE FOR UPDATE TO authenticated
USING (private.is_super_admin(auth.uid())) WITH CHECK (private.is_super_admin(auth.uid()));
DROP POLICY IF EXISTS hero_owner_delete_only ON public.hero_carousel;
CREATE POLICY hero_owner_delete_only ON public.hero_carousel AS RESTRICTIVE FOR DELETE TO authenticated
USING (private.is_super_admin(auth.uid()));

DROP POLICY IF EXISTS "quoter_fields_public_read" ON public.quoter_fields;
CREATE POLICY "quoter_fields_public_read" ON public.quoter_fields FOR SELECT TO anon, authenticated
USING (is_active AND EXISTS (
  SELECT 1 FROM public.quoter_services s WHERE s.id = service_id AND s.is_active
));
-- This rule also protects installations with additional legacy read policies.
DROP POLICY IF EXISTS quoter_fields_parent_visibility ON public.quoter_fields;
CREATE POLICY quoter_fields_parent_visibility ON public.quoter_fields AS RESTRICTIVE FOR SELECT TO authenticated
USING (private.has_role(auth.uid(), 'staff'::public.app_role) OR
  (is_active AND EXISTS (SELECT 1 FROM public.quoter_services s WHERE s.id = service_id AND s.is_active)));
DROP POLICY IF EXISTS quoter_fields_anon_parent_visibility ON public.quoter_fields;
CREATE POLICY quoter_fields_anon_parent_visibility ON public.quoter_fields AS RESTRICTIVE FOR SELECT TO anon
USING (is_active AND EXISTS (SELECT 1 FROM public.quoter_services s WHERE s.id = service_id AND s.is_active));

NOTIFY pgrst, 'reload schema';