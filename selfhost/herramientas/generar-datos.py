import subprocess, json
order = ["brands","categories","attributes","attribute_values","category_attributes","payment_methods",
 "products","product_attribute_values","quoter_services","quoter_fields","site_services","menu_items",
 "hero_carousel","knowledge_base","message_templates","messaging_settings","notification_settings",
 "pricing_rules","admin_settings","site_content","llm_providers","orders","order_items","quotes","saved_quotes"]
pk = {"site_content":"key"}
out = ["-- WILL DESIGN 3D · Carga de datos reales al Supabase nuevo",
"-- Ejecuta ANTES 01-base-de-datos-completa.sql. Se puede ejecutar varias veces: no duplica filas.",
"-- No incluye: contraseñas/usuarios (créalos de nuevo), roles (usa 02-hacerme-super-admin.sql),",
"-- secretos de Telegram ni claves de IA (vuelve a escribirlos en el panel), historial de deshacer ni cola de avisos.",
"BEGIN;", "SET LOCAL statement_timeout = 0;"]
counts={}
for t in order:
    cols = "*"
    q = f"select coalesce(json_agg(x),'[]') from (select * from public.{t}) x"
    if t=="llm_providers":
        q = "select coalesce(json_agg(x),'[]') from (select id,name,base_url,model,null::text as api_key,priority,false as is_active,created_at,updated_at,temperature,system_prompt,max_tokens from public.llm_providers) x"
    data = subprocess.run(["psql","-Atc",q],capture_output=True,text=True,check=True).stdout.strip()
    n = len(json.loads(data)); counts[t]=n
    if n==0: continue
    tag = "$wd3d$"; assert tag not in data
    out.append(f"\n-- {t}: {n} filas")
    out.append(f"INSERT INTO public.{t} SELECT * FROM json_populate_recordset(NULL::public.{t}, {tag}{data}{tag}::json) ON CONFLICT ({pk.get(t,'id')}) DO NOTHING;")
out.append("\nCOMMIT;")
out.append("SELECT " + ", ".join(f"(SELECT count(*) FROM public.{t}) AS {t}" for t in ["products","categories","brands","site_content","hero_carousel","quoter_services","orders"]) + ";")
open("/mnt/documents/04-cargar-todos-los-datos.sql","w").write("\n".join(out)+"\n")
print(counts)
