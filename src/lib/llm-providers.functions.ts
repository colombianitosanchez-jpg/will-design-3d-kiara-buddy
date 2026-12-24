import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import {
  CATALOG_BOT_LLM_PREFS_KEY,
  catalogBotLlmPrefsSchema,
  DEFAULT_CATALOG_BOT_LLM_PREFS,
  orderProvidersForCatalogBot,
  parseCatalogBotLlmPrefs,
  type CatalogBotLlmPrefs,
} from "@/lib/catalog-bot-llm";

export type LLMProvider = "gemini" | "groq" | "openrouter" | "custom";

export type LlmProviderRow = {
  id: string;
  name: string;
  base_url: string;
  model: string;
  priority: number;
  is_active: boolean;
  has_key: boolean;
  temperature: number;
  system_prompt?: string | null;
  max_tokens?: number | null;
};

const upsertSchema = z.object({
  id: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2).max(100),
  base_url: z.string().trim().url().refine(isSafeProviderUrl, "URL no permitida: usa https y un dominio público"),
  model: z.string().trim().min(1).max(100),
  api_key: z.string().trim().max(1000).nullable().optional(),
  priority: z.number().int().min(1).max(99).optional().default(1),
  is_active: z.boolean().optional().default(true),
  temperature: z.number().min(0).max(2).optional().default(0.2),
  system_prompt: z.string().trim().max(4000).nullable().optional(),
  max_tokens: z.number().int().min(1).max(128000).nullable().optional(),
});

function isSafeProviderUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  if (u.port && u.port !== "443") return false;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h.includes(".") || h.includes(":")) return false; // no bare hosts / IPv6 literals
  if (/^\d+(\.\d+){3}$/.test(h)) return false; // no IPv4 literals
  if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(h)) return false;
  return true;
}

type RoleQueryClient = {
  from: (t: string) => {
    select: (c: string) => {
      eq: (c: string, v: string | boolean) => {
        eq: (c: string, v: string | boolean) => {
          limit: (n: number) => Promise<{
            data: { role: string; is_active: boolean }[] | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
};

async function assertAdmin(context: { supabase: unknown; userId: string }) {
  const supabase = context.supabase as RoleQueryClient;
  const { data, error } = await supabase
    .from("user_roles")
    .select("role, is_active")
    .eq("user_id", context.userId)
    .eq("is_active", true)
    .limit(10);
  const rows = data ?? [];
  const allowed = !error && rows.some((r) => r.role === "admin" || r.role === "super_admin");
  if (!allowed) {
    throw new Error("Acceso denegado: Se requieren permisos de administrador");
  }
}

async function assertSuperAdmin(context: { supabase: unknown; userId: string }) {
  const supabase = context.supabase as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (c: string, v: string | boolean) => {
          eq: (c: string, v: string | boolean) => {
            eq: (c: string, v: string | boolean) => {
              limit: (n: number) => Promise<{
                data: { role: string; is_active: boolean }[] | null;
                error: { message: string } | null;
              }>;
            };
          };
        };
      };
    };
  };
  const { data, error } = await supabase
    .from("user_roles")
    .select("role, is_active")
    .eq("user_id", context.userId)
    .eq("is_active", true)
    .eq("role", "super_admin")
    .limit(1);
  if (error || !data || data.length === 0) {
    throw new Error("Acceso denegado: Esta configuración requiere rol de Super Administrador.");
  }
}

/**
 * Lee las preferencias de orden de IA del Bot de Productos desde `integration_secrets`.
 * Solo para uso en servidor (con `supabaseAdmin`).
 */
export async function readCatalogBotLlmPrefs(supabaseAdmin: {
  from: (t: string) => {
    select: (c: string) => {
      eq: (c: string, v: string) => {
        limit: (n: number) => Promise<{
          data: { key: string; value: string }[] | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
}): Promise<CatalogBotLlmPrefs> {
  try {
    const { data, error } = await supabaseAdmin
      .from("integration_secrets")
      .select("key, value")
      .eq("key", CATALOG_BOT_LLM_PREFS_KEY)
      .limit(1);
    if (error || !data || data.length === 0) {
      return { ...DEFAULT_CATALOG_BOT_LLM_PREFS };
    }
    return parseCatalogBotLlmPrefs(data[0]?.value);
  } catch {
    return { ...DEFAULT_CATALOG_BOT_LLM_PREFS };
  }
}

export const listLlmProviders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("llm_providers")
      .select("id, name, base_url, model, priority, is_active, api_key, temperature, system_prompt, max_tokens")
      .order("priority", { ascending: true });

    if (error) return [] as LlmProviderRow[];

    return (data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      base_url: p.base_url,
      model: p.model,
      priority: p.priority,
      is_active: p.is_active,
      has_key: Boolean(p.api_key),
      temperature: Number(p.temperature ?? 0.2),
      system_prompt: p.system_prompt,
      max_tokens: p.max_tokens,
    })) as LlmProviderRow[];
  });

export const getCatalogBotLlmConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data, error }, prefs] = await Promise.all([
      supabaseAdmin
        .from("llm_providers")
        .select("id, name, base_url, model, priority, is_active, api_key, temperature, system_prompt, max_tokens")
        .order("priority", { ascending: true })
        .order("created_at", { ascending: true }),
      readCatalogBotLlmPrefs(supabaseAdmin as never),
    ]);

    const rawRows: LlmProviderRow[] = error
      ? []
      : (data ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          base_url: p.base_url,
          model: p.model,
          priority: p.priority,
          is_active: p.is_active,
          has_key: Boolean(p.api_key),
          temperature: Number(p.temperature ?? 0.2),
          system_prompt: p.system_prompt,
          max_tokens: p.max_tokens,
        }));

    return {
      prefs,
      providers: orderProvidersForCatalogBot(rawRows, prefs),
      kiaraProviders: rawRows,
    };
  });

export const saveCatalogBotLlmPrefs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => catalogBotLlmPrefsSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Validar que los IDs enviados correspondan a proveedores reales para mantener limpio el registro.
    const combinedIds = Array.from(new Set([...data.providerOrder, ...data.excludedProviderIds]));
    let allowedSet = new Set<string>();
    if (combinedIds.length > 0) {
      const { data: existing } = await supabaseAdmin
        .from("llm_providers")
        .select("id")
        .in("id", combinedIds);
      allowedSet = new Set((existing ?? []).map((r) => r.id));
    }

    const filterUniqueAllowed = (ids: string[]): string[] => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const id of ids) {
        if (allowedSet.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
      return out;
    };

    const clean: CatalogBotLlmPrefs = {
      useKiaraOrder: data.useKiaraOrder,
      providerOrder: filterUniqueAllowed(data.providerOrder),
      excludedProviderIds: filterUniqueAllowed(data.excludedProviderIds),
    };

    const { error } = await supabaseAdmin.from("integration_secrets").upsert(
      {
        key: CATALOG_BOT_LLM_PREFS_KEY,
        value: JSON.stringify(clean),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" },
    );
    if (error) throw new Error(error.message);
    return { ok: true as const, prefs: clean };
  });

export const saveLlmProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => upsertSchema.parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const payload = {
      name: data.name,
      base_url: data.base_url,
      model: data.model,
      priority: data.priority,
      is_active: data.is_active,
      temperature: data.temperature,
      system_prompt: data.system_prompt ?? null,
      max_tokens: data.max_tokens ?? null,
      ...(data.api_key ? { api_key: data.api_key } : {}),
    };

    if (data.id) {
      const { error } = await supabaseAdmin.from("llm_providers").update(payload as never).eq("id", data.id);
      if (error) throw new Error(error.message);
      return { ok: true, id: data.id };
    }

    const { data: inserted, error } = await supabaseAdmin
      .from("llm_providers")
      .insert(payload as never)
      .select("id")
      .single();

    if (error) throw new Error(error.message);
    return { ok: true, id: inserted.id };
  });

export const deleteLlmProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("llm_providers").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setLlmProviderActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ id: z.string().uuid(), is_active: z.boolean() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("llm_providers")
      .update({ is_active: data.is_active })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const reorderLlmProviders = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ ids: z.array(z.string().uuid()) }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    for (const [idx, id] of data.ids.entries()) {
      await supabaseAdmin.from("llm_providers").update({ priority: idx + 1 }).eq("id", id);
    }
    return { ok: true };
  });

export const testLlmProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: prov, error } = await supabaseAdmin
      .from("llm_providers")
      .select("base_url, model, api_key")
      .eq("id", data.id)
      .single();

    if (error || !prov) throw new Error("Proveedor no encontrado");
    if (!isSafeProviderUrl(prov.base_url)) {
      return { ok: false, ms: 0, message: "URL no permitida: usa https y un dominio público" };
    }

    const start = Date.now();
    try {
      const url = `${prov.base_url.replace(/\/+$/, "")}/chat/completions`;
      const res = await fetch(url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "Content-Type": "application/json",
          ...(prov.api_key ? { Authorization: `Bearer ${prov.api_key}` } : {}),
        },
        body: JSON.stringify({
          model: prov.model,
          messages: [{ role: "user", content: "Ping" }],
          max_tokens: 5,
        }),
      });

      const elapsed = Date.now() - start;
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        const reason =
          res.status === 401 || res.status === 403
            ? "credenciales inválidas o sin permiso"
            : res.status === 429
              ? "límite de uso alcanzado (429)"
              : `HTTP ${res.status}`;
        return { ok: false, ms: elapsed, message: reason };
      }

      return { ok: true, ms: elapsed, message: "Conexión exitosa" };
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      return {
        ok: false,
        ms: Date.now() - start,
        message: name === "TimeoutError" || name === "AbortError" ? "Tiempo de espera agotado" : "Error de conexión",
      };
    }
  });
