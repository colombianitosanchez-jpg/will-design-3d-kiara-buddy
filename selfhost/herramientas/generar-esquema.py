# Regenera selfhost/supabase/01-base-de-datos-completa.sql leyendo la base de datos real (solo lectura).
# Uso (desde Lovable, con acceso psql): python3 selfhost/herramientas/generar-esquema.py
import subprocess, json
def q(sql):
    out = subprocess.run(["psql","-At","-c",f"select coalesce(json_agg(_r),'[]') from ({sql}) _r"],capture_output=True,text=True,check=True).stdout
    return json.loads(out)
SCH=("public","private")
L=[]
w=L.append
w("""-- =====================================================================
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
""")
# enums
w("-- ---------- Tipos ----------")
for e in q("""select t.typname n, array_agg(e.enumlabel order by e.enumsortorder) v from pg_type t join pg_enum e on e.enumtypid=t.oid
 where t.typnamespace='public'::regnamespace group by 1 order by 1"""):
    vals=",".join("'"+x.replace("'","''")+"'" for x in e["v"])
    w(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname='{e['n']}' AND typnamespace='public'::regnamespace) THEN CREATE TYPE public.{e['n']} AS ENUM ({vals}); END IF; END $$;")
    for x in e["v"]:
        w(f"ALTER TYPE public.{e['n']} ADD VALUE IF NOT EXISTS '{x}';")
# early cleanup
w("\n-- ---------- Limpieza de intentos anteriores ----------")
w("""-- Se borran las reglas previas de las tablas de la app para dejar exactamente las vigentes.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname IN ('public','private') LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END $$;""")

funcs=q("""select n.nspname s, p.proname n, pg_get_function_identity_arguments(p.oid) a, pg_get_functiondef(p.oid) d,
 coalesce((select json_agg(json_build_object('g', case when x.grantee=0 then 'PUBLIC' else x.grantee::regrole::text end)) from aclexplode(p.proacl) x where x.privilege_type='EXECUTE'),'null') acl
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('public','private') and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') order by 1,2""")
live_sigs=sorted(f'{f["s"]}.{f["n"]}' for f in funcs)
w("DO $$ DECLARE r record; BEGIN\n  FOR r IN SELECT p.oid::regprocedure AS sig, n.nspname||'.'||p.proname AS nm FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace\n    WHERE n.nspname IN ('public','private') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')\n      AND n.nspname||'.'||p.proname NOT IN ("+",".join("'"+x+"'" for x in live_sigs)+") LOOP\n    EXECUTE 'DROP FUNCTION IF EXISTS '||r.sig||' CASCADE';\n  END LOOP;\nEND $$;")
for f in funcs:
    w(f["d"].rstrip()+";\n")
# tables
w("-- ---------- Tablas ----------")
tables=q("""select n.nspname s, c.relname n, c.oid o, c.relrowsecurity rls, c.relforcerowsecurity frls,
 coalesce((select json_agg(json_build_object('g', case when x.grantee=0 then 'PUBLIC' else x.grantee::regrole::text end,'p',x.privilege_type)) from aclexplode(c.relacl) x),'[]') acl
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and n.nspname in ('public','private') order by 1,2""")
for t in tables:
    cols=q(f"""select a.attname n, format_type(a.atttypid,a.atttypmod) ty, a.attnotnull nn, pg_get_expr(d.adbin,d.adrelid) df, a.attidentity idn
     from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
     where a.attrelid={t['o']} and a.attnum>0 and not a.attisdropped order by a.attnum""")
    def coldef(c):
        s=f'"{c["n"]}" {c["ty"]}'
        if c["idn"]: s+=" GENERATED "+("ALWAYS" if c["idn"]=="a" else "BY DEFAULT")+" AS IDENTITY"
        elif c["df"]: s+=f" DEFAULT {c['df']}"
        if c["nn"]: s+=" NOT NULL"
        return s
    fq=f'{t["s"]}.{t["n"]}'
    w(f"CREATE TABLE IF NOT EXISTS {fq} (\n  "+",\n  ".join(coldef(c) for c in cols)+"\n);")
    for c in cols:
        w(f"ALTER TABLE {fq} ADD COLUMN IF NOT EXISTS {coldef(c)};")
        ty=c["ty"].replace("'","''")
        w(f"""DO $$ BEGIN IF (SELECT format_type(atttypid,atttypmod) FROM pg_attribute WHERE attrelid='{fq}'::regclass AND attname='{c['n']}') <> '{ty}' THEN ALTER TABLE {fq} ALTER COLUMN "{c['n']}" DROP DEFAULT; ALTER TABLE {fq} ALTER COLUMN "{c['n']}" TYPE {c['ty']} USING "{c['n']}"::text::{c['ty']}; END IF; END $$;""")
        if c["df"] and not c["idn"]:
            w(f'ALTER TABLE {fq} ALTER COLUMN "{c["n"]}" SET DEFAULT {c["df"]};')
    w("")
# constraints (non-FK then FK)
w("-- ---------- Llaves y restricciones ----------")
cons=q("""select n.nspname s, c.relname t, k.conname cn, pg_get_constraintdef(k.oid) d, k.contype ct
 from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','private') and k.contype in ('p','u','c','x','f') order by (k.contype='f'), 1,2,3""")
for k in cons:
    fq=f'{k["s"]}.{k["t"]}'
    d=k["d"].replace("'","''")
    if k["ct"]=='p':
        # skip if table already has any PK
        w(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='{fq}'::regclass AND contype='p') THEN EXECUTE 'ALTER TABLE {fq} ADD CONSTRAINT \"{k['cn']}\" {d}'; END IF; END $$;")
    else:
        w(f"DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='{fq}'::regclass AND conname='{k['cn']}') THEN EXECUTE 'ALTER TABLE {fq} ADD CONSTRAINT \"{k['cn']}\" {d}'; END IF; END $$;")
# indexes
w("\n-- ---------- Índices ----------")
for i in q("""select pg_get_indexdef(i.indexrelid) d from pg_index i join pg_class c on c.oid=i.indrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','private') and not exists (select 1 from pg_constraint k where k.conindid=i.indexrelid) order by 1"""):
    d=i["d"].replace("CREATE UNIQUE INDEX ","CREATE UNIQUE INDEX IF NOT EXISTS ",1).replace("CREATE INDEX ","CREATE INDEX IF NOT EXISTS ",1)
    w(d+";")
# triggers
w("\n-- ---------- Disparadores (triggers) ----------")
w("DO $$ DECLARE r record; BEGIN\n  FOR r IN SELECT tg.tgname, c.oid::regclass AS rel FROM pg_trigger tg JOIN pg_class c ON c.oid=tg.tgrelid WHERE c.relnamespace IN ('public'::regnamespace,'private'::regnamespace) AND NOT tg.tgisinternal LOOP\n    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %s', r.tgname, r.rel);\n  END LOOP;\nEND $$;")
for tg in q("""select n.nspname s, c.relname t, tg.tgname g, pg_get_triggerdef(tg.oid) d from pg_trigger tg join pg_class c on c.oid=tg.tgrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','private') and not tg.tgisinternal order by 1,2,3"""):
    w(f'DROP TRIGGER IF EXISTS "{tg["g"]}" ON {tg["s"]}.{tg["t"]};')
    w(tg["d"]+";")
# RLS + policies
w("\n-- ---------- Seguridad por filas (RLS) y reglas de acceso ----------")

for t in tables:
    fq=f'{t["s"]}.{t["n"]}'
    if t["rls"]: w(f"ALTER TABLE {fq} ENABLE ROW LEVEL SECURITY;")
    if t["frls"]: w(f"ALTER TABLE {fq} FORCE ROW LEVEL SECURITY;")
def pol(p):
    s=f'CREATE POLICY "{p["policyname"]}" ON {p["schemaname"]}.{p["tablename"]} AS {p["permissive"]} FOR {p["cmd"]} TO {", ".join(p["roles"])}'
    if p["qual"]: s+=f" USING ({p['qual']})"
    if p["with_check"]: s+=f" WITH CHECK ({p['with_check']})"
    return s+";"
for p in q("select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies where schemaname in ('public','private') order by 1,2,3"):
    w(pol(p))
# grants
w("\n-- ---------- Permisos de acceso (GRANT) ----------")
ROLES=("anon","authenticated","service_role")
for t in tables:
    fq=f'{t["s"]}.{t["n"]}'
    w(f"REVOKE ALL ON {fq} FROM PUBLIC, anon, authenticated;")
    by={}
    for a in t["acl"]:
        if a["g"] in ROLES and a["p"]!="MAINTAIN": by.setdefault(a["g"],[]).append(a["p"])
    for g,ps in by.items():
        w(f"GRANT {', '.join(sorted(set(ps)))} ON {fq} TO {g};")
for f in funcs:
    sig=f'{f["s"]}.{f["n"]}({f["a"]})'
    if f["acl"] is None: continue
    w(f"REVOKE ALL ON FUNCTION {sig} FROM PUBLIC, anon, authenticated;")
    gs=sorted({a["g"] for a in f["acl"] if a["g"] in ROLES+("PUBLIC",)})
    if gs: w(f"GRANT EXECUTE ON FUNCTION {sig} TO {', '.join(gs)};")
# storage
w("\n-- ---------- Almacenamiento de archivos (buckets) ----------")
for b in q("select id,name,public,file_size_limit,allowed_mime_types from storage.buckets order by id"):
    lim="NULL" if b["file_size_limit"] is None else str(b["file_size_limit"])
    mt="NULL" if not b["allowed_mime_types"] else "ARRAY["+",".join("'"+m+"'" for m in b["allowed_mime_types"])+"]"
    w(f"INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES ('{b['id']}','{b['name']}',{str(b['public']).lower()},{lim},{mt}) ON CONFLICT (id) DO UPDATE SET public=EXCLUDED.public, file_size_limit=EXCLUDED.file_size_limit, allowed_mime_types=EXCLUDED.allowed_mime_types;")
w("""-- Quitar reglas demasiado abiertas de intentos anteriores:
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
DROP POLICY IF EXISTS "Panel users delete access" ON storage.objects;""")
for p in q("select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies where schemaname='storage' and tablename='objects' order by policyname"):
    w(f'DROP POLICY IF EXISTS "{p["policyname"]}" ON storage.objects;')
    w(pol(p))
w("""
-- ---------- Clave secreta del aviso programado ----------
INSERT INTO private.cron_secret (id, secret) VALUES (true, encode(extensions.gen_random_bytes(32), 'hex')) ON CONFLICT (id) DO NOTHING;

-- ---------- Verificación ----------
SELECT count(*) AS tablas_publicas FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE';
""")
open(__import__("sys").argv[1] if len(__import__("sys").argv)>1 else "selfhost/supabase/01-base-de-datos-completa.sql","w").write("\n".join(L)+"\n")
print(len(tables),"tables",len(funcs),"funcs")
