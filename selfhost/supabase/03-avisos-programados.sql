-- =====================================================================
-- WILL DESIGN 3D · AVISOS PROGRAMADOS (cola de mensajes de WhatsApp)
-- Ejecutar DESPUÉS de que tu web ya esté publicada en Cloudflare.
-- Cambia TU_DOMINIO por tu dirección real, sin https:// ni barra final
-- (ej.: will-design-3d.tu-usuario.workers.dev o willdesign3d.com).
--
-- Frecuencia: cada 15 minutos = 96 ejecuciones al día (gratis en Supabase).
-- Si prefieres cada hora (24 al día), cambia '*/15 * * * *' por '0 * * * *'.
-- =====================================================================

-- Borra la tarea si ya existía (para poder volver a ejecutar este archivo)
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'procesar-avisos';

SELECT cron.schedule(
  'procesar-avisos',
  '*/15 * * * *',
  $cmd$
  SELECT net.http_post(
    url := 'https://TU_DOMINIO/api/public/hooks/process-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT secret FROM private.cron_secret LIMIT 1)
    ),
    body := '{}'::jsonb
  );
  $cmd$
);

-- Verificación: debe aparecer 'procesar-avisos'
SELECT jobid, jobname, schedule FROM cron.job;
