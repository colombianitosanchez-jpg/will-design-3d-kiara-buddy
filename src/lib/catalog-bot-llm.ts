import { z } from "zod";

export const CATALOG_BOT_LLM_PREFS_KEY = "catalog_bot_llm_prefs";

export const catalogBotLlmPrefsSchema = z.object({
  useKiaraOrder: z.boolean().default(true),
  providerOrder: z.array(z.string().uuid()).max(50).default([]),
  excludedProviderIds: z.array(z.string().uuid()).max(50).default([]),
});

export type CatalogBotLlmPrefs = z.infer<typeof catalogBotLlmPrefsSchema>;

export const DEFAULT_CATALOG_BOT_LLM_PREFS: CatalogBotLlmPrefs = {
  useKiaraOrder: true,
  providerOrder: [],
  excludedProviderIds: [],
};

function sanitizeUuidList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (!z.string().uuid().safeParse(trimmed).success) continue;
    seen.add(trimmed);
    clean.push(trimmed);
    if (clean.length >= 50) break;
  }
  return clean;
}

/**
 * Parsea de forma segura las preferencias de proveedores IA del Bot de Productos / Importador
 * guardadas en `integration_secrets` (solo servidor, Super Admin).
 */
export function parseCatalogBotLlmPrefs(raw: string | null | undefined): CatalogBotLlmPrefs {
  if (!raw || typeof raw !== "string") {
    return { ...DEFAULT_CATALOG_BOT_LLM_PREFS, providerOrder: [], excludedProviderIds: [] };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_CATALOG_BOT_LLM_PREFS, providerOrder: [], excludedProviderIds: [] };
    }
    const obj = parsed as Record<string, unknown>;
    return {
      useKiaraOrder: obj.useKiaraOrder !== false,
      providerOrder: sanitizeUuidList(obj.providerOrder),
      excludedProviderIds: sanitizeUuidList(obj.excludedProviderIds),
    };
  } catch {
    return { ...DEFAULT_CATALOG_BOT_LLM_PREFS, providerOrder: [], excludedProviderIds: [] };
  }
}

/**
 * Ordena todos los proveedores para mostrarlos en el panel de configuración del Importador
 * sin ocultar los que estén excluidos, de modo que el administrador pueda volver a habilitarlos.
 */
export function sortProvidersForCatalogBotDisplay<T extends { id: string }>(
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

/**
 * Selecciona y ordena los proveedores para el Bot de Productos / Importador IA
 * sin modificar `is_active` ni `priority` en `llm_providers` (Kiara sigue intacta).
 * - Si `useKiaraOrder` es `true`, sigue exactamente el orden y lista de Kiara.
 * - Si `useKiaraOrder` es `false`, aplica `providerOrder` y excluye `excludedProviderIds`.
 */
export function orderProvidersForCatalogBot<T extends { id: string }>(
  providers: T[],
  prefs: CatalogBotLlmPrefs,
): T[] {
  if (prefs.useKiaraOrder) {
    return providers;
  }
  const excluded = new Set(prefs.excludedProviderIds ?? []);
  const eligible =
    excluded.size > 0 ? providers.filter((p) => !excluded.has(p.id)) : providers;
  return sortProvidersForCatalogBotDisplay(eligible, prefs);
}

export const selectProvidersForCatalogBot = orderProvidersForCatalogBot;
