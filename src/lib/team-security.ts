import { z } from "zod";

export type TeamRole = "empleado" | "super_admin";

export type TeamMemberRecord = {
  user_id: string;
  email: string | null;
  role: "pending" | TeamRole;
  is_active: boolean;
  created_at: string | null;
};

export const teamPasswordSchema = z
  .string()
  .min(8, "La contraseña debe tener al menos 8 caracteres.")
  .max(72, "La contraseña no puede superar 72 caracteres.");

export function canManageTeam(role: string | null | undefined, isActive: boolean): boolean {
  return role === "super_admin" && isActive;
}

export function getNewPasswordIssue(password: string, confirmation: string): string | null {
  const parsed = teamPasswordSchema.safeParse(password);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "La contraseña no es válida.";
  if (password !== confirmation) return "Las contraseñas no coinciden.";
  return null;
}
