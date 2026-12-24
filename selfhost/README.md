# Will Design 3D · Guía para alojar la web por tu cuenta (Supabase + Cloudflare, gratis)

Todo lo que necesitas está en esta carpeta `selfhost/`. Sigue los pasos **en orden**.
Tiempo aproximado: 30–45 minutos.

| Archivo | Para qué sirve |
| --- | --- |
| `supabase/01-base-de-datos-completa.sql` | Crea las 29 tablas, funciones, reglas de seguridad, permisos y contenedores de archivos. Es una copia exacta de la base de datos real (no de los archivos viejos de migraciones, que estaban incompletos). |
| `restaurar-datos.sh` | Copia tus datos (productos, contenido, pedidos, usuarios y contraseñas) desde la copia que exporta Lovable. |
| `migrar-imagenes.mjs` | Copia tus fotos, videos y GIF al Supabase nuevo y actualiza sus direcciones. |
| `supabase/02-hacerme-super-admin.sql` | Solo si no restauraste usuarios: te da acceso total al panel. |
| `supabase/03-avisos-programados.sql` | Activa el envío automático de la cola de avisos cada 15 minutos. |
| `supabase/04-endurecimiento-opcional.sql` | Script opcional de mínimo privilegio (revoca permisos de `anon` en secretos y refuerza `verify_cron_secret`). |
| `supabase/05-permisos-seguridad.sql` | Correcciones de seguridad seleccionadas: ejecutar tras 01; reserva precios y contenido al Super Admin, creación de pedidos al servidor, y protege fechas, claves de IA y mensajes. |

> ⚠️ No uses `supabase/migrations/` ni los archivos SQL que te di antes: les faltaban tablas
> (`site_services`, `messaging_settings`, `message_templates`) y abrían los contenedores de fotos al público.

---

## Paso 0 · Descargar la copia de tus datos desde Lovable

1. En Lovable: **More → Database → Manage → Settings → Export data**.
2. Cuando llegue el correo, descárgala desde **More → Storage**. Es un archivo `.backup`
   (incluye datos, usuarios y contraseñas; **no** incluye fotos, de eso se encarga el paso 3).
3. Súbelo a tu Codespace (arrástralo a la lista de archivos), por ejemplo a la raíz del proyecto.

> La exportación solo se puede hacer una vez cada 24 horas.

## Paso 1 · Crear la estructura en Supabase

1. Supabase → **SQL Editor → New query**.
2. Abre `selfhost/supabase/01-base-de-datos-completa.sql`, copia **todo**, pégalo y pulsa **Run**.
3. Al final debe mostrar `tablas_publicas = 29`.

Funciona aunque ya hayas corrido intentos anteriores: completa lo que falta, corrige columnas
y deja las reglas de seguridad iguales a las de la web actual. Puedes ejecutarlo dos veces sin problema.

### Correcciones seleccionadas de seguridad (24 de diciembre de 2026)

Después de crear la estructura, ejecuta `selfhost/supabase/05-permisos-seguridad.sql` completo en una nueva consulta del SQL Editor de tu base propia. Si el sitio ya está instalado, ejecuta solo 05; no hace falta reinstalar ni volver a importar datos. Haz primero una copia de seguridad.

Este script se probó en PostgreSQL aislado, incluyendo ejecución repetida, stock de empleados y permisos del Super Admin. No se aplicó a la base real desde Lovable porque su conexión administrativa no estaba disponible; por eso los avisos asociados siguen pendientes. No renueva ni revoca imágenes antiguas.

**Nuevas subidas de medios públicos (retrocompatible):** las nuevas imágenes y videos del catálogo, carrusel, marca, Kiara y contenido se suben mediante `src/lib/media-upload.ts` y se sirven por `/api/public/media/<bucket>/<ruta>` (lista blanca estricta: `product-images` y `site-media` bajo `stats/`, `hero/` y `content/`), sin generar nuevos enlaces firmados de 1 o 10 años. Los QR de pago (`qr/`) y archivos de cotización (`quote-files`) siguen aislados en rutas privadas. Las URLs firmadas antiguas guardadas en la base de datos siguen funcionando intactas hasta que autorices su migración gradual.

## Paso 2 · Copiar tus datos

**Opción fácil (sin terminal):** si no puedes exportar desde Lovable, pide el archivo
`04-cargar-todos-los-datos.sql` (lo genera `herramientas/generar-datos.py`). Ábrelo con el Bloc de notas,
cópialo todo, pégalo en **SQL Editor → New query** y pulsa **Run**. Carga productos, contenido, pedidos y
cotizaciones; se puede ejecutar dos veces sin duplicar. No incluye usuarios ni contraseñas (créalos de nuevo
y usa `02-hacerme-super-admin.sql`) ni claves de Telegram o IA (vuelve a escribirlas en el panel).
Este archivo trae datos de clientes: **no lo subas a GitHub**.

**Opción con terminal (incluye usuarios y contraseñas):**


1. Supabase → botón **Connect** (arriba) → **Session pooler** → copia la **URI** y cambia
   `[YOUR-PASSWORD]` por la contraseña de tu base de datos.
   (Usa *Session pooler*, no *Direct connection*: Codespaces no soporta la conexión directa.)
2. En la terminal del Codespace:

```bash
export NEW_DB_URL='postgresql://postgres.TUREF:TUCLAVE@aws-0-XX.pooler.supabase.com:5432/postgres'
bash selfhost/restaurar-datos.sh ./NOMBRE-DEL-ARCHIVO.backup
```

Si tu Supabase nuevo ya tiene datos o usuarios de prueba, el script te pedirá escribir `SI`
para vaciarlo primero (solo el nuevo; Lovable no se toca). Al final muestra cuántos productos,
pedidos y usuarios quedaron. Tus cuentas y contraseñas de siempre seguirán funcionando.

## Paso 3 · Copiar fotos, videos y GIF

Supabase → **Project Settings → API Keys** → copia la **secret key** (o `service_role`).

```bash
npm install
export NEW_SUPABASE_URL='https://TUREF.supabase.co'
export NEW_SUPABASE_SERVICE_ROLE_KEY='LA_SECRET_KEY'
export SOURCE_SUPABASE_URL='https://ORIGEN_AUTORIZADO.supabase.co'
node selfhost/migrar-imagenes.mjs
```

El origen debe ser el alojamiento original de las imágenes, elegido explícitamente. Solo se copian columnas de medios, nunca notas de clientes; no se sobrescriben objetos existentes. El script no revoca enlaces antiguos.

Al terminar dice cuántos archivos copió. Si alguno falla, aparece en la lista: descárgalo en Lovable
desde **More → Storage** y súbelo en Supabase → **Storage** al mismo contenedor y ruta.
Los archivos que mandan los clientes con las cotizaciones (`quote-files`) no tienen dirección guardada,
así que también se copian a mano por ese mismo camino (son pocos).

## Paso 4 · Configurar el inicio de sesión en Supabase

### URLs de redirección (Authentication → URL Configuration)

- **Site URL:** tu dirección final (por ejemplo `https://willdesign3d.com` o `https://will-design-3d.jaxxxc.workers.dev`).
- **Redirect URLs:** agrega explícitamente:
  - `https://<dominio>/reset-password`
  - `https://<dominio>/**`

### Configuración de Brevo SMTP en Supabase

El correo gratuito por defecto de Supabase tiene un límite muy bajo por hora. Para usar **Brevo** de forma confiable en registros, confirmaciones y recuperación de contraseñas:

1. **Valida el remitente en Brevo:** abre **Senders, Domains & IPs → Senders** y verifica el correo (o dominio con SPF/DKIM) que usarás como remitente.
2. **Obtén tu clave SMTP (no la clave de tu cuenta web):** entra en **Transactional → Settings → SMTP** (o **SMTP & API → SMTP**), copia tu **SMTP Login / Usuario** y genera una **SMTP Key**.
3. **Configura Custom SMTP en Supabase:** ve a **Authentication → Emails → SMTP Settings**, activa **Custom SMTP** y completa:
   - **Host:** `smtp-relay.brevo.com`
   - **Port:** `587` (**TLS / STARTTLS:** Activado)
   - **Username:** el correo/identificador SMTP de Brevo (tal como figura en la pantalla SMTP de Brevo).
   - **Password:** la **clave SMTP** generada en Brevo (*Transactional → Settings → SMTP*), **nunca** la contraseña con la que inicias sesión en la web de Brevo.
   - **Sender email:** debe coincidir obligatoriamente con un remitente validado en Brevo (**Senders & IPs**).
   - **Sender name:** `Will Design 3D`.
4. **Plantillas de correo en Supabase (Authentication → Email Templates):**
   - Abre **Reset Password** (y **Confirm Signup** si usas confirmación por correo) y verifica que el botón/enlace apunte exactamente a `{{ .ConfirmationURL }}`.
5. **Prueba y diagnóstico rápido:**
   - Prueba desde `/recuperar-contrasena` o desde `/panel/equipo` (*Enviar correo de restablecimiento*). El enlace abre `/reset-password` en el mismo dominio (compatible tanto con flujo hash `#type=recovery` como con PKCE `?code=`).
   - Si aparece error al enviar, revisa **Supabase → Logs → Auth Logs** (código SMTP) y **Brevo → Transactional → Logs**:
     - `535 Authentication failed`: estás usando la contraseña web de Brevo o un usuario SMTP incorrecto en lugar de la SMTP Key.
     - `550` / *Invalid sender*: el *Sender email* en Supabase no coincide con un remitente verificado en Brevo.
     - Cuenta pausada: las cuentas nuevas de Brevo a veces requieren validar el servicio **Transactional / SMTP** antes del primer envío.

Desde **/panel/equipo**, un Super Admin puede crear cuentas activas (*Crear integrante*) y reenviar el correo para establecer contraseña. Cada integrante puede cambiar la suya desde **Mi contraseña** en el panel.


## Paso 5 · Publicar la web en Cloudflare (Workers)

La web necesita servidor (pagos, Kiara, avisos), por eso se publica como **Worker**, no como página estática.

1. Cloudflare → **Workers & Pages → Create → Workers → Import a repository** → elige tu repositorio.
2. Configuración de compilación:
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
   - **Root directory:** `/` (vacío)
3. **Build variables** (se usan al compilar; las que empiezan por `VITE_` van aquí):

| Nombre | Valor |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://TUREF.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | tu *publishable key* (o la `anon`; el nombre de la variable debe ser este, el código no lee `VITE_SUPABASE_ANON_KEY`) |
| `VITE_SUPABASE_PROJECT_ID` | `TUREF` |
| `VITE_SITE_URL` | tu dirección final, ej. `https://willdesign3d.com` (enlaces de WhatsApp, Telegram, SEO y pagos) |
| `NODE_VERSION` | `22` |

4. Después del primer despliegue: tu Worker → **Settings → Variables and Secrets** (variables del servidor):

| Nombre | Tipo | Valor |
| --- | --- | --- |
| `SUPABASE_URL` | Text | `https://TUREF.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Text | tu *publishable key* |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret** | tu *secret key* |
| `WOMPI_EVENTS_SECRET` | Secret | solo si usas Wompi |
| `PAYMENT_WEBHOOK_SECRET` | Secret | solo si usas otra pasarela con webhook |

   El bot de Telegram (token y chat) se guarda desde el panel y viaja con tus datos, no hace falta ponerlo aquí.
5. Vuelve a desplegar (**Deployments → Retry/Redeploy**) para que tome las variables.

> Si el build falla en segundos con `lockfile had changes, but lockfile is frozen`, el archivo
> `bun.lock` quedó desalineado con `package.json`. Cloudflare instala con `bun install --frozen-lockfile`
> porque detecta `bun.lock`. La solución es ejecutar `bun install` en el repositorio y subir el
> `bun.lock` actualizado; no cambies el comando a `--no-frozen-lockfile`, porque cada build podría
> instalar versiones distintas.

> Importante: el repositorio trae un archivo `.env` con las llaves de Lovable. Si no pones las
> *Build variables* del punto 3, la web compilada seguirá usando la base de datos de Lovable.

## Paso 6 · Dominio y avisos programados

1. Worker → **Settings → Domains & Routes → Add → Custom domain** → tu dominio.
2. En Supabase SQL Editor ejecuta `selfhost/supabase/03-avisos-programados.sql` cambiando `TU_DOMINIO`.
3. Si usas Wompi, en su panel cambia la URL de eventos a `https://TU_DOMINIO/api/public/wompi-webhook`.

También puedes fijar el dominio en el panel: **/panel/marca → dominio canónico** (tiene prioridad).

## Paso 7 · Comprobar

- Abre la web: se ven productos, fotos, carrusel y servicios.
- Entra a `/panel` con tu cuenta: puedes editar y guardar productos, subir una foto y ver pedidos.
- Haz un pedido de prueba y confirma que llega el aviso a Telegram.

## ¿Y Lovable?

La web en Cloudflare + Supabase funciona aunque Lovable se pause. La vista previa de Lovable sigue
usando la base de datos de Lovable (no la tuya). Si sigues editando código en Lovable, los cambios
llegan a GitHub y Cloudflare los publica solo; pero los cambios de **estructura** de base de datos que
se hagan después en Lovable hay que repetirlos en tu Supabase (pide que regeneren el archivo 01).
