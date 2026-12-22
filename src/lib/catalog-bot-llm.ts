import { z } from "zod";

export const CATALOG_BOT_LLM_PREFS_KEY = "catalog_bot_llm_prefs";

export const catalogBotLlmPrefsSchema = z.object({
  useKiaraOrder: z.boolean().default(true),
  providerOrder: z.array(z.string().uuid()).max(50).default([]),
});

export type CatalogBotLlmPrefs = z.infer<typeof catalogBotLlmPrefsSchema>;

export const DEFAULT_CATALOG_BOT_LLM_PREFS: CatalogBotLlmPrefs = {
  useKiaraOrder: true,
  providerOrder: [],
};

/**
 * Parsea de forma segura las preferencias de orden de proveedores IA del Bot de Productos
 * guardadas en `integration_secrets` (solo servidor, Super Admin).
 */
export function parseCatalogBotLlmPrefs(raw: string | null | undefined): CatalogBotLlmPrefs {
  if (!raw || typeof raw !== "string") {
    return { ...DEFAULT_CATALOG_BOT_LLM_PREFS };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_CATALOG_BOT_LLM_PREFS };
    }
    const obj = parsed as Record<string, unknown>;
    const rawOrder = Array.isArray(obj.providerOrder) ? obj.providerOrder : [];
    const seen = new Set<string>();
    const cleanOrder: string[] = [];
    for (const item of rawOrder) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      if (!z.string().uuid().safeParse(trimmed).success) continue;
      seen.add(trimmed);
      cleanOrder.push(trimmed);
      if (cleanOrder.length >= 50) break;
    }
    return {
      useKiaraOrder: obj.useKiaraOrder !== false,
      providerOrder: cleanOrder,
    };
  } catch {
    return { ...DEFAULT_CATALOG_BOT_LLM_PREFS };
  }
}

/**
 * Ordena los proveedores activos para el Bot de Productos / Importador IA
 * sin modificar el orden `priority` que usa Kiara en el chat público.
 * Cualquier proveedor activo no incluido en `providerOrder` queda al final como respaldo.
 */
export function orderProvidersForCatalogBot<T extends { id: string }>(
  providers: T[],
  prefs: CatalogBotLlmPrefs,
): T[] {
  if (prefs.useKiaraOrder || prefs.providerOrder.length === 0) {
    return providers;
  }
  const rank = new Map<string, number>();
  prefs.providerOrder.forEach((id, idx) => {
    if (!rank.has(id)) rank.set(id, idx);
  });
  return [...providers].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}
