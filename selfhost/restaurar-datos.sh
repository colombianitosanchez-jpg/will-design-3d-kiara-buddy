#!/usr/bin/env bash
# =====================================================================
# WILL DESIGN 3D · Copia TODOS tus datos (productos, contenido, pedidos,
# cotizaciones, usuarios y contraseñas) desde la copia que exporta Lovable
# a tu Supabase nuevo.
#
# Requisitos: Docker (GitHub Codespaces ya lo trae) y haber ejecutado antes
# selfhost/supabase/01-base-de-datos-completa.sql en tu Supabase.
#
# Uso:
#   export NEW_DB_URL='postgresql://postgres.TUREF:TU_CLAVE@aws-0-XX.pooler.supabase.com:5432/postgres'
#   bash selfhost/restaurar-datos.sh ruta/al/archivo.backup
# =====================================================================
set -euo pipefail

BACKUP="${1:-}"
if [[ -z "$BACKUP" || ! -f "$BACKUP" ]]; then
  echo "Uso: bash selfhost/restaurar-datos.sh ruta/al/archivo.backup"; exit 1
fi
if [[ -z "${NEW_DB_URL:-}" ]]; then
  echo "Falta NEW_DB_URL (Supabase → Connect → Session pooler → URI, con tu contraseña)."; exit 1
fi
command -v docker >/dev/null || { echo "Necesitas Docker (en Codespaces ya viene)."; exit 1; }

DIR="$(cd "$(dirname "$BACKUP")" && pwd)"
FILE="$(basename "$BACKUP")"
PG="docker run --rm -i -v $DIR:/w -w /w postgres:17"

echo "1/4 Leyendo la copia de Lovable…"
$PG pg_restore --data-only --no-owner --no-privileges -n public -f /w/_datos_public.sql "/w/$FILE"
$PG pg_restore --data-only --no-owner --no-privileges -n auth -t users -t identities -f /w/_datos_auth.sql "/w/$FILE"

COUNT_USERS=$($PG psql "$NEW_DB_URL" -Atc "select count(*) from auth.users")
COUNT_ROWS=$($PG psql "$NEW_DB_URL" -Atc "select coalesce(sum(n_live_tup),0) from pg_stat_user_tables where schemaname='public'")
echo "Tu Supabase nuevo tiene ahora: $COUNT_USERS usuarios y ~$COUNT_ROWS filas."
if [[ "$COUNT_USERS" != "0" || "$COUNT_ROWS" != "0" ]]; then
  echo "Para copiar sin duplicados hay que VACIAR primero los datos del Supabase NUEVO"
  echo "(no toca Lovable). Los usuarios de prueba que creaste allí se borrarán."
  read -r -p "¿Vaciar el Supabase nuevo y continuar? escribe SI: " OK
  [[ "$OK" == "SI" ]] || { echo "Cancelado."; exit 1; }
  $PG psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    EXECUTE format('TRUNCATE TABLE public.%I CASCADE', r.tablename);
  END LOOP;
END $$;
DELETE FROM auth.users;
SQL
fi

echo "2/4 Copiando usuarios y contraseñas…"
$PG psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -q --single-transaction \
  -c "SET session_replication_role = replica" -f /w/_datos_auth.sql

echo "3/4 Copiando productos, contenido, pedidos y configuración…"
$PG psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -q --single-transaction \
  -c "SET session_replication_role = replica" -f /w/_datos_public.sql

echo "4/4 Verificando…"
$PG psql "$NEW_DB_URL" -c "select (select count(*) from auth.users) usuarios, (select count(*) from public.products) productos, (select count(*) from public.orders) pedidos, (select count(*) from public.site_content) contenidos, (select count(*) from public.user_roles where role='super_admin' and is_active) super_admins"

rm -f "$DIR/_datos_public.sql" "$DIR/_datos_auth.sql"
echo "Listo. Siguiente paso: node selfhost/migrar-imagenes.mjs"
