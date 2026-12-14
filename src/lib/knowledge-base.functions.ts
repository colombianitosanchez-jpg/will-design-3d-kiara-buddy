import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  canManageKnowledgeBase,
  deleteKnowledgeBaseSchema,
  normalizeKbCategory,
  saveKnowledgeBaseSchema,
  toggleKnowledgeBaseSchema,
  type KbRow,
} from "@/lib/knowledge-base-security";

type RoleLookupSupabase = {
  from: (table: "user_roles") => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: string,
      ) => {
        maybeSingle: () => Promise<{
          data: { role: string; is_active: boolean } | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
};

async function assertKnowledgeTeamRole(context: {
  supabase: unknown;
  userId: string;
}): Promise<void> {
  const client = context.supabase as RoleLookupSupabase;
  const { data, error } = await client
    .from("user_roles")
    .select("role, is_active")
    .eq("user_id", context.userId)
    .maybeSingle();

  if (error) {
    throw new Error("No se pudieron verificar tus permisos de acceso.");
  }
  if (!canManageKnowledgeBase(data?.role, Boolean(data?.is_active))) {
    throw new Error(
      "Acceso denegado: se requiere una cuenta activa del equipo para gestionar la Base de Conocimiento.",
    );
  }
}

export const listKnowledgeBase = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<KbRow[]> => {
    await assertKnowledgeTeamRole(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("knowledge_base")
      .select("id, category, title, content, is_active, updated_at")
      .order("updated_at", { ascending: false });

    if (error) {
      throw new Error(`No se pudo cargar la base de conocimiento: ${error.message}`);
    }

    return (data ?? []).map((row) => ({
      id: row.id,
      category: normalizeKbCategory(row.category),
      title: row.title,
      content: row.content,
      is_active: Boolean(row.is_active),
      updated_at: row.updated_at,
    }));
  });

export const saveKnowledgeBaseItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => saveKnowledgeBaseSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertKnowledgeTeamRole(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const nowIso = new Date().toISOString();
    const payload = {
      category: data.category,
      title: data.title,
      content: data.content,
      is_active: data.is_active,
      updated_at: nowIso,
    };

    if (data.id) {
      const { error } = await supabaseAdmin
        .from("knowledge_base")
        .update(payload)
        .eq("id", data.id);
      if (error) {
        throw new Error(`Error al guardar el documento: ${error.message}`);
      }
      return { ok: true as const, id: data.id };
    }

    const { data: created, error } = await supabaseAdmin
      .from("knowledge_base")
      .insert(payload)
      .select("id")
      .single();

    if (error || !created) {
      throw new Error(`Error al crear el documento: ${error?.message ?? "respuesta vacía"}`);
    }
    return { ok: true as const, id: created.id };
  });

export const toggleKnowledgeBaseItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => toggleKnowledgeBaseSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertKnowledgeTeamRole(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("knowledge_base")
      .update({
        is_active: data.is_active,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.id);

    if (error) {
      throw new Error(`No se pudo actualizar el estado: ${error.message}`);
    }
    return { ok: true as const };
  });

export const deleteKnowledgeBaseItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => deleteKnowledgeBaseSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertKnowledgeTeamRole(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("knowledge_base")
      .delete()
      .eq("id", data.id);

    if (error) {
      throw new Error(`No se pudo eliminar el documento: ${error.message}`);
    }
    return { ok: true as const };
  });
