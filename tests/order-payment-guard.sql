-- Run only in an isolated PostgreSQL database, never against customer data.
\set ON_ERROR_STOP on
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE postgres SUPERUSER;
CREATE TYPE public.payment_status AS ENUM ('esperando_pago','comprobante_enviado','pagado','rechazado');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.test_uid',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('request.test_role',true) $$;
CREATE FUNCTION private.is_super_admin(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = '11111111-1111-4111-8111-111111111111'::uuid $$;
CREATE TABLE public.orders (
 id integer PRIMARY KEY,
 status text DEFAULT 'pendiente',
 total_cop integer DEFAULT 10000,
 payment_status public.payment_status DEFAULT 'esperando_pago',
 payment_reference text,
 payment_reported_at timestamptz,
 payment_confirmed_at timestamptz,
 payment_note text,
 payment_method_id uuid,
 payment_method_name text,
 public_token uuid DEFAULT '22222222-2222-4222-8222-222222222222'
);
\ir ../drizzle/migrations/0014_protect_order_payment_fields.sql
\ir ../drizzle/migrations/0015_preserve_trusted_order_imports.sql
SELECT set_config('request.test_role','authenticated',false);
SELECT set_config('request.test_uid','33333333-3333-4333-8333-333333333333',false);
INSERT INTO public.orders(id) VALUES (1);
UPDATE public.orders SET status='enviado' WHERE id=1;
DO $$
DECLARE assignment text;
BEGIN
 IF (SELECT status FROM public.orders WHERE id=1) <> 'enviado' THEN RAISE EXCEPTION 'Shipping update was blocked'; END IF;
 FOREACH assignment IN ARRAY ARRAY[
   'payment_status=''pagado''',
   'payment_reference=''false receipt''',
   'payment_reported_at=now()',
   'payment_confirmed_at=now()',
   'payment_note=''paid''',
   'total_cop=1',
   'payment_method_id=''44444444-4444-4444-8444-444444444444''',
   'payment_method_name=''new account''',
   'public_token=''55555555-5555-4555-8555-555555555555'''
 ] LOOP
   BEGIN
     EXECUTE 'UPDATE public.orders SET '||assignment||' WHERE id=1';
     RAISE EXCEPTION 'Employee changed protected field: %',assignment;
   EXCEPTION WHEN insufficient_privilege THEN NULL;
   END;
 END LOOP;
 BEGIN
   INSERT INTO public.orders(id,payment_status) VALUES(2,'pagado');
   RAISE EXCEPTION 'Employee created a paid order';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $$;
SELECT set_config('request.test_uid','11111111-1111-4111-8111-111111111111',false);
UPDATE public.orders SET payment_status='pagado' WHERE id=1;
DO $$ BEGIN
 IF (SELECT payment_status FROM public.orders WHERE id=1) <> 'pagado' THEN RAISE EXCEPTION 'Super Admin could not confirm'; END IF;
END $$;
SELECT set_config('request.test_uid','',false);
SELECT set_config('request.test_role','service_role',false);
INSERT INTO public.orders(id,payment_status) VALUES(3,'pagado');
DO $$ BEGIN
 IF (SELECT payment_status FROM public.orders WHERE id=3) <> 'pagado' THEN RAISE EXCEPTION 'Gateway could not confirm'; END IF;
END $$;
SELECT set_config('request.test_role','',false);
SET SESSION AUTHORIZATION postgres;
INSERT INTO public.orders(id,payment_status) VALUES(4,'pagado');
DO $$ BEGIN
 IF (SELECT payment_status FROM public.orders WHERE id=4) <> 'pagado' THEN RAISE EXCEPTION 'Trusted import was blocked'; END IF;
END $$;
SELECT 'Payment guard checks passed' AS result;