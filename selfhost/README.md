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
node selfhost/migrar-imagenes.mjs
```

Al terminar dice cuántos archivos copió. Si alguno falla, aparece en la lista: descárgalo en Lovable
desde **More → Storage** y súbelo en Supabase → **Storage** al mismo contenedor y ruta.
Los archivos que mandan los clientes con las cotizaciones (`quote-files`) no tienen dirección guardada,
así que también se copian a mano por ese mismo camino (son pocos).

## Paso 4 · Configurar el inicio de sesión en Supabase

Supabase → **Authentication → URL Configuration**:
- **Site URL:** tu dirección final (por ejemplo `https://willdesign3d.com` o la de `workers.dev`).
- **Redirect URLs:** agrega esa misma dirección con `/**` al final.

El correo de Supabase gratis solo envía unos pocos correos por hora (confirmaciones/recuperación).
Para usar **Brevo** en los correos de acceso:

1. En Brevo abre **Senders & IPs** y verifica el correo o dominio que será el remitente.
2. En **SMTP & API → SMTP**, genera una **clave SMTP** y copia también el usuario/login que muestra Brevo.
3. En Supabase abre **Authentication → Emails → SMTP Settings** y activa **Custom SMTP**:
   - **Host:** `smtp-relay.brevo.com`
   - **Port:** `587`
   - **Username:** el usuario/login SMTP de Brevo.
   - **Password:** la clave SMTP de Brevo (no la contraseña de tu cuenta ni una API key normal).
   - **Sender email:** exactamente un remitente verificado en Brevo.
   - **Sender name:** `Will Design 3D`.
4. Guarda y prueba desde **/recuperar-contrasena**. El enlace abre **/reset-password** en el mismo dominio.

Desde **/panel/equipo**, un Super Admin puede crear cuentas activas y reenviar el correo para establecer
la contraseña. Cada integrante puede cambiar la suya desde **Mi contraseña** en el panel.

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
