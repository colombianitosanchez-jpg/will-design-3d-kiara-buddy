-- =====================================================================
-- WILL DESIGN 3D · BASE DE DATOS COMPLETA (estructura, reglas y permisos)
-- Generado a partir de la base de datos REAL que usa la web hoy.
-- Se puede ejecutar en un Supabase nuevo o sobre uno a medio migrar:
-- crea lo que falta y deja las reglas de seguridad exactamente iguales.
-- Ejecutar completo, de una sola vez, en el SQL Editor.
-- =====================================================================
SET check_function_bodies = false;

-- ---------- Extensiones ----------
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- ---------- Tipos ----------
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname='app_role' AND typnamespace='public'::regnamespace) THEN CREATE TYPE public.app_role AS ENUM ('admin','staff'); END IF; END $$;
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'admin';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'staff';
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname='order_status' AND typnamespace='public'::regnamespace) THEN CREATE TYPE public.order_status AS ENUM ('pendiente','empacando','enviado','entregado','cancelado'); END IF; END $$;
ALTER TYPE public.order_status ADD VALUE IF NOT EXISTS 'pendiente';
ALTER TYPE public.order_status ADD VALUE IF NOT EXISTS 'empacando';
ALTER TYPE public.order_status ADD VALUE IF NOT EXISTS 'enviado';
ALTER TYPE public.order_status ADD VALUE IF NOT EXISTS 'entregado';
ALTER TYPE public.order_status ADD VALUE IF NOT EXISTS 'cancelado';
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname='payment_method_type' AND typnamespace='public'::regnamespace) THEN CREATE TYPE public.payment_method_type AS ENUM ('manual_transfer','gateway','gateway_redirect','cash_on_delivery','cash_point','crypto'); END IF; END $$;
ALTER TYPE public.payment_method_type ADD VALUE IF NOT EXISTS 'manual_transfer';
ALTER TYPE public.payment_method_type ADD VALUE IF NOT EXISTS 'gateway';
ALTER TYPE public.payment_method_type ADD VALUE IF NOT EXISTS 'gateway_redirect';
ALTER TYPE public.payment_method_type ADD VALUE IF NOT EXISTS 'cash_on_delivery';
ALTER TYPE public.payment_method_type ADD VALUE IF NOT EXISTS 'cash_point';
ALTER TYPE public.payment_method_type ADD VALUE IF NOT EXISTS 'crypto';
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname='payment_status' AND typnamespace='public'::regnamespace) THEN CREATE TYPE public.payment_status AS ENUM ('esperando_pago','comprobante_enviado','pagado','rechazado'); END IF; END $$;
ALTER TYPE public.payment_status ADD VALUE IF NOT EXISTS 'esperando_pago';
ALTER TYPE public.payment_status ADD VALUE IF NOT EXISTS 'comprobante_enviado';
ALTER TYPE public.payment_status ADD VALUE IF NOT EXISTS 'pagado';
ALTER TYPE public.payment_status ADD VALUE IF NOT EXISTS 'rechazado';

-- ---------- Limpieza de intentos anteriores ----------
-- Se borran las reglas previas de las tablas de la app para dejar exactamente las vigentes.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname IN ('public','private') LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END $$;
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig, n.nspname||'.'||p.proname AS nm FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('public','private') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')
      AND n.nspname||'.'||p.proname NOT IN ('private.enqueue_order_notification','private.enqueue_payment_notification','private.enqueue_quote_notification','private.guard_order_payment_fields','private.has_role','private.is_super_admin','private.orders_payment_autostatus','public.apply_product_move','public.category_descendants','public.next_working_slot','public.set_updated_at','public.undo_product_move','public.validate_quote_status','public.validate_quoter_price_source','public.verify_cron_secret') LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS '||r.sig||' CASCADE';
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION private.enqueue_order_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg public.notification_settings;
  ev text;
  tpl text;
  msg text;
  slot timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  SELECT * INTO cfg FROM public.notification_settings ORDER BY created_at LIMIT 1;
  IF cfg.id IS NULL OR cfg.is_enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  ev := NEW.status::text;
  IF COALESCE((cfg.events ->> ev)::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  tpl := COALESCE(cfg.templates ->> ev, 'Hola {{cliente}}, tu pedido cambió de estado a ' || ev || '.');
  msg := replace(replace(tpl, '{{cliente}}', COALESCE(NEW.customer_name, 'cliente')), '{{estado}}', ev);

  slot := public.next_working_slot(now(), cfg.working_days, cfg.work_start_hour, cfg.work_end_hour, cfg.timezone);

  INSERT INTO public.notifications_queue (order_id, customer_phone, message, event, status, scheduled_for)
  VALUES (NEW.id, COALESCE(NEW.customer_phone, ''), msg, ev, 'pending', slot);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.enqueue_payment_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg public.notification_settings;
  ev text;
  tpl text;
  msg text;
  slot timestamptz;
BEGIN
  IF NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status THEN
    RETURN NEW;
  END IF;

  ev := CASE NEW.payment_status::text
          WHEN 'comprobante_enviado' THEN 'comprobante_enviado'
          WHEN 'pagado' THEN 'pago_confirmado'
          WHEN 'rechazado' THEN 'pago_rechazado'
          ELSE NULL
        END;
  IF ev IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO cfg FROM public.notification_settings ORDER BY created_at LIMIT 1;
  IF cfg.id IS NULL OR cfg.is_enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF COALESCE((cfg.events ->> ev)::boolean, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  tpl := COALESCE(cfg.templates ->> ev,
    CASE ev
      WHEN 'comprobante_enviado' THEN 'Hola {{cliente}}, recibimos tu comprobante. Estamos verificando el pago.'
      WHEN 'pago_confirmado' THEN 'Hola {{cliente}}, confirmamos tu pago. ¡Empezamos a preparar tu pedido!'
      ELSE 'Hola {{cliente}}, no pudimos verificar tu comprobante. {{nota}}'
    END);
  msg := replace(tpl, '{{cliente}}', COALESCE(NEW.customer_name, 'cliente'));
  msg := replace(msg, '{{estado}}', ev);
  msg := replace(msg, '{{nota}}', COALESCE(NEW.payment_note, ''));

  slot := public.next_working_slot(now(), cfg.working_days, cfg.work_start_hour, cfg.work_end_hour, cfg.timezone);

  INSERT INTO public.notifications_queue (order_id, customer_phone, message, event, status, scheduled_for)
  VALUES (NEW.id, COALESCE(NEW.customer_phone, ''), msg, ev, 'pending', slot);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.enqueue_quote_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  cfg public.notification_settings;
  msg text;
  slot timestamptz;
BEGIN
  SELECT * INTO cfg FROM public.notification_settings ORDER BY created_at LIMIT 1;
  IF cfg.id IS NULL OR cfg.is_enabled IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  msg := 'Hola ' || COALESCE(NULLIF(NEW.customer_name, ''), 'cliente')
      || ', recibimos tu solicitud de cotización'
      || CASE WHEN COALESCE(NEW.service_name, '') <> '' THEN ' de ' || NEW.service_name ELSE '' END
      || '. Estimado en la web: $' || to_char(COALESCE(NEW.estimated_total_cop, 0), 'FM999,999,999')
      || ' COP. Te confirmamos el valor final muy pronto.';

  slot := public.next_working_slot(now(), cfg.working_days, cfg.work_start_hour, cfg.work_end_hour, cfg.timezone);

  INSERT INTO public.notifications_queue (customer_phone, message, event, status, scheduled_for)
  VALUES (COALESCE(NEW.customer_phone, ''), msg, 'cotizacion_nueva', 'pending', slot);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.guard_order_payment_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role'
     OR (auth.uid() IS NOT NULL AND private.is_super_admin(auth.uid()))
     OR (session_user IN ('postgres', 'supabase_admin') AND auth.uid() IS NULL AND COALESCE(auth.role(), '') = '') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.payment_status IS DISTINCT FROM 'esperando_pago'::public.payment_status
       OR NEW.payment_reference IS NOT NULL OR NEW.payment_reported_at IS NOT NULL
       OR NEW.payment_confirmed_at IS NOT NULL OR NEW.payment_note IS NOT NULL THEN
      RAISE EXCEPTION 'Solo el Super Admin puede gestionar pagos' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NEW.payment_status IS DISTINCT FROM OLD.payment_status
       OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
       OR NEW.payment_reported_at IS DISTINCT FROM OLD.payment_reported_at
       OR NEW.payment_confirmed_at IS DISTINCT FROM OLD.payment_confirmed_at
       OR NEW.payment_note IS DISTINCT FROM OLD.payment_note
       OR NEW.total_cop IS DISTINCT FROM OLD.total_cop
       OR NEW.payment_method_id IS DISTINCT FROM OLD.payment_method_id
       OR NEW.payment_method_name IS DISTINCT FROM OLD.payment_method_name
       OR NEW.public_token IS DISTINCT FROM OLD.public_token THEN
      RAISE EXCEPTION 'Solo el Super Admin puede gestionar pagos' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.has_role(_user_id uuid, _role app_role)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = _user_id
      AND ur.is_active
      AND (
        (_role = 'admin'::app_role AND ur.role = 'super_admin')
        OR (_role = 'staff'::app_role AND ur.role IN ('empleado','super_admin'))
      )
  );
$function$;

CREATE OR REPLACE FUNCTION private.is_super_admin(_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = _user_id AND ur.is_active AND ur.role = 'super_admin'
  );
$function$;

CREATE OR REPLACE FUNCTION private.orders_payment_autostatus()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.payment_status = 'pagado' AND (TG_OP = 'INSERT' OR OLD.payment_status IS DISTINCT FROM 'pagado') THEN
    IF NEW.payment_confirmed_at IS NULL THEN
      NEW.payment_confirmed_at := now();
    END IF;
    IF NEW.status = 'pendiente' THEN
      NEW.status := 'empacando';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.apply_product_move(_changes jsonb, _label text, _insert jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE c jsonb; r public.products; b jsonb := '[]'; a jsonb := '[]'; h uuid; new_id uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT private.is_super_admin(auth.uid()) THEN RAISE EXCEPTION 'No autorizado'; END IF;
 IF jsonb_typeof(_changes) <> 'array' OR jsonb_array_length(_changes) < 1 OR jsonb_array_length(_changes) > 2000 THEN RAISE EXCEPTION 'Movimiento inválido'; END IF;
 IF (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(_changes) x) <> jsonb_array_length(_changes) THEN RAISE EXCEPTION 'Identidad repetida'; END IF;
 PERFORM id FROM public.products WHERE id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(_changes) x) ORDER BY id FOR UPDATE;
 FOR c IN SELECT value FROM jsonb_array_elements(_changes) LOOP
  SELECT * INTO r FROM public.products WHERE id = (c->>'id')::uuid;
  IF NOT FOUND OR r.updated_at IS DISTINCT FROM (c->>'updated_at')::timestamptz THEN RAISE EXCEPTION 'El producto cambió; actualiza la lista antes de moverlo'; END IF;
  IF c ? 'variants' AND jsonb_typeof(c->'variants') <> 'array' THEN RAISE EXCEPTION 'Variantes inválidas'; END IF;
  IF c ? 'variants' AND EXISTS (SELECT 1 FROM jsonb_array_elements(c->'variants') v WHERE v ? 'variants' OR coalesce(v->>'id','') = '') THEN RAISE EXCEPTION 'No se permiten subvariantes ni identidades vacías'; END IF;
  IF c ? 'variants' AND (SELECT count(DISTINCT v->>'id') FROM jsonb_array_elements(c->'variants') v) <> jsonb_array_length(c->'variants') THEN RAISE EXCEPTION 'Identidad de variante repetida'; END IF;
  b := b || jsonb_build_array(to_jsonb(r));
  UPDATE public.products SET variants = CASE WHEN c ? 'variants' THEN c->'variants' ELSE variants END, sort_order = CASE WHEN c ? 'sort_order' THEN (c->>'sort_order')::int ELSE sort_order END, active = CASE WHEN c ? 'active' THEN (c->>'active')::boolean ELSE active END, absorbed_by = CASE WHEN c ? 'absorbed_by' THEN (c->>'absorbed_by')::uuid ELSE absorbed_by END WHERE id = r.id RETURNING * INTO r;
  a := a || jsonb_build_array(to_jsonb(r));
 END LOOP;
 IF _insert IS NOT NULL THEN
  new_id := gen_random_uuid();
  INSERT INTO public.products SELECT (jsonb_populate_record(NULL::public.products, jsonb_build_object('id', new_id, 'created_at', now(), 'updated_at', now(), 'sort_order', 0, 'absorbed_by', NULL) || (_insert - 'id' - 'created_at' - 'updated_at' - 'absorbed_by'))).* RETURNING * INTO r;
  a := a || jsonb_build_array(to_jsonb(r));
 END IF;
 INSERT INTO public.product_move_history(user_id,label,before_rows,after_rows) VALUES(auth.uid(),left(_label,120),b,a) RETURNING id INTO h;
 RETURN h;
END $function$;

CREATE OR REPLACE FUNCTION public.category_descendants(_slug text)
 RETURNS TABLE(id uuid, slug text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH RECURSIVE tree AS (
    SELECT c.id, c.slug FROM public.categories c WHERE c.slug = _slug
    UNION ALL
    SELECT c.id, c.slug FROM public.categories c JOIN tree t ON c.parent_id = t.id
  )
  SELECT id, slug FROM tree;
$function$;

CREATE OR REPLACE FUNCTION public.next_working_slot(_from timestamp with time zone, _days smallint[], _start_hour smallint, _end_hour smallint, _tz text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  local_ts timestamp;
  dow smallint;
  i int := 0;
BEGIN
  local_ts := (_from AT TIME ZONE _tz);
  LOOP
    dow := EXTRACT(ISODOW FROM local_ts)::smallint;
    IF dow = ANY(_days) THEN
      IF EXTRACT(HOUR FROM local_ts) < _start_hour THEN
        local_ts := date_trunc('day', local_ts) + make_interval(hours => _start_hour);
        EXIT;
      ELSIF EXTRACT(HOUR FROM local_ts) < _end_hour THEN
        EXIT;
      END IF;
    END IF;
    local_ts := date_trunc('day', local_ts) + interval '1 day' + make_interval(hours => _start_hour);
    i := i + 1;
    EXIT WHEN i > 14;
  END LOOP;
  RETURN local_ts AT TIME ZONE _tz;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$function$;

CREATE OR REPLACE FUNCTION public.undo_product_move(_history_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE h public.product_move_history; c jsonb; old jsonb; r public.products;
BEGIN
 IF auth.uid() IS NULL OR NOT private.is_super_admin(auth.uid()) THEN RAISE EXCEPTION 'No autorizado'; END IF;
 SELECT * INTO h FROM public.product_move_history WHERE id = _history_id AND user_id = auth.uid() AND NOT undone FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Movimiento no disponible'; END IF;
 PERFORM id FROM public.products WHERE id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(h.after_rows) x) ORDER BY id FOR UPDATE;
 FOR c IN SELECT value FROM jsonb_array_elements(h.after_rows) LOOP
  SELECT * INTO r FROM public.products WHERE id = (c->>'id')::uuid;
  IF NOT FOUND OR r.updated_at IS DISTINCT FROM (c->>'updated_at')::timestamptz THEN RAISE EXCEPTION 'Hay cambios posteriores; deshacer los sobrescribiría'; END IF;
 END LOOP;
 FOR c IN SELECT value FROM jsonb_array_elements(h.after_rows) LOOP
  SELECT value INTO old FROM jsonb_array_elements(h.before_rows) WHERE value->>'id' = c->>'id';
  IF old IS NULL THEN
   UPDATE public.products SET active=false, absorbed_by=(h.before_rows->0->>'id')::uuid WHERE id=(c->>'id')::uuid;
  ELSE
   UPDATE public.products SET variants=old->'variants', sort_order=(old->>'sort_order')::int, active=(old->>'active')::boolean, absorbed_by=(old->>'absorbed_by')::uuid WHERE id=(c->>'id')::uuid;
  END IF;
 END LOOP;
 UPDATE public.product_move_history SET undone=true WHERE id=h.id;
 -- Refresh earlier snapshots only for rows restored exactly to their preceding state.
 UPDATE public.product_move_history prev SET after_rows=(SELECT jsonb_agg(CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(h.before_rows) o WHERE o->>'id'=x->>'id' AND (o-'updated_at')=(x-'updated_at')) THEN jsonb_set(x,'{updated_at}',to_jsonb(p.updated_at)) ELSE x END) FROM jsonb_array_elements(prev.after_rows) x LEFT JOIN public.products p ON p.id=(x->>'id')::uuid) WHERE prev.user_id=auth.uid() AND NOT prev.undone AND prev.created_at<h.created_at;
END $function$;

CREATE OR REPLACE FUNCTION public.validate_quote_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status IS NULL OR NEW.status = '' THEN
    NEW.status := 'nueva';
  END IF;
  IF NEW.status NOT IN ('nueva','cotizada','aprobada','rechazada') THEN
    RAISE EXCEPTION 'Estado de cotización no válido: %', NEW.status;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_quoter_price_source()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ BEGIN IF NEW.price_source IS NULL OR NEW.price_source='' THEN NEW.price_source:='fixed'; END IF; IF NEW.price_source !~ '^[a-z][a-z0-9_]{0,79}$' THEN RAISE EXCEPTION 'Origen de precio no válido'; END IF; RETURN NEW; END; $function$;

CREATE OR REPLACE FUNCTION public.verify_cron_secret(_secret text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'private', 'public'
AS $function$
  select exists (select 1 from private.cron_secret where secret = _secret)
$function$;

-- ---------- Tablas ----------
CREATE TABLE IF NOT EXISTS private.cron_secret (
  "id" boolean DEFAULT true NOT NULL,
  "secret" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE private.cron_secret ADD COLUMN IF NOT EXISTS "id" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='private.cron_secret'::regclass AND attname='id') <> 'boolean' THEN ALTER TABLE private.cron_secret ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE private.cron_secret ALTER COLUMN "id" TYPE boolean USING "id"::text::boolean; END IF; END $$;
ALTER TABLE private.cron_secret ALTER COLUMN "id" SET DEFAULT true;
ALTER TABLE private.cron_secret ADD COLUMN IF NOT EXISTS "secret" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='private.cron_secret'::regclass AND attname='secret') <> 'text' THEN ALTER TABLE private.cron_secret ALTER COLUMN "secret" DROP DEFAULT; ALTER TABLE private.cron_secret ALTER COLUMN "secret" TYPE text USING "secret"::text::text; END IF; END $$;
ALTER TABLE private.cron_secret ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='private.cron_secret'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE private.cron_secret ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE private.cron_secret ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE private.cron_secret ALTER COLUMN "created_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.admin_settings (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "sidebar_order" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "quoting_vars" jsonb DEFAULT '{"fdm_gram_cost": 80, "resin_ml_cost": 150, "default_margin": 1.5, "labor_hour_rate": 15000, "machine_hour_rate": 2000, "failure_rate_percentage": 15}'::jsonb NOT NULL
);
ALTER TABLE public.admin_settings ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.admin_settings'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.admin_settings ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.admin_settings ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.admin_settings ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.admin_settings ADD COLUMN IF NOT EXISTS "sidebar_order" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.admin_settings'::regclass AND attname='sidebar_order') <> 'jsonb' THEN ALTER TABLE public.admin_settings ALTER COLUMN "sidebar_order" DROP DEFAULT; ALTER TABLE public.admin_settings ALTER COLUMN "sidebar_order" TYPE jsonb USING "sidebar_order"::text::jsonb; END IF; END $$;
ALTER TABLE public.admin_settings ALTER COLUMN "sidebar_order" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.admin_settings ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.admin_settings'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.admin_settings ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.admin_settings ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.admin_settings ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.admin_settings ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.admin_settings'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.admin_settings ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.admin_settings ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.admin_settings ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.admin_settings ADD COLUMN IF NOT EXISTS "quoting_vars" jsonb DEFAULT '{"fdm_gram_cost": 80, "resin_ml_cost": 150, "default_margin": 1.5, "labor_hour_rate": 15000, "machine_hour_rate": 2000, "failure_rate_percentage": 15}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.admin_settings'::regclass AND attname='quoting_vars') <> 'jsonb' THEN ALTER TABLE public.admin_settings ALTER COLUMN "quoting_vars" DROP DEFAULT; ALTER TABLE public.admin_settings ALTER COLUMN "quoting_vars" TYPE jsonb USING "quoting_vars"::text::jsonb; END IF; END $$;
ALTER TABLE public.admin_settings ALTER COLUMN "quoting_vars" SET DEFAULT '{"fdm_gram_cost": 80, "resin_ml_cost": 150, "default_margin": 1.5, "labor_hour_rate": 15000, "machine_hour_rate": 2000, "failure_rate_percentage": 15}'::jsonb;

CREATE TABLE IF NOT EXISTS public.attribute_values (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "attribute_id" uuid NOT NULL,
  "slug" text NOT NULL,
  "label" text NOT NULL,
  "color_hex" text,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.attribute_values ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.attribute_values ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "attribute_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='attribute_id') <> 'uuid' THEN ALTER TABLE public.attribute_values ALTER COLUMN "attribute_id" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "attribute_id" TYPE uuid USING "attribute_id"::text::uuid; END IF; END $$;
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.attribute_values ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "label" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='label') <> 'text' THEN ALTER TABLE public.attribute_values ALTER COLUMN "label" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "label" TYPE text USING "label"::text::text; END IF; END $$;
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "color_hex" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='color_hex') <> 'text' THEN ALTER TABLE public.attribute_values ALTER COLUMN "color_hex" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "color_hex" TYPE text USING "color_hex"::text::text; END IF; END $$;
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.attribute_values ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.attribute_values ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.attribute_values ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attribute_values'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.attribute_values ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.attribute_values ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.attribute_values ALTER COLUMN "created_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.attributes (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "input_type" text DEFAULT 'select'::text NOT NULL,
  "is_filterable" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.attributes ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.attributes ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.attributes ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.attributes ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "input_type" text DEFAULT 'select'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='input_type') <> 'text' THEN ALTER TABLE public.attributes ALTER COLUMN "input_type" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "input_type" TYPE text USING "input_type"::text::text; END IF; END $$;
ALTER TABLE public.attributes ALTER COLUMN "input_type" SET DEFAULT 'select'::text;
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "is_filterable" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='is_filterable') <> 'boolean' THEN ALTER TABLE public.attributes ALTER COLUMN "is_filterable" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "is_filterable" TYPE boolean USING "is_filterable"::text::boolean; END IF; END $$;
ALTER TABLE public.attributes ALTER COLUMN "is_filterable" SET DEFAULT true;
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.attributes ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.attributes ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.attributes ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.attributes ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.attributes ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.attributes'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.attributes ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.attributes ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.attributes ALTER COLUMN "updated_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.brands (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "slug" text,
  "logo_url" text,
  "is_active" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL
);
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.brands ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.brands ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.brands ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.brands ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.brands ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "slug" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.brands ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "logo_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='logo_url') <> 'text' THEN ALTER TABLE public.brands ALTER COLUMN "logo_url" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "logo_url" TYPE text USING "logo_url"::text::text; END IF; END $$;
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.brands ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.brands ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.brands'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.brands ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.brands ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.brands ALTER COLUMN "sort_order" SET DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.categories (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "parent_id" uuid,
  "is_active" boolean DEFAULT true NOT NULL,
  "image_url" text
);
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.categories ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.categories ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.categories ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.categories ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.categories ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.categories ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.categories ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.categories ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "parent_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='parent_id') <> 'uuid' THEN ALTER TABLE public.categories ALTER COLUMN "parent_id" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "parent_id" TYPE uuid USING "parent_id"::text::uuid; END IF; END $$;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.categories ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.categories ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS "image_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.categories'::regclass AND attname='image_url') <> 'text' THEN ALTER TABLE public.categories ALTER COLUMN "image_url" DROP DEFAULT; ALTER TABLE public.categories ALTER COLUMN "image_url" TYPE text USING "image_url"::text::text; END IF; END $$;

CREATE TABLE IF NOT EXISTS public.category_attributes (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "category_id" uuid NOT NULL,
  "attribute_id" uuid NOT NULL,
  "is_required" boolean DEFAULT false NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL
);
ALTER TABLE public.category_attributes ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.category_attributes'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.category_attributes ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.category_attributes ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.category_attributes ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.category_attributes ADD COLUMN IF NOT EXISTS "category_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.category_attributes'::regclass AND attname='category_id') <> 'uuid' THEN ALTER TABLE public.category_attributes ALTER COLUMN "category_id" DROP DEFAULT; ALTER TABLE public.category_attributes ALTER COLUMN "category_id" TYPE uuid USING "category_id"::text::uuid; END IF; END $$;
ALTER TABLE public.category_attributes ADD COLUMN IF NOT EXISTS "attribute_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.category_attributes'::regclass AND attname='attribute_id') <> 'uuid' THEN ALTER TABLE public.category_attributes ALTER COLUMN "attribute_id" DROP DEFAULT; ALTER TABLE public.category_attributes ALTER COLUMN "attribute_id" TYPE uuid USING "attribute_id"::text::uuid; END IF; END $$;
ALTER TABLE public.category_attributes ADD COLUMN IF NOT EXISTS "is_required" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.category_attributes'::regclass AND attname='is_required') <> 'boolean' THEN ALTER TABLE public.category_attributes ALTER COLUMN "is_required" DROP DEFAULT; ALTER TABLE public.category_attributes ALTER COLUMN "is_required" TYPE boolean USING "is_required"::text::boolean; END IF; END $$;
ALTER TABLE public.category_attributes ALTER COLUMN "is_required" SET DEFAULT false;
ALTER TABLE public.category_attributes ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.category_attributes'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.category_attributes ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.category_attributes ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.category_attributes ALTER COLUMN "sort_order" SET DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.hero_carousel (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "media_url" text NOT NULL,
  "media_type" text DEFAULT 'image'::text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "duration_ms" integer DEFAULT 5000 NOT NULL,
  "action_url" text
);
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "media_url" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='media_url') <> 'text' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "media_url" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "media_url" TYPE text USING "media_url"::text::text; END IF; END $$;
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "media_type" text DEFAULT 'image'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='media_type') <> 'text' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "media_type" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "media_type" TYPE text USING "media_type"::text::text; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "media_type" SET DEFAULT 'image'::text;
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "display_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='display_order') <> 'integer' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "display_order" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "display_order" TYPE integer USING "display_order"::text::integer; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "display_order" SET DEFAULT 0;
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "duration_ms" integer DEFAULT 5000 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='duration_ms') <> 'integer' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "duration_ms" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "duration_ms" TYPE integer USING "duration_ms"::text::integer; END IF; END $$;
ALTER TABLE public.hero_carousel ALTER COLUMN "duration_ms" SET DEFAULT 5000;
ALTER TABLE public.hero_carousel ADD COLUMN IF NOT EXISTS "action_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.hero_carousel'::regclass AND attname='action_url') <> 'text' THEN ALTER TABLE public.hero_carousel ALTER COLUMN "action_url" DROP DEFAULT; ALTER TABLE public.hero_carousel ALTER COLUMN "action_url" TYPE text USING "action_url"::text::text; END IF; END $$;

CREATE TABLE IF NOT EXISTS public.integration_secrets (
  "key" text NOT NULL,
  "value" text DEFAULT ''::text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.integration_secrets ADD COLUMN IF NOT EXISTS "key" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.integration_secrets'::regclass AND attname='key') <> 'text' THEN ALTER TABLE public.integration_secrets ALTER COLUMN "key" DROP DEFAULT; ALTER TABLE public.integration_secrets ALTER COLUMN "key" TYPE text USING "key"::text::text; END IF; END $$;
ALTER TABLE public.integration_secrets ADD COLUMN IF NOT EXISTS "value" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.integration_secrets'::regclass AND attname='value') <> 'text' THEN ALTER TABLE public.integration_secrets ALTER COLUMN "value" DROP DEFAULT; ALTER TABLE public.integration_secrets ALTER COLUMN "value" TYPE text USING "value"::text::text; END IF; END $$;
ALTER TABLE public.integration_secrets ALTER COLUMN "value" SET DEFAULT ''::text;
ALTER TABLE public.integration_secrets ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.integration_secrets'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.integration_secrets ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.integration_secrets ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.integration_secrets ALTER COLUMN "updated_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.knowledge_base (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "category" text DEFAULT 'all'::text NOT NULL,
  "title" text NOT NULL,
  "content" text DEFAULT ''::text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.knowledge_base ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'all'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='category') <> 'text' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "category" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "category" TYPE text USING "category"::text::text; END IF; END $$;
ALTER TABLE public.knowledge_base ALTER COLUMN "category" SET DEFAULT 'all'::text;
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "title" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='title') <> 'text' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "title" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "title" TYPE text USING "title"::text::text; END IF; END $$;
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "content" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='content') <> 'text' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "content" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "content" TYPE text USING "content"::text::text; END IF; END $$;
ALTER TABLE public.knowledge_base ALTER COLUMN "content" SET DEFAULT ''::text;
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.knowledge_base ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.knowledge_base ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.knowledge_base ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.knowledge_base'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.knowledge_base ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.knowledge_base ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.knowledge_base ALTER COLUMN "updated_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.llm_providers (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "base_url" text NOT NULL,
  "model" text NOT NULL,
  "api_key" text,
  "priority" integer DEFAULT 1 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "temperature" numeric DEFAULT 0.2 NOT NULL,
  "system_prompt" text,
  "max_tokens" integer
);
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.llm_providers ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.llm_providers ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.llm_providers ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "base_url" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='base_url') <> 'text' THEN ALTER TABLE public.llm_providers ALTER COLUMN "base_url" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "base_url" TYPE text USING "base_url"::text::text; END IF; END $$;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "model" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='model') <> 'text' THEN ALTER TABLE public.llm_providers ALTER COLUMN "model" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "model" TYPE text USING "model"::text::text; END IF; END $$;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "api_key" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='api_key') <> 'text' THEN ALTER TABLE public.llm_providers ALTER COLUMN "api_key" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "api_key" TYPE text USING "api_key"::text::text; END IF; END $$;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "priority" integer DEFAULT 1 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='priority') <> 'integer' THEN ALTER TABLE public.llm_providers ALTER COLUMN "priority" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "priority" TYPE integer USING "priority"::text::integer; END IF; END $$;
ALTER TABLE public.llm_providers ALTER COLUMN "priority" SET DEFAULT 1;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.llm_providers ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.llm_providers ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.llm_providers ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.llm_providers ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.llm_providers ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.llm_providers ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "temperature" numeric DEFAULT 0.2 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='temperature') <> 'numeric' THEN ALTER TABLE public.llm_providers ALTER COLUMN "temperature" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "temperature" TYPE numeric USING "temperature"::text::numeric; END IF; END $$;
ALTER TABLE public.llm_providers ALTER COLUMN "temperature" SET DEFAULT 0.2;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "system_prompt" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='system_prompt') <> 'text' THEN ALTER TABLE public.llm_providers ALTER COLUMN "system_prompt" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "system_prompt" TYPE text USING "system_prompt"::text::text; END IF; END $$;
ALTER TABLE public.llm_providers ADD COLUMN IF NOT EXISTS "max_tokens" integer;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.llm_providers'::regclass AND attname='max_tokens') <> 'integer' THEN ALTER TABLE public.llm_providers ALTER COLUMN "max_tokens" DROP DEFAULT; ALTER TABLE public.llm_providers ALTER COLUMN "max_tokens" TYPE integer USING "max_tokens"::text::integer; END IF; END $$;

CREATE TABLE IF NOT EXISTS public.menu_items (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "parent_id" uuid,
  "label" text NOT NULL,
  "slug" text NOT NULL,
  "link_type" text,
  "link_value" text,
  "display_order" integer DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "target_kind" text,
  "category_id" uuid,
  "brand_id" uuid,
  "attribute_value_id" uuid,
  "service_anchor" text,
  "custom_url" text,
  "site_page" text
);
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.menu_items ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.menu_items ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "parent_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='parent_id') <> 'uuid' THEN ALTER TABLE public.menu_items ALTER COLUMN "parent_id" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "parent_id" TYPE uuid USING "parent_id"::text::uuid; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "label" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='label') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "label" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "label" TYPE text USING "label"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "link_type" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='link_type') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "link_type" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "link_type" TYPE text USING "link_type"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "link_value" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='link_value') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "link_value" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "link_value" TYPE text USING "link_value"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "display_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='display_order') <> 'integer' THEN ALTER TABLE public.menu_items ALTER COLUMN "display_order" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "display_order" TYPE integer USING "display_order"::text::integer; END IF; END $$;
ALTER TABLE public.menu_items ALTER COLUMN "display_order" SET DEFAULT 0;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.menu_items ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.menu_items ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.menu_items ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.menu_items ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "target_kind" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='target_kind') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "target_kind" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "target_kind" TYPE text USING "target_kind"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "category_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='category_id') <> 'uuid' THEN ALTER TABLE public.menu_items ALTER COLUMN "category_id" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "category_id" TYPE uuid USING "category_id"::text::uuid; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "brand_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='brand_id') <> 'uuid' THEN ALTER TABLE public.menu_items ALTER COLUMN "brand_id" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "brand_id" TYPE uuid USING "brand_id"::text::uuid; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "attribute_value_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='attribute_value_id') <> 'uuid' THEN ALTER TABLE public.menu_items ALTER COLUMN "attribute_value_id" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "attribute_value_id" TYPE uuid USING "attribute_value_id"::text::uuid; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "service_anchor" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='service_anchor') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "service_anchor" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "service_anchor" TYPE text USING "service_anchor"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "custom_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='custom_url') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "custom_url" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "custom_url" TYPE text USING "custom_url"::text::text; END IF; END $$;
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS "site_page" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.menu_items'::regclass AND attname='site_page') <> 'text' THEN ALTER TABLE public.menu_items ALTER COLUMN "site_page" DROP DEFAULT; ALTER TABLE public.menu_items ALTER COLUMN "site_page" TYPE text USING "site_page"::text::text; END IF; END $$;

CREATE TABLE IF NOT EXISTS public.message_templates (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "title" text NOT NULL,
  "platform" text DEFAULT 'both'::text NOT NULL,
  "target_audience" text DEFAULT 'client'::text NOT NULL,
  "trigger_type" text DEFAULT 'custom'::text NOT NULL,
  "product_id" uuid,
  "message_text" text NOT NULL,
  "include_image" boolean DEFAULT false NOT NULL,
  "ask_for_file" boolean DEFAULT false NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  "updated_at" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.message_templates ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "title" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='title') <> 'text' THEN ALTER TABLE public.message_templates ALTER COLUMN "title" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "title" TYPE text USING "title"::text::text; END IF; END $$;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "platform" text DEFAULT 'both'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='platform') <> 'text' THEN ALTER TABLE public.message_templates ALTER COLUMN "platform" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "platform" TYPE text USING "platform"::text::text; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "platform" SET DEFAULT 'both'::text;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "target_audience" text DEFAULT 'client'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='target_audience') <> 'text' THEN ALTER TABLE public.message_templates ALTER COLUMN "target_audience" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "target_audience" TYPE text USING "target_audience"::text::text; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "target_audience" SET DEFAULT 'client'::text;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "trigger_type" text DEFAULT 'custom'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='trigger_type') <> 'text' THEN ALTER TABLE public.message_templates ALTER COLUMN "trigger_type" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "trigger_type" TYPE text USING "trigger_type"::text::text; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "trigger_type" SET DEFAULT 'custom'::text;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "product_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='product_id') <> 'uuid' THEN ALTER TABLE public.message_templates ALTER COLUMN "product_id" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "product_id" TYPE uuid USING "product_id"::text::uuid; END IF; END $$;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "message_text" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='message_text') <> 'text' THEN ALTER TABLE public.message_templates ALTER COLUMN "message_text" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "message_text" TYPE text USING "message_text"::text::text; END IF; END $$;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "include_image" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='include_image') <> 'boolean' THEN ALTER TABLE public.message_templates ALTER COLUMN "include_image" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "include_image" TYPE boolean USING "include_image"::text::boolean; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "include_image" SET DEFAULT false;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "ask_for_file" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='ask_for_file') <> 'boolean' THEN ALTER TABLE public.message_templates ALTER COLUMN "ask_for_file" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "ask_for_file" TYPE boolean USING "ask_for_file"::text::boolean; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "ask_for_file" SET DEFAULT false;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.message_templates ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.message_templates ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "created_at" SET DEFAULT timezone('utc'::text, now());
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.message_templates'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.message_templates ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.message_templates ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.message_templates ALTER COLUMN "updated_at" SET DEFAULT timezone('utc'::text, now());

CREATE TABLE IF NOT EXISTS public.messaging_settings (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "whatsapp_phone" text DEFAULT ''::text NOT NULL,
  "telegram_username_or_group" text DEFAULT ''::text NOT NULL,
  "business_hours_start" integer DEFAULT 9 NOT NULL,
  "business_hours_end" integer DEFAULT 18 NOT NULL,
  "is_hours_active" boolean DEFAULT false NOT NULL,
  "updated_at" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "whatsapp_phone" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='whatsapp_phone') <> 'text' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "whatsapp_phone" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "whatsapp_phone" TYPE text USING "whatsapp_phone"::text::text; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "whatsapp_phone" SET DEFAULT ''::text;
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "telegram_username_or_group" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='telegram_username_or_group') <> 'text' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "telegram_username_or_group" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "telegram_username_or_group" TYPE text USING "telegram_username_or_group"::text::text; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "telegram_username_or_group" SET DEFAULT ''::text;
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "business_hours_start" integer DEFAULT 9 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='business_hours_start') <> 'integer' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "business_hours_start" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "business_hours_start" TYPE integer USING "business_hours_start"::text::integer; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "business_hours_start" SET DEFAULT 9;
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "business_hours_end" integer DEFAULT 18 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='business_hours_end') <> 'integer' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "business_hours_end" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "business_hours_end" TYPE integer USING "business_hours_end"::text::integer; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "business_hours_end" SET DEFAULT 18;
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "is_hours_active" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='is_hours_active') <> 'boolean' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "is_hours_active" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "is_hours_active" TYPE boolean USING "is_hours_active"::text::boolean; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "is_hours_active" SET DEFAULT false;
ALTER TABLE public.messaging_settings ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.messaging_settings'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.messaging_settings ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.messaging_settings ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.messaging_settings ALTER COLUMN "updated_at" SET DEFAULT timezone('utc'::text, now());

CREATE TABLE IF NOT EXISTS public.notification_settings (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "is_enabled" boolean DEFAULT true NOT NULL,
  "working_days" smallint[] DEFAULT '{1,2,3,4,5}'::smallint[] NOT NULL,
  "work_start_hour" smallint DEFAULT 8 NOT NULL,
  "work_end_hour" smallint DEFAULT 18 NOT NULL,
  "timezone" text DEFAULT 'America/Bogota'::text NOT NULL,
  "events" jsonb DEFAULT '{"enviado": true, "cancelado": false, "empacando": true, "entregado": false, "pendiente": true, "pago_rechazado": true, "pago_confirmado": true, "comprobante_enviado": true}'::jsonb NOT NULL,
  "templates" jsonb DEFAULT '{"enviado": "¡Hola {{cliente}}! Tu pedido fue enviado. Gracias por confiar en Will Design 3D.", "cancelado": "Hola {{cliente}}, tu pedido fue cancelado. Escríbenos si necesitas ayuda.", "empacando": "¡Hola {{cliente}}! Tu pedido ya está en impresión/empaque en Will Design 3D.", "entregado": "¡Hola {{cliente}}! Tu pedido fue entregado. ¡Gracias!", "pendiente": "¡Hola {{cliente}}! Recibimos tu pedido en Will Design 3D 🐾 Te avisamos cuando entre a impresión."}'::jsonb NOT NULL,
  "whatsapp_api_url" text DEFAULT ''::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.notification_settings ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "is_enabled" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='is_enabled') <> 'boolean' THEN ALTER TABLE public.notification_settings ALTER COLUMN "is_enabled" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "is_enabled" TYPE boolean USING "is_enabled"::text::boolean; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "is_enabled" SET DEFAULT true;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "working_days" smallint[] DEFAULT '{1,2,3,4,5}'::smallint[] NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='working_days') <> 'smallint[]' THEN ALTER TABLE public.notification_settings ALTER COLUMN "working_days" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "working_days" TYPE smallint[] USING "working_days"::text::smallint[]; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "working_days" SET DEFAULT '{1,2,3,4,5}'::smallint[];
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "work_start_hour" smallint DEFAULT 8 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='work_start_hour') <> 'smallint' THEN ALTER TABLE public.notification_settings ALTER COLUMN "work_start_hour" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "work_start_hour" TYPE smallint USING "work_start_hour"::text::smallint; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "work_start_hour" SET DEFAULT 8;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "work_end_hour" smallint DEFAULT 18 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='work_end_hour') <> 'smallint' THEN ALTER TABLE public.notification_settings ALTER COLUMN "work_end_hour" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "work_end_hour" TYPE smallint USING "work_end_hour"::text::smallint; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "work_end_hour" SET DEFAULT 18;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "timezone" text DEFAULT 'America/Bogota'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='timezone') <> 'text' THEN ALTER TABLE public.notification_settings ALTER COLUMN "timezone" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "timezone" TYPE text USING "timezone"::text::text; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "timezone" SET DEFAULT 'America/Bogota'::text;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "events" jsonb DEFAULT '{"enviado": true, "cancelado": false, "empacando": true, "entregado": false, "pendiente": true, "pago_rechazado": true, "pago_confirmado": true, "comprobante_enviado": true}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='events') <> 'jsonb' THEN ALTER TABLE public.notification_settings ALTER COLUMN "events" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "events" TYPE jsonb USING "events"::text::jsonb; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "events" SET DEFAULT '{"enviado": true, "cancelado": false, "empacando": true, "entregado": false, "pendiente": true, "pago_rechazado": true, "pago_confirmado": true, "comprobante_enviado": true}'::jsonb;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "templates" jsonb DEFAULT '{"enviado": "¡Hola {{cliente}}! Tu pedido fue enviado. Gracias por confiar en Will Design 3D.", "cancelado": "Hola {{cliente}}, tu pedido fue cancelado. Escríbenos si necesitas ayuda.", "empacando": "¡Hola {{cliente}}! Tu pedido ya está en impresión/empaque en Will Design 3D.", "entregado": "¡Hola {{cliente}}! Tu pedido fue entregado. ¡Gracias!", "pendiente": "¡Hola {{cliente}}! Recibimos tu pedido en Will Design 3D 🐾 Te avisamos cuando entre a impresión."}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='templates') <> 'jsonb' THEN ALTER TABLE public.notification_settings ALTER COLUMN "templates" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "templates" TYPE jsonb USING "templates"::text::jsonb; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "templates" SET DEFAULT '{"enviado": "¡Hola {{cliente}}! Tu pedido fue enviado. Gracias por confiar en Will Design 3D.", "cancelado": "Hola {{cliente}}, tu pedido fue cancelado. Escríbenos si necesitas ayuda.", "empacando": "¡Hola {{cliente}}! Tu pedido ya está en impresión/empaque en Will Design 3D.", "entregado": "¡Hola {{cliente}}! Tu pedido fue entregado. ¡Gracias!", "pendiente": "¡Hola {{cliente}}! Recibimos tu pedido en Will Design 3D 🐾 Te avisamos cuando entre a impresión."}'::jsonb;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "whatsapp_api_url" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='whatsapp_api_url') <> 'text' THEN ALTER TABLE public.notification_settings ALTER COLUMN "whatsapp_api_url" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "whatsapp_api_url" TYPE text USING "whatsapp_api_url"::text::text; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "whatsapp_api_url" SET DEFAULT ''::text;
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.notification_settings ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.notification_settings ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notification_settings'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.notification_settings ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.notification_settings ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.notification_settings ALTER COLUMN "updated_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.notifications_queue (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "order_id" uuid,
  "customer_phone" text DEFAULT ''::text NOT NULL,
  "message" text DEFAULT ''::text NOT NULL,
  "event" text DEFAULT ''::text NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "scheduled_for" timestamp with time zone DEFAULT now() NOT NULL,
  "sent_at" timestamp with time zone,
  "error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "order_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='order_id') <> 'uuid' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "order_id" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "order_id" TYPE uuid USING "order_id"::text::uuid; END IF; END $$;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "customer_phone" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='customer_phone') <> 'text' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "customer_phone" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "customer_phone" TYPE text USING "customer_phone"::text::text; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "customer_phone" SET DEFAULT ''::text;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "message" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='message') <> 'text' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "message" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "message" TYPE text USING "message"::text::text; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "message" SET DEFAULT ''::text;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "event" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='event') <> 'text' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "event" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "event" TYPE text USING "event"::text::text; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "event" SET DEFAULT ''::text;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='status') <> 'text' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "status" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "status" TYPE text USING "status"::text::text; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "status" SET DEFAULT 'pending'::text;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "scheduled_for" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='scheduled_for') <> 'timestamp with time zone' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "scheduled_for" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "scheduled_for" TYPE timestamp with time zone USING "scheduled_for"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "scheduled_for" SET DEFAULT now();
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "sent_at" timestamp with time zone;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='sent_at') <> 'timestamp with time zone' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "sent_at" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "sent_at" TYPE timestamp with time zone USING "sent_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "error" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='error') <> 'text' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "error" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "error" TYPE text USING "error"::text::text; END IF; END $$;
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.notifications_queue ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.notifications_queue'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.notifications_queue ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.notifications_queue ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.notifications_queue ALTER COLUMN "updated_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.order_items (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "order_id" uuid NOT NULL,
  "product_id" uuid,
  "product_name" text NOT NULL,
  "quantity" integer DEFAULT 1 NOT NULL,
  "unit_price_cop" integer DEFAULT 0 NOT NULL
);
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.order_items'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.order_items ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.order_items ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.order_items ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS "order_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.order_items'::regclass AND attname='order_id') <> 'uuid' THEN ALTER TABLE public.order_items ALTER COLUMN "order_id" DROP DEFAULT; ALTER TABLE public.order_items ALTER COLUMN "order_id" TYPE uuid USING "order_id"::text::uuid; END IF; END $$;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS "product_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.order_items'::regclass AND attname='product_id') <> 'uuid' THEN ALTER TABLE public.order_items ALTER COLUMN "product_id" DROP DEFAULT; ALTER TABLE public.order_items ALTER COLUMN "product_id" TYPE uuid USING "product_id"::text::uuid; END IF; END $$;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS "product_name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.order_items'::regclass AND attname='product_name') <> 'text' THEN ALTER TABLE public.order_items ALTER COLUMN "product_name" DROP DEFAULT; ALTER TABLE public.order_items ALTER COLUMN "product_name" TYPE text USING "product_name"::text::text; END IF; END $$;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS "quantity" integer DEFAULT 1 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.order_items'::regclass AND attname='quantity') <> 'integer' THEN ALTER TABLE public.order_items ALTER COLUMN "quantity" DROP DEFAULT; ALTER TABLE public.order_items ALTER COLUMN "quantity" TYPE integer USING "quantity"::text::integer; END IF; END $$;
ALTER TABLE public.order_items ALTER COLUMN "quantity" SET DEFAULT 1;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS "unit_price_cop" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.order_items'::regclass AND attname='unit_price_cop') <> 'integer' THEN ALTER TABLE public.order_items ALTER COLUMN "unit_price_cop" DROP DEFAULT; ALTER TABLE public.order_items ALTER COLUMN "unit_price_cop" TYPE integer USING "unit_price_cop"::text::integer; END IF; END $$;
ALTER TABLE public.order_items ALTER COLUMN "unit_price_cop" SET DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.orders (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "customer_name" text NOT NULL,
  "customer_email" text NOT NULL,
  "customer_phone" text,
  "shipping_address" text NOT NULL,
  "shipping_city" text,
  "notes" text,
  "total_cop" integer DEFAULT 0 NOT NULL,
  "status" order_status DEFAULT 'pendiente'::order_status NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "payment_method_id" uuid,
  "payment_method_name" text,
  "payment_status" payment_status DEFAULT 'esperando_pago'::payment_status NOT NULL,
  "payment_reference" text,
  "payment_reported_at" timestamp with time zone,
  "payment_confirmed_at" timestamp with time zone,
  "payment_note" text,
  "public_token" uuid DEFAULT gen_random_uuid() NOT NULL
);
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.orders ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "customer_name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='customer_name') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "customer_name" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "customer_name" TYPE text USING "customer_name"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "customer_email" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='customer_email') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "customer_email" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "customer_email" TYPE text USING "customer_email"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "customer_phone" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='customer_phone') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "customer_phone" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "customer_phone" TYPE text USING "customer_phone"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "shipping_address" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='shipping_address') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "shipping_address" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "shipping_address" TYPE text USING "shipping_address"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "shipping_city" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='shipping_city') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "shipping_city" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "shipping_city" TYPE text USING "shipping_city"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "notes" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='notes') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "notes" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "notes" TYPE text USING "notes"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "total_cop" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='total_cop') <> 'integer' THEN ALTER TABLE public.orders ALTER COLUMN "total_cop" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "total_cop" TYPE integer USING "total_cop"::text::integer; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "total_cop" SET DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "status" order_status DEFAULT 'pendiente'::order_status NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='status') <> 'order_status' THEN ALTER TABLE public.orders ALTER COLUMN "status" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "status" TYPE order_status USING "status"::text::order_status; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "status" SET DEFAULT 'pendiente'::order_status;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.orders ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.orders ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_method_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_method_id') <> 'uuid' THEN ALTER TABLE public.orders ALTER COLUMN "payment_method_id" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_method_id" TYPE uuid USING "payment_method_id"::text::uuid; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_method_name" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_method_name') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "payment_method_name" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_method_name" TYPE text USING "payment_method_name"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_status" payment_status DEFAULT 'esperando_pago'::payment_status NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_status') <> 'payment_status' THEN ALTER TABLE public.orders ALTER COLUMN "payment_status" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_status" TYPE payment_status USING "payment_status"::text::payment_status; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "payment_status" SET DEFAULT 'esperando_pago'::payment_status;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_reference" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_reference') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "payment_reference" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_reference" TYPE text USING "payment_reference"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_reported_at" timestamp with time zone;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_reported_at') <> 'timestamp with time zone' THEN ALTER TABLE public.orders ALTER COLUMN "payment_reported_at" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_reported_at" TYPE timestamp with time zone USING "payment_reported_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_confirmed_at" timestamp with time zone;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_confirmed_at') <> 'timestamp with time zone' THEN ALTER TABLE public.orders ALTER COLUMN "payment_confirmed_at" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_confirmed_at" TYPE timestamp with time zone USING "payment_confirmed_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "payment_note" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='payment_note') <> 'text' THEN ALTER TABLE public.orders ALTER COLUMN "payment_note" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "payment_note" TYPE text USING "payment_note"::text::text; END IF; END $$;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS "public_token" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.orders'::regclass AND attname='public_token') <> 'uuid' THEN ALTER TABLE public.orders ALTER COLUMN "public_token" DROP DEFAULT; ALTER TABLE public.orders ALTER COLUMN "public_token" TYPE uuid USING "public_token"::text::uuid; END IF; END $$;
ALTER TABLE public.orders ALTER COLUMN "public_token" SET DEFAULT gen_random_uuid();

CREATE TABLE IF NOT EXISTS public.payment_methods (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "type" payment_method_type DEFAULT 'manual_transfer'::payment_method_type NOT NULL,
  "instructions" text DEFAULT ''::text NOT NULL,
  "credentials" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "is_active" boolean DEFAULT false NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "qr_image_url" text,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL
);
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.payment_methods ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.payment_methods ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "type" payment_method_type DEFAULT 'manual_transfer'::payment_method_type NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='type') <> 'payment_method_type' THEN ALTER TABLE public.payment_methods ALTER COLUMN "type" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "type" TYPE payment_method_type USING "type"::text::payment_method_type; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "type" SET DEFAULT 'manual_transfer'::payment_method_type;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "instructions" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='instructions') <> 'text' THEN ALTER TABLE public.payment_methods ALTER COLUMN "instructions" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "instructions" TYPE text USING "instructions"::text::text; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "instructions" SET DEFAULT ''::text;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "credentials" jsonb DEFAULT '{}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='credentials') <> 'jsonb' THEN ALTER TABLE public.payment_methods ALTER COLUMN "credentials" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "credentials" TYPE jsonb USING "credentials"::text::jsonb; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "credentials" SET DEFAULT '{}'::jsonb;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.payment_methods ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "is_active" SET DEFAULT false;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "display_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='display_order') <> 'integer' THEN ALTER TABLE public.payment_methods ALTER COLUMN "display_order" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "display_order" TYPE integer USING "display_order"::text::integer; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "display_order" SET DEFAULT 0;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.payment_methods ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.payment_methods ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "qr_image_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='qr_image_url') <> 'text' THEN ALTER TABLE public.payment_methods ALTER COLUMN "qr_image_url" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "qr_image_url" TYPE text USING "qr_image_url"::text::text; END IF; END $$;
ALTER TABLE public.payment_methods ADD COLUMN IF NOT EXISTS "config" jsonb DEFAULT '{}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.payment_methods'::regclass AND attname='config') <> 'jsonb' THEN ALTER TABLE public.payment_methods ALTER COLUMN "config" DROP DEFAULT; ALTER TABLE public.payment_methods ALTER COLUMN "config" TYPE jsonb USING "config"::text::jsonb; END IF; END $$;
ALTER TABLE public.payment_methods ALTER COLUMN "config" SET DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.pricing_rules (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text DEFAULT 'Reglas principales'::text NOT NULL,
  "base_price_per_gram_cop" numeric DEFAULT 120 NOT NULL,
  "machine_hour_cop" numeric DEFAULT 6000 NOT NULL,
  "setup_fee_cop" numeric DEFAULT 15000 NOT NULL,
  "margin_percent" numeric DEFAULT 25 NOT NULL,
  "min_price_cop" numeric DEFAULT 20000 NOT NULL,
  "material_multipliers" jsonb DEFAULT '{"ABS": 1.25, "PLA": 1, "TPU": 1.6, "PETG": 1.2, "Resina": 1.8}'::jsonb NOT NULL,
  "finish_multipliers" jsonb DEFAULT '{"Basico": 1.15, "Ninguno": 1, "Premium": 1.4}'::jsonb NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "name" text DEFAULT 'Reglas principales'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "name" SET DEFAULT 'Reglas principales'::text;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "base_price_per_gram_cop" numeric DEFAULT 120 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='base_price_per_gram_cop') <> 'numeric' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "base_price_per_gram_cop" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "base_price_per_gram_cop" TYPE numeric USING "base_price_per_gram_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "base_price_per_gram_cop" SET DEFAULT 120;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "machine_hour_cop" numeric DEFAULT 6000 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='machine_hour_cop') <> 'numeric' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "machine_hour_cop" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "machine_hour_cop" TYPE numeric USING "machine_hour_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "machine_hour_cop" SET DEFAULT 6000;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "setup_fee_cop" numeric DEFAULT 15000 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='setup_fee_cop') <> 'numeric' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "setup_fee_cop" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "setup_fee_cop" TYPE numeric USING "setup_fee_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "setup_fee_cop" SET DEFAULT 15000;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "margin_percent" numeric DEFAULT 25 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='margin_percent') <> 'numeric' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "margin_percent" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "margin_percent" TYPE numeric USING "margin_percent"::text::numeric; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "margin_percent" SET DEFAULT 25;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "min_price_cop" numeric DEFAULT 20000 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='min_price_cop') <> 'numeric' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "min_price_cop" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "min_price_cop" TYPE numeric USING "min_price_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "min_price_cop" SET DEFAULT 20000;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "material_multipliers" jsonb DEFAULT '{"ABS": 1.25, "PLA": 1, "TPU": 1.6, "PETG": 1.2, "Resina": 1.8}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='material_multipliers') <> 'jsonb' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "material_multipliers" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "material_multipliers" TYPE jsonb USING "material_multipliers"::text::jsonb; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "material_multipliers" SET DEFAULT '{"ABS": 1.25, "PLA": 1, "TPU": 1.6, "PETG": 1.2, "Resina": 1.8}'::jsonb;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "finish_multipliers" jsonb DEFAULT '{"Basico": 1.15, "Ninguno": 1, "Premium": 1.4}'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='finish_multipliers') <> 'jsonb' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "finish_multipliers" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "finish_multipliers" TYPE jsonb USING "finish_multipliers"::text::jsonb; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "finish_multipliers" SET DEFAULT '{"Basico": 1.15, "Ninguno": 1, "Premium": 1.4}'::jsonb;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.pricing_rules ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.pricing_rules'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.pricing_rules ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.pricing_rules ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.pricing_rules ALTER COLUMN "updated_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.product_attribute_values (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "product_id" uuid NOT NULL,
  "attribute_id" uuid NOT NULL,
  "attribute_value_id" uuid,
  "text_value" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.product_attribute_values ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_attribute_values'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.product_attribute_values ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.product_attribute_values ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.product_attribute_values ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.product_attribute_values ADD COLUMN IF NOT EXISTS "product_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_attribute_values'::regclass AND attname='product_id') <> 'uuid' THEN ALTER TABLE public.product_attribute_values ALTER COLUMN "product_id" DROP DEFAULT; ALTER TABLE public.product_attribute_values ALTER COLUMN "product_id" TYPE uuid USING "product_id"::text::uuid; END IF; END $$;
ALTER TABLE public.product_attribute_values ADD COLUMN IF NOT EXISTS "attribute_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_attribute_values'::regclass AND attname='attribute_id') <> 'uuid' THEN ALTER TABLE public.product_attribute_values ALTER COLUMN "attribute_id" DROP DEFAULT; ALTER TABLE public.product_attribute_values ALTER COLUMN "attribute_id" TYPE uuid USING "attribute_id"::text::uuid; END IF; END $$;
ALTER TABLE public.product_attribute_values ADD COLUMN IF NOT EXISTS "attribute_value_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_attribute_values'::regclass AND attname='attribute_value_id') <> 'uuid' THEN ALTER TABLE public.product_attribute_values ALTER COLUMN "attribute_value_id" DROP DEFAULT; ALTER TABLE public.product_attribute_values ALTER COLUMN "attribute_value_id" TYPE uuid USING "attribute_value_id"::text::uuid; END IF; END $$;
ALTER TABLE public.product_attribute_values ADD COLUMN IF NOT EXISTS "text_value" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_attribute_values'::regclass AND attname='text_value') <> 'text' THEN ALTER TABLE public.product_attribute_values ALTER COLUMN "text_value" DROP DEFAULT; ALTER TABLE public.product_attribute_values ALTER COLUMN "text_value" TYPE text USING "text_value"::text::text; END IF; END $$;
ALTER TABLE public.product_attribute_values ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_attribute_values'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.product_attribute_values ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.product_attribute_values ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.product_attribute_values ALTER COLUMN "created_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.product_move_history (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "label" text NOT NULL,
  "before_rows" jsonb NOT NULL,
  "after_rows" jsonb NOT NULL,
  "undone" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.product_move_history ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.product_move_history ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "user_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='user_id') <> 'uuid' THEN ALTER TABLE public.product_move_history ALTER COLUMN "user_id" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "user_id" TYPE uuid USING "user_id"::text::uuid; END IF; END $$;
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "label" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='label') <> 'text' THEN ALTER TABLE public.product_move_history ALTER COLUMN "label" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "label" TYPE text USING "label"::text::text; END IF; END $$;
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "before_rows" jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='before_rows') <> 'jsonb' THEN ALTER TABLE public.product_move_history ALTER COLUMN "before_rows" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "before_rows" TYPE jsonb USING "before_rows"::text::jsonb; END IF; END $$;
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "after_rows" jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='after_rows') <> 'jsonb' THEN ALTER TABLE public.product_move_history ALTER COLUMN "after_rows" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "after_rows" TYPE jsonb USING "after_rows"::text::jsonb; END IF; END $$;
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "undone" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='undone') <> 'boolean' THEN ALTER TABLE public.product_move_history ALTER COLUMN "undone" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "undone" TYPE boolean USING "undone"::text::boolean; END IF; END $$;
ALTER TABLE public.product_move_history ALTER COLUMN "undone" SET DEFAULT false;
ALTER TABLE public.product_move_history ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.product_move_history'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.product_move_history ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.product_move_history ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.product_move_history ALTER COLUMN "created_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.products (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "price_cop" integer DEFAULT 0 NOT NULL,
  "category_id" uuid,
  "brand_id" uuid,
  "short" text DEFAULT ''::text NOT NULL,
  "description" text DEFAULT ''::text NOT NULL,
  "specs" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "kiara_tip" text DEFAULT ''::text NOT NULL,
  "image_url" text,
  "featured" boolean DEFAULT false NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "stock" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sku" text,
  "images" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "btn_text" character varying DEFAULT 'Ver más'::character varying NOT NULL,
  "show_whatsapp" boolean DEFAULT false NOT NULL,
  "custom_buttons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "hide_default_cta" boolean DEFAULT false NOT NULL,
  "accepts_3d_file" boolean DEFAULT false NOT NULL,
  "custom_share_text" text,
  "quote_only" boolean DEFAULT false NOT NULL,
  "variants" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "variant_label" text DEFAULT 'Color'::text NOT NULL,
  "allowed_payment_method_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "absorbed_by" uuid
);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.products ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "price_cop" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='price_cop') <> 'integer' THEN ALTER TABLE public.products ALTER COLUMN "price_cop" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "price_cop" TYPE integer USING "price_cop"::text::integer; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "price_cop" SET DEFAULT 0;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "category_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='category_id') <> 'uuid' THEN ALTER TABLE public.products ALTER COLUMN "category_id" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "category_id" TYPE uuid USING "category_id"::text::uuid; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "brand_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='brand_id') <> 'uuid' THEN ALTER TABLE public.products ALTER COLUMN "brand_id" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "brand_id" TYPE uuid USING "brand_id"::text::uuid; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "short" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='short') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "short" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "short" TYPE text USING "short"::text::text; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "short" SET DEFAULT ''::text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "description" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='description') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "description" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "description" TYPE text USING "description"::text::text; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "description" SET DEFAULT ''::text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "specs" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='specs') <> 'jsonb' THEN ALTER TABLE public.products ALTER COLUMN "specs" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "specs" TYPE jsonb USING "specs"::text::jsonb; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "specs" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "kiara_tip" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='kiara_tip') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "kiara_tip" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "kiara_tip" TYPE text USING "kiara_tip"::text::text; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "kiara_tip" SET DEFAULT ''::text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "image_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='image_url') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "image_url" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "image_url" TYPE text USING "image_url"::text::text; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "featured" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='featured') <> 'boolean' THEN ALTER TABLE public.products ALTER COLUMN "featured" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "featured" TYPE boolean USING "featured"::text::boolean; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "featured" SET DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='active') <> 'boolean' THEN ALTER TABLE public.products ALTER COLUMN "active" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "active" TYPE boolean USING "active"::text::boolean; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "active" SET DEFAULT true;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "stock" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='stock') <> 'integer' THEN ALTER TABLE public.products ALTER COLUMN "stock" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "stock" TYPE integer USING "stock"::text::integer; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "stock" SET DEFAULT 0;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.products ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.products ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "sku" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='sku') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "sku" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "sku" TYPE text USING "sku"::text::text; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "images" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='images') <> 'jsonb' THEN ALTER TABLE public.products ALTER COLUMN "images" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "images" TYPE jsonb USING "images"::text::jsonb; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "images" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "btn_text" character varying DEFAULT 'Ver más'::character varying NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='btn_text') <> 'character varying' THEN ALTER TABLE public.products ALTER COLUMN "btn_text" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "btn_text" TYPE character varying USING "btn_text"::text::character varying; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "btn_text" SET DEFAULT 'Ver más'::character varying;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "show_whatsapp" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='show_whatsapp') <> 'boolean' THEN ALTER TABLE public.products ALTER COLUMN "show_whatsapp" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "show_whatsapp" TYPE boolean USING "show_whatsapp"::text::boolean; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "show_whatsapp" SET DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "custom_buttons" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='custom_buttons') <> 'jsonb' THEN ALTER TABLE public.products ALTER COLUMN "custom_buttons" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "custom_buttons" TYPE jsonb USING "custom_buttons"::text::jsonb; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "custom_buttons" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "hide_default_cta" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='hide_default_cta') <> 'boolean' THEN ALTER TABLE public.products ALTER COLUMN "hide_default_cta" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "hide_default_cta" TYPE boolean USING "hide_default_cta"::text::boolean; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "hide_default_cta" SET DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "accepts_3d_file" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='accepts_3d_file') <> 'boolean' THEN ALTER TABLE public.products ALTER COLUMN "accepts_3d_file" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "accepts_3d_file" TYPE boolean USING "accepts_3d_file"::text::boolean; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "accepts_3d_file" SET DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "custom_share_text" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='custom_share_text') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "custom_share_text" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "custom_share_text" TYPE text USING "custom_share_text"::text::text; END IF; END $$;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "quote_only" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='quote_only') <> 'boolean' THEN ALTER TABLE public.products ALTER COLUMN "quote_only" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "quote_only" TYPE boolean USING "quote_only"::text::boolean; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "quote_only" SET DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "variants" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='variants') <> 'jsonb' THEN ALTER TABLE public.products ALTER COLUMN "variants" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "variants" TYPE jsonb USING "variants"::text::jsonb; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "variants" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "variant_label" text DEFAULT 'Color'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='variant_label') <> 'text' THEN ALTER TABLE public.products ALTER COLUMN "variant_label" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "variant_label" TYPE text USING "variant_label"::text::text; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "variant_label" SET DEFAULT 'Color'::text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "allowed_payment_method_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='allowed_payment_method_ids') <> 'jsonb' THEN ALTER TABLE public.products ALTER COLUMN "allowed_payment_method_ids" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "allowed_payment_method_ids" TYPE jsonb USING "allowed_payment_method_ids"::text::jsonb; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "allowed_payment_method_ids" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.products ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.products ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS "absorbed_by" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.products'::regclass AND attname='absorbed_by') <> 'uuid' THEN ALTER TABLE public.products ALTER COLUMN "absorbed_by" DROP DEFAULT; ALTER TABLE public.products ALTER COLUMN "absorbed_by" TYPE uuid USING "absorbed_by"::text::uuid; END IF; END $$;

CREATE TABLE IF NOT EXISTS public.quoter_fields (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "service_id" uuid NOT NULL,
  "key" text NOT NULL,
  "label" text NOT NULL,
  "help" text DEFAULT ''::text NOT NULL,
  "input_type" text DEFAULT 'slider'::text NOT NULL,
  "min_value" numeric DEFAULT 0 NOT NULL,
  "max_value" numeric DEFAULT 100 NOT NULL,
  "step_value" numeric DEFAULT 1 NOT NULL,
  "default_value" text DEFAULT ''::text NOT NULL,
  "unit" text DEFAULT ''::text NOT NULL,
  "price_per_unit_cop" numeric DEFAULT 0 NOT NULL,
  "multiplier" numeric DEFAULT 1 NOT NULL,
  "options" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "is_required" boolean DEFAULT false NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "price_source" text DEFAULT 'fixed'::text NOT NULL,
  "formula" text,
  "media_url" text,
  "media_type" text DEFAULT 'image'::text NOT NULL
);
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "service_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='service_id') <> 'uuid' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "service_id" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "service_id" TYPE uuid USING "service_id"::text::uuid; END IF; END $$;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "key" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='key') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "key" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "key" TYPE text USING "key"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "label" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='label') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "label" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "label" TYPE text USING "label"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "help" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='help') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "help" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "help" TYPE text USING "help"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "help" SET DEFAULT ''::text;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "input_type" text DEFAULT 'slider'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='input_type') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "input_type" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "input_type" TYPE text USING "input_type"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "input_type" SET DEFAULT 'slider'::text;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "min_value" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='min_value') <> 'numeric' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "min_value" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "min_value" TYPE numeric USING "min_value"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "min_value" SET DEFAULT 0;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "max_value" numeric DEFAULT 100 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='max_value') <> 'numeric' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "max_value" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "max_value" TYPE numeric USING "max_value"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "max_value" SET DEFAULT 100;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "step_value" numeric DEFAULT 1 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='step_value') <> 'numeric' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "step_value" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "step_value" TYPE numeric USING "step_value"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "step_value" SET DEFAULT 1;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "default_value" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='default_value') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "default_value" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "default_value" TYPE text USING "default_value"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "default_value" SET DEFAULT ''::text;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "unit" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='unit') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "unit" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "unit" TYPE text USING "unit"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "unit" SET DEFAULT ''::text;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "price_per_unit_cop" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='price_per_unit_cop') <> 'numeric' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "price_per_unit_cop" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "price_per_unit_cop" TYPE numeric USING "price_per_unit_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "price_per_unit_cop" SET DEFAULT 0;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "multiplier" numeric DEFAULT 1 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='multiplier') <> 'numeric' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "multiplier" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "multiplier" TYPE numeric USING "multiplier"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "multiplier" SET DEFAULT 1;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "options" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='options') <> 'jsonb' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "options" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "options" TYPE jsonb USING "options"::text::jsonb; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "options" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "is_required" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='is_required') <> 'boolean' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "is_required" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "is_required" TYPE boolean USING "is_required"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "is_required" SET DEFAULT false;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "price_source" text DEFAULT 'fixed'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='price_source') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "price_source" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "price_source" TYPE text USING "price_source"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "price_source" SET DEFAULT 'fixed'::text;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "formula" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='formula') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "formula" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "formula" TYPE text USING "formula"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "media_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='media_url') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "media_url" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "media_url" TYPE text USING "media_url"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ADD COLUMN IF NOT EXISTS "media_type" text DEFAULT 'image'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_fields'::regclass AND attname='media_type') <> 'text' THEN ALTER TABLE public.quoter_fields ALTER COLUMN "media_type" DROP DEFAULT; ALTER TABLE public.quoter_fields ALTER COLUMN "media_type" TYPE text USING "media_type"::text::text; END IF; END $$;
ALTER TABLE public.quoter_fields ALTER COLUMN "media_type" SET DEFAULT 'image'::text;

CREATE TABLE IF NOT EXISTS public.quoter_services (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "tagline" text DEFAULT ''::text NOT NULL,
  "description" text DEFAULT ''::text NOT NULL,
  "icon" text DEFAULT 'printer'::text NOT NULL,
  "base_price_cop" numeric DEFAULT 0 NOT NULL,
  "min_price_cop" numeric DEFAULT 0 NOT NULL,
  "margin_percent" numeric DEFAULT 0 NOT NULL,
  "allow_quantity" boolean DEFAULT true NOT NULL,
  "allow_file" boolean DEFAULT true NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "site_anchor" text DEFAULT ''::text NOT NULL,
  "gastos_extra_cop" numeric DEFAULT 0 NOT NULL,
  "has_calculator" boolean DEFAULT true NOT NULL,
  "whatsapp_custom_message" text,
  "pricing_mode" text DEFAULT 'formula'::text NOT NULL,
  "uses_global_vars" boolean DEFAULT false NOT NULL,
  "price_display" text DEFAULT 'final'::text NOT NULL,
  "formula" text,
  "requires_approval" boolean DEFAULT false NOT NULL,
  "approval_threshold_cop" numeric DEFAULT 0 NOT NULL,
  "volume_tiers" jsonb DEFAULT '[]'::jsonb NOT NULL
);
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.quoter_services ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='name') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "name" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "name" TYPE text USING "name"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "tagline" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='tagline') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "tagline" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "tagline" TYPE text USING "tagline"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "tagline" SET DEFAULT ''::text;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "description" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='description') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "description" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "description" TYPE text USING "description"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "description" SET DEFAULT ''::text;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "icon" text DEFAULT 'printer'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='icon') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "icon" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "icon" TYPE text USING "icon"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "icon" SET DEFAULT 'printer'::text;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "base_price_cop" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='base_price_cop') <> 'numeric' THEN ALTER TABLE public.quoter_services ALTER COLUMN "base_price_cop" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "base_price_cop" TYPE numeric USING "base_price_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "base_price_cop" SET DEFAULT 0;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "min_price_cop" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='min_price_cop') <> 'numeric' THEN ALTER TABLE public.quoter_services ALTER COLUMN "min_price_cop" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "min_price_cop" TYPE numeric USING "min_price_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "min_price_cop" SET DEFAULT 0;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "margin_percent" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='margin_percent') <> 'numeric' THEN ALTER TABLE public.quoter_services ALTER COLUMN "margin_percent" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "margin_percent" TYPE numeric USING "margin_percent"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "margin_percent" SET DEFAULT 0;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "allow_quantity" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='allow_quantity') <> 'boolean' THEN ALTER TABLE public.quoter_services ALTER COLUMN "allow_quantity" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "allow_quantity" TYPE boolean USING "allow_quantity"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "allow_quantity" SET DEFAULT true;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "allow_file" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='allow_file') <> 'boolean' THEN ALTER TABLE public.quoter_services ALTER COLUMN "allow_file" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "allow_file" TYPE boolean USING "allow_file"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "allow_file" SET DEFAULT true;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.quoter_services ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.quoter_services ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.quoter_services ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.quoter_services ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "site_anchor" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='site_anchor') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "site_anchor" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "site_anchor" TYPE text USING "site_anchor"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "site_anchor" SET DEFAULT ''::text;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "gastos_extra_cop" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='gastos_extra_cop') <> 'numeric' THEN ALTER TABLE public.quoter_services ALTER COLUMN "gastos_extra_cop" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "gastos_extra_cop" TYPE numeric USING "gastos_extra_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "gastos_extra_cop" SET DEFAULT 0;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "has_calculator" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='has_calculator') <> 'boolean' THEN ALTER TABLE public.quoter_services ALTER COLUMN "has_calculator" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "has_calculator" TYPE boolean USING "has_calculator"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "has_calculator" SET DEFAULT true;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "whatsapp_custom_message" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='whatsapp_custom_message') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "whatsapp_custom_message" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "whatsapp_custom_message" TYPE text USING "whatsapp_custom_message"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "pricing_mode" text DEFAULT 'formula'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='pricing_mode') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "pricing_mode" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "pricing_mode" TYPE text USING "pricing_mode"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "pricing_mode" SET DEFAULT 'formula'::text;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "uses_global_vars" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='uses_global_vars') <> 'boolean' THEN ALTER TABLE public.quoter_services ALTER COLUMN "uses_global_vars" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "uses_global_vars" TYPE boolean USING "uses_global_vars"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "uses_global_vars" SET DEFAULT false;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "price_display" text DEFAULT 'final'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='price_display') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "price_display" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "price_display" TYPE text USING "price_display"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "price_display" SET DEFAULT 'final'::text;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "formula" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='formula') <> 'text' THEN ALTER TABLE public.quoter_services ALTER COLUMN "formula" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "formula" TYPE text USING "formula"::text::text; END IF; END $$;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "requires_approval" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='requires_approval') <> 'boolean' THEN ALTER TABLE public.quoter_services ALTER COLUMN "requires_approval" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "requires_approval" TYPE boolean USING "requires_approval"::text::boolean; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "requires_approval" SET DEFAULT false;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "approval_threshold_cop" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='approval_threshold_cop') <> 'numeric' THEN ALTER TABLE public.quoter_services ALTER COLUMN "approval_threshold_cop" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "approval_threshold_cop" TYPE numeric USING "approval_threshold_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "approval_threshold_cop" SET DEFAULT 0;
ALTER TABLE public.quoter_services ADD COLUMN IF NOT EXISTS "volume_tiers" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quoter_services'::regclass AND attname='volume_tiers') <> 'jsonb' THEN ALTER TABLE public.quoter_services ALTER COLUMN "volume_tiers" DROP DEFAULT; ALTER TABLE public.quoter_services ALTER COLUMN "volume_tiers" TYPE jsonb USING "volume_tiers"::text::jsonb; END IF; END $$;
ALTER TABLE public.quoter_services ALTER COLUMN "volume_tiers" SET DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.quotes (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "customer_name" text NOT NULL,
  "customer_email" text NOT NULL,
  "customer_phone" text,
  "design_state" text DEFAULT ''::text NOT NULL,
  "size_label" text DEFAULT ''::text NOT NULL,
  "length_cm" numeric,
  "width_cm" numeric,
  "height_cm" numeric,
  "material" text DEFAULT ''::text NOT NULL,
  "finish" text DEFAULT ''::text NOT NULL,
  "notes" text DEFAULT ''::text NOT NULL,
  "file_name" text,
  "file_path" text,
  "status" text DEFAULT 'nueva'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "service_id" uuid,
  "service_name" text DEFAULT ''::text NOT NULL,
  "answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "quantity" integer DEFAULT 1 NOT NULL,
  "estimated_total_cop" numeric DEFAULT 0 NOT NULL
);
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.quotes ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "customer_name" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='customer_name') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "customer_name" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "customer_name" TYPE text USING "customer_name"::text::text; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "customer_email" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='customer_email') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "customer_email" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "customer_email" TYPE text USING "customer_email"::text::text; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "customer_phone" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='customer_phone') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "customer_phone" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "customer_phone" TYPE text USING "customer_phone"::text::text; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "design_state" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='design_state') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "design_state" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "design_state" TYPE text USING "design_state"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "design_state" SET DEFAULT ''::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "size_label" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='size_label') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "size_label" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "size_label" TYPE text USING "size_label"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "size_label" SET DEFAULT ''::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "length_cm" numeric;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='length_cm') <> 'numeric' THEN ALTER TABLE public.quotes ALTER COLUMN "length_cm" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "length_cm" TYPE numeric USING "length_cm"::text::numeric; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "width_cm" numeric;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='width_cm') <> 'numeric' THEN ALTER TABLE public.quotes ALTER COLUMN "width_cm" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "width_cm" TYPE numeric USING "width_cm"::text::numeric; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "height_cm" numeric;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='height_cm') <> 'numeric' THEN ALTER TABLE public.quotes ALTER COLUMN "height_cm" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "height_cm" TYPE numeric USING "height_cm"::text::numeric; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "material" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='material') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "material" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "material" TYPE text USING "material"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "material" SET DEFAULT ''::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "finish" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='finish') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "finish" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "finish" TYPE text USING "finish"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "finish" SET DEFAULT ''::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "notes" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='notes') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "notes" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "notes" TYPE text USING "notes"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "notes" SET DEFAULT ''::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "file_name" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='file_name') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "file_name" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "file_name" TYPE text USING "file_name"::text::text; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "file_path" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='file_path') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "file_path" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "file_path" TYPE text USING "file_path"::text::text; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'nueva'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='status') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "status" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "status" TYPE text USING "status"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "status" SET DEFAULT 'nueva'::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.quotes ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.quotes ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "service_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='service_id') <> 'uuid' THEN ALTER TABLE public.quotes ALTER COLUMN "service_id" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "service_id" TYPE uuid USING "service_id"::text::uuid; END IF; END $$;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "service_name" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='service_name') <> 'text' THEN ALTER TABLE public.quotes ALTER COLUMN "service_name" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "service_name" TYPE text USING "service_name"::text::text; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "service_name" SET DEFAULT ''::text;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "answers" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='answers') <> 'jsonb' THEN ALTER TABLE public.quotes ALTER COLUMN "answers" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "answers" TYPE jsonb USING "answers"::text::jsonb; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "answers" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "quantity" integer DEFAULT 1 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='quantity') <> 'integer' THEN ALTER TABLE public.quotes ALTER COLUMN "quantity" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "quantity" TYPE integer USING "quantity"::text::integer; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "quantity" SET DEFAULT 1;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS "estimated_total_cop" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.quotes'::regclass AND attname='estimated_total_cop') <> 'numeric' THEN ALTER TABLE public.quotes ALTER COLUMN "estimated_total_cop" DROP DEFAULT; ALTER TABLE public.quotes ALTER COLUMN "estimated_total_cop" TYPE numeric USING "estimated_total_cop"::text::numeric; END IF; END $$;
ALTER TABLE public.quotes ALTER COLUMN "estimated_total_cop" SET DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.saved_quotes (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "items" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "total_price" numeric DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE public.saved_quotes ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.saved_quotes'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.saved_quotes ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.saved_quotes ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.saved_quotes ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.saved_quotes ADD COLUMN IF NOT EXISTS "items" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.saved_quotes'::regclass AND attname='items') <> 'jsonb' THEN ALTER TABLE public.saved_quotes ALTER COLUMN "items" DROP DEFAULT; ALTER TABLE public.saved_quotes ALTER COLUMN "items" TYPE jsonb USING "items"::text::jsonb; END IF; END $$;
ALTER TABLE public.saved_quotes ALTER COLUMN "items" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.saved_quotes ADD COLUMN IF NOT EXISTS "total_price" numeric DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.saved_quotes'::regclass AND attname='total_price') <> 'numeric' THEN ALTER TABLE public.saved_quotes ALTER COLUMN "total_price" DROP DEFAULT; ALTER TABLE public.saved_quotes ALTER COLUMN "total_price" TYPE numeric USING "total_price"::text::numeric; END IF; END $$;
ALTER TABLE public.saved_quotes ALTER COLUMN "total_price" SET DEFAULT 0;
ALTER TABLE public.saved_quotes ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.saved_quotes'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.saved_quotes ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.saved_quotes ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.saved_quotes ALTER COLUMN "created_at" SET DEFAULT now();

CREATE TABLE IF NOT EXISTS public.site_content (
  "key" text NOT NULL,
  "value" text DEFAULT ''::text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "section" text DEFAULT 'general'::text NOT NULL
);
ALTER TABLE public.site_content ADD COLUMN IF NOT EXISTS "key" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_content'::regclass AND attname='key') <> 'text' THEN ALTER TABLE public.site_content ALTER COLUMN "key" DROP DEFAULT; ALTER TABLE public.site_content ALTER COLUMN "key" TYPE text USING "key"::text::text; END IF; END $$;
ALTER TABLE public.site_content ADD COLUMN IF NOT EXISTS "value" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_content'::regclass AND attname='value') <> 'text' THEN ALTER TABLE public.site_content ALTER COLUMN "value" DROP DEFAULT; ALTER TABLE public.site_content ALTER COLUMN "value" TYPE text USING "value"::text::text; END IF; END $$;
ALTER TABLE public.site_content ALTER COLUMN "value" SET DEFAULT ''::text;
ALTER TABLE public.site_content ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_content'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.site_content ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.site_content ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.site_content ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.site_content ADD COLUMN IF NOT EXISTS "section" text DEFAULT 'general'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_content'::regclass AND attname='section') <> 'text' THEN ALTER TABLE public.site_content ALTER COLUMN "section" DROP DEFAULT; ALTER TABLE public.site_content ALTER COLUMN "section" TYPE text USING "section"::text::text; END IF; END $$;
ALTER TABLE public.site_content ALTER COLUMN "section" SET DEFAULT 'general'::text;

CREATE TABLE IF NOT EXISTS public.site_services (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "slug" text NOT NULL,
  "title" text NOT NULL,
  "lead" text DEFAULT ''::text NOT NULL,
  "bullets" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "color" text DEFAULT 'orange'::text NOT NULL,
  "icon" text DEFAULT 'boxes'::text NOT NULL,
  "kiara_tip" text DEFAULT ''::text NOT NULL,
  "image_url" text,
  "is_active" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "custom_buttons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "media_type" text DEFAULT 'image'::text NOT NULL,
  "quoter_service_id" uuid,
  "whatsapp_template" text,
  "requires_file" boolean DEFAULT false NOT NULL,
  "contact_mode" text DEFAULT 'auto'::text NOT NULL
);
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.site_services ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "slug" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='slug') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "slug" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "slug" TYPE text USING "slug"::text::text; END IF; END $$;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "title" text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='title') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "title" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "title" TYPE text USING "title"::text::text; END IF; END $$;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "lead" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='lead') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "lead" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "lead" TYPE text USING "lead"::text::text; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "lead" SET DEFAULT ''::text;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "bullets" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='bullets') <> 'jsonb' THEN ALTER TABLE public.site_services ALTER COLUMN "bullets" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "bullets" TYPE jsonb USING "bullets"::text::jsonb; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "bullets" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "color" text DEFAULT 'orange'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='color') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "color" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "color" TYPE text USING "color"::text::text; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "color" SET DEFAULT 'orange'::text;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "icon" text DEFAULT 'boxes'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='icon') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "icon" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "icon" TYPE text USING "icon"::text::text; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "icon" SET DEFAULT 'boxes'::text;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "kiara_tip" text DEFAULT ''::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='kiara_tip') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "kiara_tip" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "kiara_tip" TYPE text USING "kiara_tip"::text::text; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "kiara_tip" SET DEFAULT ''::text;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "image_url" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='image_url') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "image_url" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "image_url" TYPE text USING "image_url"::text::text; END IF; END $$;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.site_services ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "is_active" SET DEFAULT true;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "sort_order" integer DEFAULT 0 NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='sort_order') <> 'integer' THEN ALTER TABLE public.site_services ALTER COLUMN "sort_order" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "sort_order" TYPE integer USING "sort_order"::text::integer; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "sort_order" SET DEFAULT 0;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.site_services ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='updated_at') <> 'timestamp with time zone' THEN ALTER TABLE public.site_services ALTER COLUMN "updated_at" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "updated_at" TYPE timestamp with time zone USING "updated_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "custom_buttons" jsonb DEFAULT '[]'::jsonb NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='custom_buttons') <> 'jsonb' THEN ALTER TABLE public.site_services ALTER COLUMN "custom_buttons" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "custom_buttons" TYPE jsonb USING "custom_buttons"::text::jsonb; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "custom_buttons" SET DEFAULT '[]'::jsonb;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "media_type" text DEFAULT 'image'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='media_type') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "media_type" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "media_type" TYPE text USING "media_type"::text::text; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "media_type" SET DEFAULT 'image'::text;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "quoter_service_id" uuid;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='quoter_service_id') <> 'uuid' THEN ALTER TABLE public.site_services ALTER COLUMN "quoter_service_id" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "quoter_service_id" TYPE uuid USING "quoter_service_id"::text::uuid; END IF; END $$;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "whatsapp_template" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='whatsapp_template') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "whatsapp_template" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "whatsapp_template" TYPE text USING "whatsapp_template"::text::text; END IF; END $$;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "requires_file" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='requires_file') <> 'boolean' THEN ALTER TABLE public.site_services ALTER COLUMN "requires_file" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "requires_file" TYPE boolean USING "requires_file"::text::boolean; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "requires_file" SET DEFAULT false;
ALTER TABLE public.site_services ADD COLUMN IF NOT EXISTS "contact_mode" text DEFAULT 'auto'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.site_services'::regclass AND attname='contact_mode') <> 'text' THEN ALTER TABLE public.site_services ALTER COLUMN "contact_mode" DROP DEFAULT; ALTER TABLE public.site_services ALTER COLUMN "contact_mode" TYPE text USING "contact_mode"::text::text; END IF; END $$;
ALTER TABLE public.site_services ALTER COLUMN "contact_mode" SET DEFAULT 'auto'::text;

CREATE TABLE IF NOT EXISTS public.user_roles (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "role" text DEFAULT 'pending'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "email" text,
  "is_active" boolean DEFAULT false NOT NULL
);
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS "id" uuid DEFAULT gen_random_uuid() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.user_roles'::regclass AND attname='id') <> 'uuid' THEN ALTER TABLE public.user_roles ALTER COLUMN "id" DROP DEFAULT; ALTER TABLE public.user_roles ALTER COLUMN "id" TYPE uuid USING "id"::text::uuid; END IF; END $$;
ALTER TABLE public.user_roles ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS "user_id" uuid NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.user_roles'::regclass AND attname='user_id') <> 'uuid' THEN ALTER TABLE public.user_roles ALTER COLUMN "user_id" DROP DEFAULT; ALTER TABLE public.user_roles ALTER COLUMN "user_id" TYPE uuid USING "user_id"::text::uuid; END IF; END $$;
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS "role" text DEFAULT 'pending'::text NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.user_roles'::regclass AND attname='role') <> 'text' THEN ALTER TABLE public.user_roles ALTER COLUMN "role" DROP DEFAULT; ALTER TABLE public.user_roles ALTER COLUMN "role" TYPE text USING "role"::text::text; END IF; END $$;
ALTER TABLE public.user_roles ALTER COLUMN "role" SET DEFAULT 'pending'::text;
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS "created_at" timestamp with time zone DEFAULT now() NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.user_roles'::regclass AND attname='created_at') <> 'timestamp with time zone' THEN ALTER TABLE public.user_roles ALTER COLUMN "created_at" DROP DEFAULT; ALTER TABLE public.user_roles ALTER COLUMN "created_at" TYPE timestamp with time zone USING "created_at"::text::timestamp with time zone; END IF; END $$;
ALTER TABLE public.user_roles ALTER COLUMN "created_at" SET DEFAULT now();
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS "email" text;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.user_roles'::regclass AND attname='email') <> 'text' THEN ALTER TABLE public.user_roles ALTER COLUMN "email" DROP DEFAULT; ALTER TABLE public.user_roles ALTER COLUMN "email" TYPE text USING "email"::text::text; END IF; END $$;
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT false NOT NULL;
DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='public.user_roles'::regclass AND attname='is_active') <> 'boolean' THEN ALTER TABLE public.user_roles ALTER COLUMN "is_active" DROP DEFAULT; ALTER TABLE public.user_roles ALTER COLUMN "is_active" TYPE boolean USING "is_active"::text::boolean; END IF; END $$;
ALTER TABLE public.user_roles ALTER COLUMN "is_active" SET DEFAULT false;

-- ---------- Llaves y restricciones ----------
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='private.cron_secret'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE private.cron_secret ADD CONSTRAINT "cron_secret_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='private.cron_secret'::regclass AND conname='cron_secret_single_row') THEN EXECUTE 'ALTER TABLE private.cron_secret ADD CONSTRAINT "cron_secret_single_row" CHECK (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.admin_settings'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.admin_settings ADD CONSTRAINT "admin_settings_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.attribute_values'::regclass AND conname='attribute_values_attribute_id_slug_key') THEN EXECUTE 'ALTER TABLE public.attribute_values ADD CONSTRAINT "attribute_values_attribute_id_slug_key" UNIQUE (attribute_id, slug)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.attribute_values'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.attribute_values ADD CONSTRAINT "attribute_values_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.attributes'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.attributes ADD CONSTRAINT "attributes_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.attributes'::regclass AND conname='attributes_slug_key') THEN EXECUTE 'ALTER TABLE public.attributes ADD CONSTRAINT "attributes_slug_key" UNIQUE (slug)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.brands'::regclass AND conname='brands_name_key') THEN EXECUTE 'ALTER TABLE public.brands ADD CONSTRAINT "brands_name_key" UNIQUE (name)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.brands'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.brands ADD CONSTRAINT "brands_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.categories'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.categories ADD CONSTRAINT "categories_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.categories'::regclass AND conname='categories_slug_key') THEN EXECUTE 'ALTER TABLE public.categories ADD CONSTRAINT "categories_slug_key" UNIQUE (slug)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.category_attributes'::regclass AND conname='category_attributes_category_id_attribute_id_key') THEN EXECUTE 'ALTER TABLE public.category_attributes ADD CONSTRAINT "category_attributes_category_id_attribute_id_key" UNIQUE (category_id, attribute_id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.category_attributes'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.category_attributes ADD CONSTRAINT "category_attributes_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.hero_carousel'::regclass AND conname='hero_carousel_duration_ms_range') THEN EXECUTE 'ALTER TABLE public.hero_carousel ADD CONSTRAINT "hero_carousel_duration_ms_range" CHECK (((duration_ms >= 500) AND (duration_ms <= 120000)))'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.hero_carousel'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.hero_carousel ADD CONSTRAINT "hero_carousel_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.integration_secrets'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.integration_secrets ADD CONSTRAINT "integration_secrets_pkey" PRIMARY KEY (key)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.knowledge_base'::regclass AND conname='knowledge_base_category_check') THEN EXECUTE 'ALTER TABLE public.knowledge_base ADD CONSTRAINT "knowledge_base_category_check" CHECK ((category = ANY (ARRAY[''internal_team''::text, ''public_web''::text, ''all''::text])))'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.knowledge_base'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.knowledge_base ADD CONSTRAINT "knowledge_base_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.llm_providers'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.llm_providers ADD CONSTRAINT "llm_providers_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.menu_items'::regclass AND conname='menu_items_link_type_check') THEN EXECUTE 'ALTER TABLE public.menu_items ADD CONSTRAINT "menu_items_link_type_check" CHECK ((link_type = ANY (ARRAY[''tienda_categoria''::text, ''tienda_categoria_marca''::text, ''servicio_anchor''::text, ''personalizado''::text])))'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.menu_items'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.menu_items ADD CONSTRAINT "menu_items_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.message_templates'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.message_templates ADD CONSTRAINT "message_templates_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.messaging_settings'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.messaging_settings ADD CONSTRAINT "messaging_settings_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.notification_settings'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.notification_settings ADD CONSTRAINT "notification_settings_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.notifications_queue'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.notifications_queue ADD CONSTRAINT "notifications_queue_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.order_items'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.order_items ADD CONSTRAINT "order_items_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.orders ADD CONSTRAINT "orders_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.payment_methods'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.payment_methods ADD CONSTRAINT "payment_methods_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.pricing_rules'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.pricing_rules ADD CONSTRAINT "pricing_rules_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product_attribute_values'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.product_attribute_values ADD CONSTRAINT "product_attribute_values_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product_attribute_values'::regclass AND conname='product_attribute_values_product_id_attribute_id_attribute__key') THEN EXECUTE 'ALTER TABLE public.product_attribute_values ADD CONSTRAINT "product_attribute_values_product_id_attribute_id_attribute__key" UNIQUE (product_id, attribute_id, attribute_value_id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product_move_history'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.product_move_history ADD CONSTRAINT "product_move_history_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.products'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.products ADD CONSTRAINT "products_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.products'::regclass AND conname='products_slug_key') THEN EXECUTE 'ALTER TABLE public.products ADD CONSTRAINT "products_slug_key" UNIQUE (slug)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quoter_fields'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.quoter_fields ADD CONSTRAINT "quoter_fields_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quoter_fields'::regclass AND conname='quoter_fields_service_id_key_key') THEN EXECUTE 'ALTER TABLE public.quoter_fields ADD CONSTRAINT "quoter_fields_service_id_key_key" UNIQUE (service_id, key)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quoter_services'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.quoter_services ADD CONSTRAINT "quoter_services_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quoter_services'::regclass AND conname='quoter_services_slug_key') THEN EXECUTE 'ALTER TABLE public.quoter_services ADD CONSTRAINT "quoter_services_slug_key" UNIQUE (slug)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quotes'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.quotes ADD CONSTRAINT "quotes_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.saved_quotes'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.saved_quotes ADD CONSTRAINT "saved_quotes_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.site_content'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.site_content ADD CONSTRAINT "site_content_pkey" PRIMARY KEY (key)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.site_services'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.site_services ADD CONSTRAINT "site_services_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.site_services'::regclass AND conname='site_services_slug_key') THEN EXECUTE 'ALTER TABLE public.site_services ADD CONSTRAINT "site_services_slug_key" UNIQUE (slug)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.user_roles'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE public.user_roles ADD CONSTRAINT "user_roles_pkey" PRIMARY KEY (id)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.user_roles'::regclass AND conname='user_roles_user_id_role_key') THEN EXECUTE 'ALTER TABLE public.user_roles ADD CONSTRAINT "user_roles_user_id_role_key" UNIQUE (user_id, role)'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.attribute_values'::regclass AND conname='attribute_values_attribute_id_fkey') THEN EXECUTE 'ALTER TABLE public.attribute_values ADD CONSTRAINT "attribute_values_attribute_id_fkey" FOREIGN KEY (attribute_id) REFERENCES attributes(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.categories'::regclass AND conname='categories_parent_id_fkey') THEN EXECUTE 'ALTER TABLE public.categories ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.category_attributes'::regclass AND conname='category_attributes_attribute_id_fkey') THEN EXECUTE 'ALTER TABLE public.category_attributes ADD CONSTRAINT "category_attributes_attribute_id_fkey" FOREIGN KEY (attribute_id) REFERENCES attributes(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.category_attributes'::regclass AND conname='category_attributes_category_id_fkey') THEN EXECUTE 'ALTER TABLE public.category_attributes ADD CONSTRAINT "category_attributes_category_id_fkey" FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.menu_items'::regclass AND conname='menu_items_attribute_value_id_fkey') THEN EXECUTE 'ALTER TABLE public.menu_items ADD CONSTRAINT "menu_items_attribute_value_id_fkey" FOREIGN KEY (attribute_value_id) REFERENCES attribute_values(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.menu_items'::regclass AND conname='menu_items_brand_id_fkey') THEN EXECUTE 'ALTER TABLE public.menu_items ADD CONSTRAINT "menu_items_brand_id_fkey" FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.menu_items'::regclass AND conname='menu_items_category_id_fkey') THEN EXECUTE 'ALTER TABLE public.menu_items ADD CONSTRAINT "menu_items_category_id_fkey" FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.menu_items'::regclass AND conname='menu_items_parent_id_fkey') THEN EXECUTE 'ALTER TABLE public.menu_items ADD CONSTRAINT "menu_items_parent_id_fkey" FOREIGN KEY (parent_id) REFERENCES menu_items(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.notifications_queue'::regclass AND conname='notifications_queue_order_id_fkey') THEN EXECUTE 'ALTER TABLE public.notifications_queue ADD CONSTRAINT "notifications_queue_order_id_fkey" FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.order_items'::regclass AND conname='order_items_order_id_fkey') THEN EXECUTE 'ALTER TABLE public.order_items ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.order_items'::regclass AND conname='order_items_product_id_fkey') THEN EXECUTE 'ALTER TABLE public.order_items ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.orders'::regclass AND conname='orders_payment_method_id_fkey') THEN EXECUTE 'ALTER TABLE public.orders ADD CONSTRAINT "orders_payment_method_id_fkey" FOREIGN KEY (payment_method_id) REFERENCES payment_methods(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product_attribute_values'::regclass AND conname='product_attribute_values_attribute_id_fkey') THEN EXECUTE 'ALTER TABLE public.product_attribute_values ADD CONSTRAINT "product_attribute_values_attribute_id_fkey" FOREIGN KEY (attribute_id) REFERENCES attributes(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product_attribute_values'::regclass AND conname='product_attribute_values_attribute_value_id_fkey') THEN EXECUTE 'ALTER TABLE public.product_attribute_values ADD CONSTRAINT "product_attribute_values_attribute_value_id_fkey" FOREIGN KEY (attribute_value_id) REFERENCES attribute_values(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.product_attribute_values'::regclass AND conname='product_attribute_values_product_id_fkey') THEN EXECUTE 'ALTER TABLE public.product_attribute_values ADD CONSTRAINT "product_attribute_values_product_id_fkey" FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.products'::regclass AND conname='products_brand_id_fkey') THEN EXECUTE 'ALTER TABLE public.products ADD CONSTRAINT "products_brand_id_fkey" FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.products'::regclass AND conname='products_category_id_fkey') THEN EXECUTE 'ALTER TABLE public.products ADD CONSTRAINT "products_category_id_fkey" FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quoter_fields'::regclass AND conname='quoter_fields_service_id_fkey') THEN EXECUTE 'ALTER TABLE public.quoter_fields ADD CONSTRAINT "quoter_fields_service_id_fkey" FOREIGN KEY (service_id) REFERENCES quoter_services(id) ON DELETE CASCADE'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.quotes'::regclass AND conname='quotes_service_id_fkey') THEN EXECUTE 'ALTER TABLE public.quotes ADD CONSTRAINT "quotes_service_id_fkey" FOREIGN KEY (service_id) REFERENCES quoter_services(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.site_services'::regclass AND conname='site_services_quoter_service_id_fkey') THEN EXECUTE 'ALTER TABLE public.site_services ADD CONSTRAINT "site_services_quoter_service_id_fkey" FOREIGN KEY (quoter_service_id) REFERENCES quoter_services(id) ON DELETE SET NULL'; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.user_roles'::regclass AND conname='user_roles_user_id_fkey') THEN EXECUTE 'ALTER TABLE public.user_roles ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE'; END IF; END $$;

-- ---------- Índices ----------
CREATE INDEX IF NOT EXISTS categories_parent_idx ON public.categories USING btree (parent_id);
CREATE INDEX IF NOT EXISTS llm_providers_priority_idx ON public.llm_providers USING btree (priority, created_at);
CREATE INDEX IF NOT EXISTS menu_items_parent_idx ON public.menu_items USING btree (parent_id, display_order);
CREATE INDEX IF NOT EXISTS notifications_queue_pending_idx ON public.notifications_queue USING btree (status, scheduled_for);
CREATE INDEX IF NOT EXISTS pav_product_idx ON public.product_attribute_values USING btree (product_id);
CREATE INDEX IF NOT EXISTS pav_value_idx ON public.product_attribute_values USING btree (attribute_value_id);
CREATE INDEX IF NOT EXISTS products_sort_order_idx ON public.products USING btree (sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS brands_slug_key ON public.brands USING btree (slug);
CREATE UNIQUE INDEX IF NOT EXISTS orders_public_token_key ON public.orders USING btree (public_token);
CREATE UNIQUE INDEX IF NOT EXISTS products_sku_unique ON public.products USING btree (sku) WHERE (sku IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS user_roles_user_id_unique ON public.user_roles USING btree (user_id);

-- ---------- Disparadores (triggers) ----------
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tg.tgname, c.oid::regclass AS rel FROM pg_trigger tg JOIN pg_class c ON c.oid=tg.tgrelid WHERE c.relnamespace IN ('public'::regnamespace,'private'::regnamespace) AND NOT tg.tgisinternal LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %s', r.tgname, r.rel);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS "admin_settings_updated_at" ON public.admin_settings;
CREATE TRIGGER admin_settings_updated_at BEFORE UPDATE ON public.admin_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "attributes_updated_at" ON public.attributes;
CREATE TRIGGER attributes_updated_at BEFORE UPDATE ON public.attributes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "hero_carousel_updated_at" ON public.hero_carousel;
CREATE TRIGGER hero_carousel_updated_at BEFORE UPDATE ON public.hero_carousel FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "knowledge_base_updated_at" ON public.knowledge_base;
CREATE TRIGGER knowledge_base_updated_at BEFORE UPDATE ON public.knowledge_base FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "llm_providers_updated_at" ON public.llm_providers;
CREATE TRIGGER llm_providers_updated_at BEFORE UPDATE ON public.llm_providers FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "notification_settings_updated_at" ON public.notification_settings;
CREATE TRIGGER notification_settings_updated_at BEFORE UPDATE ON public.notification_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "notifications_queue_updated_at" ON public.notifications_queue;
CREATE TRIGGER notifications_queue_updated_at BEFORE UPDATE ON public.notifications_queue FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "orders_00_guard_payment_fields" ON public.orders;
CREATE TRIGGER orders_00_guard_payment_fields BEFORE INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION private.guard_order_payment_fields();
DROP TRIGGER IF EXISTS "orders_notify_on_payment" ON public.orders;
CREATE TRIGGER orders_notify_on_payment AFTER UPDATE OF payment_status ON public.orders FOR EACH ROW EXECUTE FUNCTION private.enqueue_payment_notification();
DROP TRIGGER IF EXISTS "orders_notify_on_status" ON public.orders;
CREATE TRIGGER orders_notify_on_status AFTER INSERT OR UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION private.enqueue_order_notification();
DROP TRIGGER IF EXISTS "orders_payment_autostatus" ON public.orders;
CREATE TRIGGER orders_payment_autostatus BEFORE INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION private.orders_payment_autostatus();
DROP TRIGGER IF EXISTS "orders_updated_at" ON public.orders;
CREATE TRIGGER orders_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "payment_methods_set_updated_at" ON public.payment_methods;
CREATE TRIGGER payment_methods_set_updated_at BEFORE UPDATE ON public.payment_methods FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "pricing_rules_updated_at" ON public.pricing_rules;
CREATE TRIGGER pricing_rules_updated_at BEFORE UPDATE ON public.pricing_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "products_updated_at" ON public.products;
CREATE TRIGGER products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "quoter_fields_updated_at" ON public.quoter_fields;
CREATE TRIGGER quoter_fields_updated_at BEFORE UPDATE ON public.quoter_fields FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "quoter_fields_validate_price_source" ON public.quoter_fields;
CREATE TRIGGER quoter_fields_validate_price_source BEFORE INSERT OR UPDATE ON public.quoter_fields FOR EACH ROW EXECUTE FUNCTION validate_quoter_price_source();
DROP TRIGGER IF EXISTS "quoter_services_updated_at" ON public.quoter_services;
CREATE TRIGGER quoter_services_updated_at BEFORE UPDATE ON public.quoter_services FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "quotes_notify_new" ON public.quotes;
CREATE TRIGGER quotes_notify_new AFTER INSERT ON public.quotes FOR EACH ROW EXECUTE FUNCTION private.enqueue_quote_notification();
DROP TRIGGER IF EXISTS "quotes_set_updated_at" ON public.quotes;
CREATE TRIGGER quotes_set_updated_at BEFORE UPDATE ON public.quotes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS "quotes_validate_status" ON public.quotes;
CREATE TRIGGER quotes_validate_status BEFORE INSERT OR UPDATE ON public.quotes FOR EACH ROW EXECUTE FUNCTION validate_quote_status();
DROP TRIGGER IF EXISTS "site_services_set_updated_at" ON public.site_services;
CREATE TRIGGER site_services_set_updated_at BEFORE UPDATE ON public.site_services FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- Seguridad por filas (RLS) y reglas de acceso ----------
ALTER TABLE public.admin_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attribute_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attributes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_attributes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hero_carousel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_base ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.llm_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messaging_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pricing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_attribute_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_move_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quoter_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quoter_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Super admins can update admin settings" ON public.admin_settings AS PERMISSIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = 'super_admin'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = 'super_admin'::text)))));
CREATE POLICY "Team can read admin settings" ON public.admin_settings AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = ANY (ARRAY['empleado'::text, 'super_admin'::text]))))));
CREATE POLICY "attribute_values public read" ON public.attribute_values AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((EXISTS ( SELECT 1
   FROM attributes a
  WHERE (a.id = attribute_values.attribute_id))));
CREATE POLICY "attribute_values team write" ON public.attribute_values AS PERMISSIVE FOR ALL TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "attributes public read" ON public.attributes AS PERMISSIVE FOR SELECT TO anon, authenticated USING (((is_filterable = true) OR (EXISTS ( SELECT 1
   FROM category_attributes ca
  WHERE (ca.attribute_id = ca.id)))));
CREATE POLICY "attributes team read" ON public.attributes AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "attributes team write" ON public.attributes AS PERMISSIVE FOR ALL TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "brands admin write" ON public.brands AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "brands public read active" ON public.brands AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((is_active = true));
CREATE POLICY "brands team read" ON public.brands AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "categories admin write" ON public.categories AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "categories public read active" ON public.categories AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((is_active = true));
CREATE POLICY "categories team read" ON public.categories AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "category_attributes public read" ON public.category_attributes AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((EXISTS ( SELECT 1
   FROM categories c
  WHERE (c.id = category_attributes.category_id))));
CREATE POLICY "category_attributes team write" ON public.category_attributes AS PERMISSIVE FOR ALL TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "hero_carousel_public_read_active" ON public.hero_carousel AS PERMISSIVE FOR SELECT TO anon, authenticated USING (is_active);
CREATE POLICY "hero_carousel_staff_delete" ON public.hero_carousel AS PERMISSIVE FOR DELETE TO authenticated USING (private.has_role(auth.uid(), 'staff'::app_role));
CREATE POLICY "hero_carousel_staff_insert" ON public.hero_carousel AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (private.has_role(auth.uid(), 'staff'::app_role));
CREATE POLICY "hero_carousel_staff_read_all" ON public.hero_carousel AS PERMISSIVE FOR SELECT TO authenticated USING (private.has_role(auth.uid(), 'staff'::app_role));
CREATE POLICY "hero_carousel_staff_update" ON public.hero_carousel AS PERMISSIVE FOR UPDATE TO authenticated USING (private.has_role(auth.uid(), 'staff'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'staff'::app_role));
CREATE POLICY "knowledge_base admin read" ON public.knowledge_base AS PERMISSIVE FOR SELECT TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "knowledge_base admin write" ON public.knowledge_base AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "llm_providers admin read" ON public.llm_providers AS PERMISSIVE FOR SELECT TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "llm_providers admin write" ON public.llm_providers AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "menu_items admin delete" ON public.menu_items AS PERMISSIVE FOR DELETE TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "menu_items admin insert" ON public.menu_items AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "menu_items admin read all" ON public.menu_items AS PERMISSIVE FOR SELECT TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "menu_items admin update" ON public.menu_items AS PERMISSIVE FOR UPDATE TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "menu_items public read active" ON public.menu_items AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((is_active = true));
CREATE POLICY "Super admins manage message templates" ON public.message_templates AS PERMISSIVE FOR ALL TO authenticated USING ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = 'super_admin'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = 'super_admin'::text)))));
CREATE POLICY "Super admins manage messaging settings" ON public.messaging_settings AS PERMISSIVE FOR ALL TO authenticated USING ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = 'super_admin'::text))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM user_roles ur
  WHERE ((ur.user_id = auth.uid()) AND ur.is_active AND (ur.role = 'super_admin'::text)))));
CREATE POLICY "notif settings admin write" ON public.notification_settings AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "notif settings team read" ON public.notification_settings AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "notif queue team read" ON public.notifications_queue AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "notif queue team write" ON public.notifications_queue AS PERMISSIVE FOR ALL TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "order_items admin read" ON public.order_items AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "order_items staff create" ON public.order_items AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)) AND (quantity > 0) AND (unit_price_cop >= 0) AND (EXISTS ( SELECT 1
   FROM orders o
  WHERE (o.id = order_items.order_id)))));
CREATE POLICY "orders admin delete" ON public.orders AS PERMISSIVE FOR DELETE TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "orders admin read" ON public.orders AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "orders admin update" ON public.orders AS PERMISSIVE FOR UPDATE TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "orders staff create" ON public.orders AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "payment methods public read active" ON public.payment_methods AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((is_active = true));
CREATE POLICY "payment methods super admin all" ON public.payment_methods AS PERMISSIVE FOR ALL TO authenticated USING (private.is_super_admin(auth.uid())) WITH CHECK (private.is_super_admin(auth.uid()));
CREATE POLICY "pricing_rules admin write" ON public.pricing_rules AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "pricing_rules team read" ON public.pricing_rules AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "pav public read" ON public.product_attribute_values AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((EXISTS ( SELECT 1
   FROM products p
  WHERE (p.id = product_attribute_values.product_id))));
CREATE POLICY "pav team write" ON public.product_attribute_values AS PERMISSIVE FOR ALL TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "Own product movement history" ON public.product_move_history AS PERMISSIVE FOR SELECT TO authenticated USING (((user_id = auth.uid()) AND private.is_super_admin(auth.uid())));
CREATE POLICY "products admin write" ON public.products AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "products auth read active" ON public.products AS PERMISSIVE FOR SELECT TO authenticated USING ((active = true));
CREATE POLICY "products public read active" ON public.products AS PERMISSIVE FOR SELECT TO anon USING ((active = true));
CREATE POLICY "products staff write" ON public.products AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'staff'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'staff'::app_role));
CREATE POLICY "products team read all" ON public.products AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "quoter_fields_public_read" ON public.quoter_fields AS PERMISSIVE FOR SELECT TO public USING ((is_active = true));
CREATE POLICY "quoter_fields_staff_read" ON public.quoter_fields AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "quoter_fields_super_admin_write" ON public.quoter_fields AS PERMISSIVE FOR ALL TO authenticated USING (private.is_super_admin(auth.uid())) WITH CHECK (private.is_super_admin(auth.uid()));
CREATE POLICY "quoter_services_public_read" ON public.quoter_services AS PERMISSIVE FOR SELECT TO public USING ((is_active = true));
CREATE POLICY "quoter_services_staff_read" ON public.quoter_services AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "quoter_services_super_admin_write" ON public.quoter_services AS PERMISSIVE FOR ALL TO authenticated USING (private.is_super_admin(auth.uid())) WITH CHECK (private.is_super_admin(auth.uid()));
CREATE POLICY "Staff can read quotes" ON public.quotes AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "Staff can update quotes" ON public.quotes AS PERMISSIVE FOR UPDATE TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "quotes admin delete" ON public.quotes AS PERMISSIVE FOR DELETE TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "quotes staff read" ON public.quotes AS PERMISSIVE FOR SELECT TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "quotes staff update" ON public.quotes AS PERMISSIVE FOR UPDATE TO authenticated USING ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK ((private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role)));
CREATE POLICY "site_content admin write" ON public.site_content AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "site_content public read" ON public.site_content AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((key <> ALL (ARRAY['kiara_prompt_public'::text, 'kiara_prompt_internal'::text])));
CREATE POLICY "site_content team read" ON public.site_content AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT private.has_role(( SELECT auth.uid() AS uid), 'admin'::app_role) AS has_role) OR (( SELECT private.has_role(( SELECT auth.uid() AS uid), 'staff'::app_role) AS has_role) AND (key <> ALL (ARRAY['kiara_prompt_public'::text, 'kiara_prompt_internal'::text])))));
CREATE POLICY "site_services public read active" ON public.site_services AS PERMISSIVE FOR SELECT TO anon, authenticated USING ((is_active = true));
CREATE POLICY "site_services super admin all" ON public.site_services AS PERMISSIVE FOR ALL TO authenticated USING (private.has_role(auth.uid(), 'admin'::app_role)) WITH CHECK (private.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "own role read" ON public.user_roles AS PERMISSIVE FOR SELECT TO authenticated USING ((user_id = auth.uid()));
CREATE POLICY "self register pending" ON public.user_roles AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((user_id = auth.uid()) AND (role = 'pending'::text) AND (is_active = false)));
CREATE POLICY "super admins delete" ON public.user_roles AS PERMISSIVE FOR DELETE TO authenticated USING ((private.is_super_admin(auth.uid()) AND (user_id <> auth.uid())));
CREATE POLICY "super admins insert" ON public.user_roles AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (private.is_super_admin(auth.uid()));
CREATE POLICY "super admins read all" ON public.user_roles AS PERMISSIVE FOR SELECT TO authenticated USING (private.is_super_admin(auth.uid()));
CREATE POLICY "super admins write all" ON public.user_roles AS PERMISSIVE FOR UPDATE TO authenticated USING (private.is_super_admin(auth.uid())) WITH CHECK ((private.is_super_admin(auth.uid()) AND (role = ANY (ARRAY['pending'::text, 'empleado'::text, 'super_admin'::text]))));

-- ---------- Permisos de acceso (GRANT) ----------
REVOKE ALL ON private.cron_secret FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.admin_settings FROM PUBLIC, anon, authenticated;
GRANT DELETE, REFERENCES, TRIGGER, TRUNCATE ON public.admin_settings TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.admin_settings TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.admin_settings TO service_role;
REVOKE ALL ON public.attribute_values FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.attribute_values TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.attribute_values TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.attribute_values TO service_role;
REVOKE ALL ON public.attributes FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.attributes TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.attributes TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.attributes TO service_role;
REVOKE ALL ON public.brands FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.brands TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.brands TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.brands TO service_role;
REVOKE ALL ON public.categories FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.categories TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.categories TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.categories TO service_role;
REVOKE ALL ON public.category_attributes FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.category_attributes TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.category_attributes TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.category_attributes TO service_role;
REVOKE ALL ON public.hero_carousel FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.hero_carousel TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.hero_carousel TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.hero_carousel TO service_role;
REVOKE ALL ON public.integration_secrets FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.integration_secrets TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.integration_secrets TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.integration_secrets TO service_role;
REVOKE ALL ON public.knowledge_base FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.knowledge_base TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.knowledge_base TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.knowledge_base TO service_role;
REVOKE ALL ON public.llm_providers FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.llm_providers TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.llm_providers TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.llm_providers TO service_role;
REVOKE ALL ON public.menu_items FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.menu_items TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.menu_items TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.menu_items TO service_role;
REVOKE ALL ON public.message_templates FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.message_templates TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.message_templates TO service_role;
REVOKE ALL ON public.messaging_settings FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.messaging_settings TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.messaging_settings TO service_role;
REVOKE ALL ON public.notification_settings FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.notification_settings TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.notification_settings TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.notification_settings TO service_role;
REVOKE ALL ON public.notifications_queue FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.notifications_queue TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.notifications_queue TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.notifications_queue TO service_role;
REVOKE ALL ON public.order_items FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.order_items TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.order_items TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.order_items TO service_role;
REVOKE ALL ON public.orders FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.orders TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.orders TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.orders TO service_role;
REVOKE ALL ON public.payment_methods FROM PUBLIC, anon, authenticated;
GRANT DELETE ON public.payment_methods TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.payment_methods TO service_role;
REVOKE ALL ON public.pricing_rules FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.pricing_rules TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.pricing_rules TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.pricing_rules TO service_role;
REVOKE ALL ON public.product_attribute_values FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.product_attribute_values TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.product_attribute_values TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.product_attribute_values TO service_role;
REVOKE ALL ON public.product_move_history FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.product_move_history TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.product_move_history TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.product_move_history TO service_role;
REVOKE ALL ON public.products FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.products TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.products TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.products TO service_role;
REVOKE ALL ON public.quoter_fields FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quoter_fields TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quoter_fields TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quoter_fields TO service_role;
REVOKE ALL ON public.quoter_services FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quoter_services TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quoter_services TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quoter_services TO service_role;
REVOKE ALL ON public.quotes FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quotes TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quotes TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.quotes TO service_role;
REVOKE ALL ON public.saved_quotes FROM PUBLIC, anon, authenticated;
GRANT DELETE, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON public.saved_quotes TO anon;
GRANT DELETE, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON public.saved_quotes TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.saved_quotes TO service_role;
REVOKE ALL ON public.site_content FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.site_content TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.site_content TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.site_content TO service_role;
REVOKE ALL ON public.site_services FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.site_services TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.site_services TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.site_services TO service_role;
REVOKE ALL ON public.user_roles FROM PUBLIC, anon, authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.user_roles TO anon;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.user_roles TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON public.user_roles TO service_role;
REVOKE ALL ON FUNCTION private.enqueue_order_notification() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.enqueue_order_notification() TO service_role;
REVOKE ALL ON FUNCTION private.enqueue_quote_notification() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.enqueue_quote_notification() TO service_role;
REVOKE ALL ON FUNCTION private.guard_order_payment_fields() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.has_role(_user_id uuid, _role app_role) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.has_role(_user_id uuid, _role app_role) TO authenticated, service_role;
REVOKE ALL ON FUNCTION private.is_super_admin(_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_super_admin(_user_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.apply_product_move(_changes jsonb, _label text, _insert jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_product_move(_changes jsonb, _label text, _insert jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.category_descendants(_slug text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.category_descendants(_slug text) TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.next_working_slot(_from timestamp with time zone, _days smallint[], _start_hour smallint, _end_hour smallint, _tz text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_working_slot(_from timestamp with time zone, _days smallint[], _start_hour smallint, _end_hour smallint, _tz text) TO service_role;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;
REVOKE ALL ON FUNCTION public.undo_product_move(_history_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.undo_product_move(_history_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.validate_quote_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_quote_status() TO service_role;
REVOKE ALL ON FUNCTION public.validate_quoter_price_source() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_quoter_price_source() TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.verify_cron_secret(_secret text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_cron_secret(_secret text) TO service_role;

-- ---------- Almacenamiento de archivos (buckets) ----------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('database_export_29_11_26','database_export_29_11_26',false,NULL,NULL) ON CONFLICT (id) DO UPDATE SET public=EXCLUDED.public, file_size_limit=EXCLUDED.file_size_limit, allowed_mime_types=EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('product-images','product-images',false,NULL,NULL) ON CONFLICT (id) DO UPDATE SET public=EXCLUDED.public, file_size_limit=EXCLUDED.file_size_limit, allowed_mime_types=EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('quote-files','quote-files',false,NULL,NULL) ON CONFLICT (id) DO UPDATE SET public=EXCLUDED.public, file_size_limit=EXCLUDED.file_size_limit, allowed_mime_types=EXCLUDED.allowed_mime_types;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('site-media','site-media',false,52428800,NULL) ON CONFLICT (id) DO UPDATE SET public=EXCLUDED.public, file_size_limit=EXCLUDED.file_size_limit, allowed_mime_types=EXCLUDED.allowed_mime_types;
-- Quitar reglas demasiado abiertas de intentos anteriores:
DROP POLICY IF EXISTS "public read media" ON storage.objects;
DROP POLICY IF EXISTS "Public read media" ON storage.objects;
DROP POLICY IF EXISTS "Public read product-images" ON storage.objects;
DROP POLICY IF EXISTS "Public media read access" ON storage.objects;
DROP POLICY IF EXISTS "auth upload media" ON storage.objects;
DROP POLICY IF EXISTS "Auth upload media" ON storage.objects;
DROP POLICY IF EXISTS "auth update media" ON storage.objects;
DROP POLICY IF EXISTS "auth delete media" ON storage.objects;
DROP POLICY IF EXISTS "Auth delete media" ON storage.objects;
DROP POLICY IF EXISTS "Panel users upload access" ON storage.objects;
DROP POLICY IF EXISTS "Panel users update access" ON storage.objects;
DROP POLICY IF EXISTS "Panel users delete access" ON storage.objects;
DROP POLICY IF EXISTS "product-images admin write" ON storage.objects;
CREATE POLICY "product-images admin write" ON storage.objects AS PERMISSIVE FOR ALL TO authenticated USING (((bucket_id = 'product-images'::text) AND private.has_role(auth.uid(), 'admin'::app_role))) WITH CHECK (((bucket_id = 'product-images'::text) AND private.has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS "product-images staff read" ON storage.objects;
CREATE POLICY "product-images staff read" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated USING (((bucket_id = 'product-images'::text) AND (private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))));
DROP POLICY IF EXISTS "quote files admin delete" ON storage.objects;
CREATE POLICY "quote files admin delete" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated USING (((bucket_id = 'quote-files'::text) AND private.has_role(auth.uid(), 'admin'::app_role)));
DROP POLICY IF EXISTS "quote files staff read" ON storage.objects;
CREATE POLICY "quote files staff read" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated USING (((bucket_id = 'quote-files'::text) AND (private.has_role(auth.uid(), 'admin'::app_role) OR private.has_role(auth.uid(), 'staff'::app_role))));
DROP POLICY IF EXISTS "site_media_staff_delete" ON storage.objects;
CREATE POLICY "site_media_staff_delete" ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated USING (((bucket_id = 'site-media'::text) AND private.has_role(auth.uid(), 'staff'::app_role)));
DROP POLICY IF EXISTS "site_media_staff_insert" ON storage.objects;
CREATE POLICY "site_media_staff_insert" ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((bucket_id = 'site-media'::text) AND private.has_role(auth.uid(), 'staff'::app_role)));
DROP POLICY IF EXISTS "site_media_staff_read" ON storage.objects;
CREATE POLICY "site_media_staff_read" ON storage.objects AS PERMISSIVE FOR SELECT TO authenticated USING (((bucket_id = 'site-media'::text) AND private.has_role(auth.uid(), 'staff'::app_role)));
DROP POLICY IF EXISTS "site_media_staff_update" ON storage.objects;
CREATE POLICY "site_media_staff_update" ON storage.objects AS PERMISSIVE FOR UPDATE TO authenticated USING (((bucket_id = 'site-media'::text) AND private.has_role(auth.uid(), 'staff'::app_role))) WITH CHECK (((bucket_id = 'site-media'::text) AND private.has_role(auth.uid(), 'staff'::app_role)));

-- ---------- Clave secreta del aviso programado ----------
INSERT INTO private.cron_secret (id, secret) VALUES (true, encode(extensions.gen_random_bytes(32), 'hex')) ON CONFLICT (id) DO NOTHING;

-- ---------- Verificación ----------
SELECT count(*) AS tablas_publicas FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';

