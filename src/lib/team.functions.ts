import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  canManageTeam,
  teamPasswordSchema,
  type TeamMemberRecord,
  type TeamRole,
} from "@/lib/team-security";

const createMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email("Escribe un correo válido.").max(320),
  password: teamPasswordSchema,
  role: z.enum(["empleado", "super_admin"]),
});

function getCreateUserError(message: string): string {
  if (/already.*registered|already.*exists|duplicate/i.test(message)) {
    return "Ya existe una cuenta con ese correo. Puedes enviarle un restablecimiento de contraseña.";
  }
  return `No se pudo crear la cuenta: ${message}`;
}

export const createTeamMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => createMemberSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: actor, error: actorError } = await context.supabase
      .from("user_roles")
      .select("role, is_active")
      .eq("user_id", context.userId)
      .maybeSingle();

    if (actorError) {
      throw new Error("No se pudieron verificar tus permisos. Inténtalo de nuevo.");
    }
    if (!canManageTeam(actor?.role, Boolean(actor?.is_active))) {
      throw new Error("Acceso denegado: solo un Super Admin activo puede crear cuentas.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email: data.email,
      password: data.password,
      email_confirm: true,
    });

    if (createError) throw new Error(getCreateUserError(createError.message));
    const createdUser = created.user;
    if (!createdUser) throw new Error("El servicio de cuentas no devolvió el usuario creado.");

    const role: TeamRole = data.role;
    const { data: member, error: roleError } = await supabaseAdmin
      .from("user_roles")
      .upsert(
        {
          user_id: createdUser.id,
          email: data.email,
          role,
          is_active: true,
        } as never,
        { onConflict: "user_id" },
      )
      .select("user_id, email, role, is_active, created_at")
      .single();

    if (roleError || !member) {
      const { error: rollbackError } = await supabaseAdmin.auth.admin.deleteUser(createdUser.id);
      if (rollbackError) {
        console.error("No se pudo revertir la cuenta incompleta", {
          userId: createdUser.id,
          reason: rollbackError.message,
        });
      }
      throw new Error(
        `No se pudo asignar el acceso al panel${roleError ? `: ${roleError.message}` : "."}`,
      );
    }

    return { member: member as TeamMemberRecord };
  });

const deleteMemberSchema = z.object({
  userId: z.string().uuid("Identificador de usuario inválido."),
});

export const deleteTeamMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => deleteMemberSchema.parse(input))
  .handler(async ({ data, context }) => {
    if (data.userId === context.userId) {
      throw new Error("No puedes eliminar tu propia cuenta de Super Admin.");
    }

    const { data: actor, error: actorError } = await context.supabase
      .from("user_roles")
      .select("role, is_active")
      .eq("user_id", context.userId)
      .maybeSingle();

    if (actorError) {
      throw new Error("No se pudieron verificar tus permisos. Inténtalo de nuevo.");
    }
    if (!canManageTeam(actor?.role, Boolean(actor?.is_active))) {
      throw new Error("Acceso denegado: solo un Super Admin activo puede eliminar cuentas.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: roleDeleteError } = await supabaseAdmin
      .from("user_roles")
      .delete()
      .eq("user_id", data.userId);

    if (roleDeleteError) {
      throw new Error(`No se pudo eliminar el acceso del usuario: ${roleDeleteError.message}`);
    }

    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(data.userId);
    if (authError && !/not found/i.test(authError.message)) {
      throw new Error(`No se pudo eliminar el acceso de autenticación: ${authError.message}`);
    }

    return { success: true as const };
  });
