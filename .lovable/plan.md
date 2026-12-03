# Arreglar la compilación en Cloudflare y dejar la publicación lista

## Qué confirmé en el código (diagnóstico verificado)

1. **Cloudflare tiene razón en la causa del fallo.** El proyecto pide la herramienta de compilación `@lovable.dev/vite-tanstack-config` versión **2.28.0** (`package.json`, línea 86), pero el archivo de versiones congeladas `bun.lock` sigue en **2.27.1** (líneas 76 y 340). Cloudflare instala en modo estricto (`--frozen-lockfile`), ve la diferencia y se detiene en 4 segundos, antes de compilar.
2. **El origen no es el commit que mencionó Cloudflare.** El cambio a 2.28.0 entró en el commit `5e602f3` (actualización automática de la plataforma); el commit "Añade opción para cargar los datos reales…" (`f303737`) solo tocó `.gitignore` y archivos de `selfhost/`. Da igual para la solución, pero es el dato exacto.
3. **Sobre la advertencia de las variables: no hace falta `VITE_SUPABASE_ANON_KEY`.** Todo el código lee `VITE_SUPABASE_PUBLISHABLE_KEY` (navegador) y `SUPABASE_PUBLISHABLE_KEY` (servidor): `src/integrations/supabase/client.ts`, `quoter.server.ts`, `payment-methods.functions.ts`, `seo.server.ts`, `health.ts`, `favicon.ico.ts`. Ningún archivo usa `ANON_KEY`. Lo correcto es **conservar `VITE_SUPABASE_PUBLISHABLE_KEY`** en las variables de compilación (con el valor de la clave anon/publishable de tu Supabase nuevo). Agregar `ANON_KEY` no rompe nada, pero no sirve.
4. **No conviene el "parche rápido"** (`--no-frozen-lockfile`): deja que cada compilación instale versiones distintas sin control. La solución profesional es regenerar el archivo congelado.

## Pasos que haré en modo de construcción

1. Regenerar `bun.lock` para que quede en 2.28.0, sin cambiar ninguna otra versión del proyecto.
2. Comprobar exactamente lo que hace Cloudflare: `bun install --frozen-lockfile` debe pasar sin errores.
3. Compilar la versión para Cloudflare (`bun run build`) y confirmar que se genera `dist/` y `.wrangler/deploy/config.json`, que es lo que usa `npx wrangler deploy`.
4. Ejecutar las 299 pruebas para confirmar que nada se dañó.
5. Actualizar la guía `selfhost/README.md`:
   - Comando de compilación recomendado en Cloudflare: `bun run build` (o el detectado automáticamente) y despliegue `npx wrangler deploy`.
   - Aclarar que la variable se llama `VITE_SUPABASE_PUBLISHABLE_KEY` (no `ANON_KEY`) y que el valor es la clave anon/publishable.
   - Una nota de "si Cloudflare dice *lockfile is frozen*", con la causa y la solución.
6. Los cambios se guardan y la plataforma los sube a tu GitHub; Cloudflare detecta el cambio y compila solo.

## Lo que harás tú después (en Cloudflare)

1. **No aceptar** el parche `--no-frozen-lockfile` ni agregar `VITE_SUPABASE_ANON_KEY` que ofreció Cloudflare.
2. Revisar en **Workers & Pages → will-design-3d → Settings → Build → Variables** que existan: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID`, `VITE_SITE_URL`, `NODE_VERSION=22`.
3. Revisar en **Settings → Variables and Secrets** (del Worker): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` y `SUPABASE_SERVICE_ROLE_KEY` (tipo Secret).
4. Esperar el nuevo build tras el push; debe pasar de "Installing dependencies" a "Building". Si falla, me pegas el nuevo log.
5. Luego seguimos con lo pendiente de Supabase: tu usuario Super Admin (script 02), las URLs de inicio de sesión y copiar las fotos al almacenamiento nuevo.

## Detalles técnicos

- Archivos que cambian: `bun.lock` (regenerado) y `selfhost/README.md` (documentación). No se toca código de la app, base de datos ni `wrangler.jsonc`.
- Verificación: `bun install --frozen-lockfile` en limpio, `bun run build` con preset `cloudflare-module`, `bunx vitest run --maxWorkers=2`.
