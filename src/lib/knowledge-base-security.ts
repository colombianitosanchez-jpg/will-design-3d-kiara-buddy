import { z } from "zod";

export const kbCategorySchema = z.enum(["internal_team", "public_web", "all"]);
export type KbCategory = z.infer<typeof kbCategorySchema>;

export type KbRow = {
  id: string;
  category: KbCategory;
  title: string;
  content: string;
  is_active: boolean;
  updated_at: string;
};

export const saveKnowledgeBaseSchema = z.object({
  id: z.string().uuid("Identificador de documento inválido.").nullable().optional(),
  category: kbCategorySchema,
  title: z
    .string()
    .trim()
    .min(2, "El título debe tener al menos 2 caracteres")
    .max(200, "El título no puede superar 200 caracteres"),
  content: z
    .string()
    .trim()
    .min(1, "El contenido no puede estar vacío")
    .max(50000, "El contenido supera el límite permitido (50.000 caracteres)"),
  is_active: z.boolean().optional().default(true),
});

export const toggleKnowledgeBaseSchema = z.object({
  id: z.string().uuid("Identificador de documento inválido."),
  is_active: z.boolean(),
});

export const deleteKnowledgeBaseSchema = z.object({
  id: z.string().uuid("Identificador de documento inválido."),
});

export function canManageKnowledgeBase(
  role: string | null | undefined,
  isActive: boolean,
): boolean {
  return Boolean(isActive) && (role === "empleado" || role === "super_admin" || role === "admin");
}

export function normalizeKbCategory(raw: string | null | undefined): KbCategory {
  if (raw === "public_web" || raw === "all" || raw === "internal_team") {
    return raw;
  }
  return "internal_team";
}
