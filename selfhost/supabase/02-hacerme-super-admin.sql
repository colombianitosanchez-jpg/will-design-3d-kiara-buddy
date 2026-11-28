-- =====================================================================
-- WILL DESIGN 3D · PASO OPCIONAL: DARTE ACCESO TOTAL AL PANEL
-- Úsalo SOLO si NO restauraste los usuarios desde la copia de Lovable
-- (si los restauraste, tus cuentas Super Admin ya vienen activas).
-- 1) Regístrate primero en /login de tu web nueva.
-- 2) Cambia TU_CORREO_AQUI por ese correo y ejecuta todo.
-- =====================================================================

-- Si ya existe tu fila (por ejemplo "pending"), se convierte en Super Admin activo:
UPDATE public.user_roles r
SET role = 'super_admin', is_active = true, email = u.email
FROM auth.users u
WHERE u.id = r.user_id AND lower(u.email) = lower('TU_CORREO_AQUI');

-- Si aún no existe, se crea (el panel espera UNA sola fila por usuario):
INSERT INTO public.user_roles (user_id, email, role, is_active)
SELECT u.id, u.email, 'super_admin', true
FROM auth.users u
WHERE lower(u.email) = lower('TU_CORREO_AQUI')
  AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id);

-- Verificación: debe salir tu correo con super_admin y true
SELECT email, role, is_active FROM public.user_roles ORDER BY created_at;
