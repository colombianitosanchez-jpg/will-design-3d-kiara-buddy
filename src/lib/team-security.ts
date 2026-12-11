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
  .max(72, "La contraseña no puede superar 72 caracteres.")
  .refine(
    (value) => /\p{L}/u.test(value) && /\d/.test(value),
    "La contraseña debe combinar letras y números.",
  );

export function canManageTeam(role: string | null | undefined, isActive: boolean): boolean {
  return role === "super_admin" && isActive;
}

export function getNewPasswordIssue(
  password: string,
  confirmation: string,
  currentPassword?: string,
): string | null {
  const parsed = teamPasswordSchema.safeParse(password);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "La contraseña no es válida.";
  if (currentPassword && password === currentPassword) {
    return "La contraseña nueva debe ser diferente de la actual.";
  }
  if (password !== confirmation) return "Las contraseñas no coinciden.";
  return null;
}

export type RecoveryLinkState =
  { kind: "pkce"; code: string } | { kind: "hash" } | { kind: "invalid"; errorMessage?: string };

export function parseRecoveryLink(search: string, hash: string): RecoveryLinkState {
  const searchParams = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const hashParams = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);

  const errorMessage =
    hashParams.get("error_description")?.trim() ||
    searchParams.get("error_description")?.trim() ||
    hashParams.get("error")?.trim() ||
    searchParams.get("error")?.trim();

  if (errorMessage) {
    return { kind: "invalid", errorMessage };
  }

  const code = searchParams.get("code")?.trim();
  if (code) {
    return { kind: "pkce", code };
  }

  if (hashParams.get("type")?.trim() === "recovery") {
    return { kind: "hash" };
  }

  return { kind: "invalid" };
}
