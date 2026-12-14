-- =====================================================================
-- WILL DESIGN 3D · ENDURECIMIENTO OPCIONAL DE PRIVILEGIOS EN SUPABASE
-- =====================================================================
-- Script idempotente y 100% compatible con la web actual en Cloudflare
-- y con el cron de avisos programados (03-avisos-programados.sql).
--
-- Qué hace:
-- 1. Aplica principio de mínimo privilegio sobre tablas de secretos
--    (`integration_secrets` y `llm_providers`), revocando permisos de
--    tabla a `PUBLIC`, `anon` y `authenticated`, dejando acceso solo a
--    `service_role` (que usan las funciones de servidor).
-- 2. Mantiene RLS habilitado sobre ambas tablas y asegura que `private`
--    siga inaccesible para `anon`.
-- 3. Refuerza `public.verify_cron_secret(_secret text)` comparando
--    resúmenes SHA-256 sin romper `private.cron_secret` ni `pg_cron`.
--
-- Cómo usarlo: ejecutar en Supabase -> SQL Editor -> New query -> Run.
-- =====================================================================

-- 1. Defensa en profundidad: solo service_role opera secretos de integraciones e IA
ALTER TABLE public.integration_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.llm_providers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.integration_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.integration_secrets TO service_role;

REVOKE ALL ON TABLE public.llm_providers FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.llm_providers TO service_role;

-- 2. Reforzar verify_cron_secret manteniendo 100% de compatibilidad con pg_cron
CREATE OR REPLACE FUNCTION public.verify_cron_secret(_secret text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'private', 'extensions', 'public'
AS $function$
  SELECT CASE
    WHEN _secret IS NULL OR length(trim(_secret)) = 0 THEN false
    ELSE EXISTS (
      SELECT 1
      FROM private.cron_secret
      WHERE extensions.digest(secret, 'sha256') = extensions.digest(_secret, 'sha256')
    )
  END
$function$;

REVOKE ALL ON FUNCTION public.verify_cron_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_cron_secret(text) TO service_role;
