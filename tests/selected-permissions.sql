-- Isolated PostgreSQL only; never run the fixtures on production.
\set ON_ERROR_STOP on
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA private, auth TO authenticated;
GRANT USAGE ON SCHEMA auth TO anon;
CREATE TYPE public.app_role AS ENUM ('admin','staff');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('test.role',true) $$;
CREATE FUNCTION private.is_super_admin(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE($1 = '11111111-1111-4111-8111-111111111111'::uuid,false) $$;
CREATE FUNCTION private.has_role(uuid,public.app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE($1 IS NOT NULL AND ($2='staff' OR private.is_super_admin($1)),false) $$;
CREATE TABLE products(id int PRIMARY KEY, price_cop int, description text, custom_buttons jsonb, stock int, variants jsonb, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE orders(id int PRIMARY KEY, total_cop int, status text, created_at timestamptz DEFAULT now());
CREATE TABLE order_items(id int PRIMARY KEY, unit_price_cop int);
CREATE TABLE quotes(id int PRIMARY KEY, status text, created_at timestamptz DEFAULT now());
CREATE TABLE notifications_queue(id int, message text, scheduled_for timestamptz);
CREATE TABLE llm_providers(id int, api_key text);
CREATE TABLE integration_secrets(key text PRIMARY KEY, value text);
CREATE TABLE hero_carousel(id int, is_active boolean, image_url text);
CREATE TABLE quoter_services(id uuid, is_active boolean);
CREATE TABLE quoter_fields(id int, service_id uuid, is_active boolean);
GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated,service_role;
GRANT SELECT ON integration_secrets,llm_providers,notifications_queue,quoter_fields,quoter_services,hero_carousel TO anon;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
CREATE POLICY "products staff write" ON products FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "products admin write" ON products FOR ALL TO authenticated USING (private.is_super_admin(auth.uid())) WITH CHECK (private.is_super_admin(auth.uid()));
CREATE POLICY "products read" ON products FOR SELECT TO authenticated USING (true);
ALTER TABLE hero_carousel ENABLE ROW LEVEL SECURITY;
CREATE POLICY "legacy staff write" ON hero_carousel FOR ALL TO authenticated USING(true) WITH CHECK(true);
CREATE POLICY "public read" ON hero_carousel FOR SELECT USING(is_active);
ALTER TABLE quoter_fields ENABLE ROW LEVEL SECURITY;
CREATE POLICY "quoter_fields_public_read" ON quoter_fields FOR SELECT USING(is_active);
CREATE POLICY "legacy read" ON quoter_fields FOR SELECT USING(true);
\ir ../selfhost/supabase/05-permisos-seguridad.sql
-- Apply twice to verify safe repeated execution.
\ir ../selfhost/supabase/05-permisos-seguridad.sql
INSERT INTO products VALUES(1,10000,'real','[]',10,'[{"id":"v1","stock":5,"price_cop":12000}]');
INSERT INTO products VALUES(2,5000,'sin-variantes','[]',3,NULL);
INSERT INTO orders(id,total_cop,status) VALUES(1,10000,'enviado');
INSERT INTO orders(id,total_cop,status) VALUES(4,10000,'cancelado');
INSERT INTO quotes(id,status) VALUES(1,'pendiente');
INSERT INTO hero_carousel VALUES(1,true,'real');
INSERT INTO quoter_services VALUES('11111111-1111-4111-8111-111111111111',false),('22222222-2222-4222-8222-222222222222',true);
INSERT INTO quoter_fields VALUES(1,'11111111-1111-4111-8111-111111111111',true),(2,'22222222-2222-4222-8222-222222222222',true);
SET ROLE authenticated;
SELECT set_config('test.uid','33333333-3333-4333-8333-333333333333',false),set_config('test.role','authenticated',false);
UPDATE products SET stock=12, variants='[{"id":"v1","stock":8,"price_cop":12000}]' WHERE id=1;
UPDATE products SET stock=4 WHERE id=2;
DO $$ DECLARE patch text; BEGIN
 IF (SELECT stock FROM products WHERE id=1) <> 12 THEN RAISE EXCEPTION 'Stock blocked'; END IF;
 IF (SELECT stock FROM products WHERE id=2) <> 4 THEN RAISE EXCEPTION 'Null-variants stock blocked'; END IF;
 FOREACH patch IN ARRAY ARRAY[
  'price_cop=1',
  'description=''fake''',
  'custom_buttons=''[{"url":"fake"}]''',
  'variants=''[{"id":"v1","stock":8,"price_cop":1}]''',
  'variants=''[{"id":"v1","stock":8,"price_cop":12000,"custom_buttons":[{"url":"evil"}]}]''',
  'stock=-1',
  'variants=''[{"id":"v1","stock":1.5,"price_cop":12000}]'''
 ] LOOP
  BEGIN EXECUTE 'UPDATE products SET '||patch||' WHERE id=1'; RAISE EXCEPTION 'Protected product changed: %',patch;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
 BEGIN INSERT INTO products(id,price_cop,description,stock) VALUES(99,1,'emp',1); RAISE EXCEPTION 'Employee product insert accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN DELETE FROM products WHERE id=1; RAISE EXCEPTION 'Employee product delete accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE orders SET created_at='2000-01-01' WHERE id=1; RAISE EXCEPTION 'Order date changed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE quotes SET created_at='2000-01-01' WHERE id=1; RAISE EXCEPTION 'Quote date changed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE orders SET status='empacando' WHERE id=1; RAISE EXCEPTION 'Backward status accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN UPDATE orders SET status='pendiente' WHERE id=4; RAISE EXCEPTION 'Canceled order reopened'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO orders(id,total_cop,status) VALUES(2,1,'pendiente'); RAISE EXCEPTION 'Untrusted order created'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN INSERT INTO order_items VALUES(1,1); RAISE EXCEPTION 'Untrusted item created'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM api_key FROM llm_providers; RAISE EXCEPTION 'Key exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM value FROM integration_secrets; RAISE EXCEPTION 'Secret exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM message FROM notifications_queue; RAISE EXCEPTION 'Message exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE hero_carousel SET image_url='fake' WHERE id=1;
 IF (SELECT image_url FROM hero_carousel WHERE id=1) <> 'real' THEN RAISE EXCEPTION 'Employee carousel update accepted'; END IF;
END $$;
UPDATE orders SET status='entregado' WHERE id=1;
DO $$ BEGIN
 BEGIN UPDATE orders SET status='enviado' WHERE id=1; RAISE EXCEPTION 'Delivered order reopened'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('test.uid','11111111-1111-4111-8111-111111111111',false);
UPDATE products SET price_cop=15000,description='owner' WHERE id=1;
UPDATE hero_carousel SET image_url='owner' WHERE id=1;
DO $$ BEGIN
 IF (SELECT price_cop FROM products WHERE id=1) <> 15000 THEN RAISE EXCEPTION 'Owner price blocked'; END IF;
 IF (SELECT image_url FROM hero_carousel WHERE id=1) <> 'owner' THEN RAISE EXCEPTION 'Owner carousel blocked'; END IF;
END $$;
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN
 IF (SELECT count(*) FROM quoter_fields) <> 1 THEN RAISE EXCEPTION 'Hidden calculator questions exposed'; END IF;
 BEGIN PERFORM value FROM integration_secrets; RAISE EXCEPTION 'Secret exposed to anon'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM api_key FROM llm_providers; RAISE EXCEPTION 'Key exposed to anon'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM message FROM notifications_queue; RAISE EXCEPTION 'Message exposed to anon'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET ROLE service_role;
INSERT INTO orders(id,total_cop,status) VALUES(3,10000,'pendiente');
INSERT INTO order_items VALUES(3,10000);
SELECT 'Selected permission checks passed' AS result;