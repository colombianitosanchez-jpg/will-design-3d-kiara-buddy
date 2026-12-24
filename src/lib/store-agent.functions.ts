import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isSafePublicHttpsUrl } from "@/lib/outbound-url";
import type { ExistingCatalogProduct, ImportedSpec } from "@/lib/catalog-importer";
import { parseVariants } from "@/lib/product-variants";
import { orderProvidersForCatalogBot } from "@/lib/catalog-bot-llm";
import { readCatalogBotLlmPrefs } from "@/lib/llm-providers.functions";
import {
  AGENT_PRODUCT_BATCH_SIZE,
  parseAgentJsonPayload,
  validateAndSanitizeProductProposals,
  type AgentBrandRef,
  type AgentCategoryRef,
} from "@/lib/store-agent";

const MAX_LLM_RESPONSE_BYTES = 256_000;
const TOTAL_LLM_BUDGET_MS = 28_000;
const PER_ATTEMPT_TIMEOUT_MS = 20_000;
const MAX_FOLDER_BATCH_ITEMS = 4;

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error("La respuesta del proveedor excedió el límite de tamaño permitido.");
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const fallback = await res.text();
    if (fallback.length > maxBytes) {
      throw new Error("La respuesta del proveedor excedió el límite de tamaño permitido.");
    }
    return fallback;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    if (total + value.byteLength > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("La respuesta del proveedor excedió el límite de tamaño permitido.");
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

function summarizeProviderError(status: number): string {
  if (status === 401 || status === 403) return "credenciales inválidas o sin permiso";
  if (status === 429) return "límite de uso alcanzado (429)";
  if (status >= 500) return `error interno del proveedor (HTTP ${status})`;
  return `HTTP ${status}`;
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
    throw new Error("Acceso denegado: el Bot de Productos requiere rol de Super Administrador.");
  }
}

const SYSTEM_PROMPT_BASE = [
  "Eres el Bot Meticuloso de Catálogo de WILL DESIGN 3D (Bogotá, Colombia).",
  'Tu única salida debe ser un JSON válido con la estructura `{ "proposals": [ ... ] }`.',
  "",
  "### REGLAS INQUEBRANTABLES:",
  "- NUNCA propongas cambios a `active`, `absorbed_by`, `slug`, `featured`, `custom_buttons`, `allowed_payment_method_ids`, `image_url`, `images`, ni IDs de variantes.",
  "- NUNCA menciones ni copies nombres/dominios de proveedores externos (ej. ZuluPrints, SuluPrints) ni pegues URLs http/https o videos .mp4 dentro de textos.",
  "- Escribe en español natural, claro y sin errores ortográficos. Para `short`, `kiara_tip` y `sku`, usa SOLO texto plano (sin HTML). Para `description`, usa HTML sencillo (`<p>`, `<ul>`, `<li>`, `<strong>`).",
  "- Para `category_id` y `brand_id`, usa EXCLUSIVAMENTE UUIDs exactos de las listas entregadas.",
  "- Si no hace falta cambiar un campo, NO generes una propuesta redundante.",
].join("\n");

const folderItemSchema = z.object({
  productId: z.string().uuid(),
  snippets: z
    .array(
      z.object({
        sourceFile: z.string().trim().min(1).max(260),
        text: z.string().trim().min(1).max(3200),
      }),
    )
    .min(1)
    .max(6),
});

export const runStoreAgentTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        mode: z.enum(["products_batch", "folder_update"]),
        instruction: z.string().trim().min(3).max(1200).optional(),
        productIds: z.array(z.string().uuid()).max(AGENT_PRODUCT_BATCH_SIZE).optional(),
        folderItems: z.array(folderItemSchema).min(1).max(MAX_FOLDER_BATCH_ITEMS).optional(),
        blockedTerms: z.array(z.string().trim().min(3).max(80)).max(30).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const targetIds =
      data.mode === "folder_update"
        ? (data.folderItems ?? []).map((f) => f.productId)
        : (data.productIds ?? []).slice(0, AGENT_PRODUCT_BATCH_SIZE);

    if (data.mode === "folder_update" && targetIds.length === 0) {
      throw new Error("No se enviaron productos vinculados desde la carpeta.");
    }

    const [{ data: providers }, botLlmPrefs, { data: catsRaw }, { data: brandsRaw }, prodsRes] =
      await Promise.all([
        supabaseAdmin
          .from("llm_providers")
          .select("id, name, base_url, model, api_key, max_tokens")
          .eq("is_active", true)
          .order("priority", { ascending: true })
          .order("created_at", { ascending: true }),
        readCatalogBotLlmPrefs(supabaseAdmin as never),
        supabaseAdmin
          .from("categories")
          .select("id, slug, name, parent_id, is_active, image_url")
          .order("sort_order"),
        supabaseAdmin
          .from("brands")
          .select("id, slug, name, is_active, logo_url")
          .order("sort_order"),
        targetIds.length > 0
          ? supabaseAdmin
              .from("products")
              .select(
                "id, slug, name, price_cop, stock, sku, short, description, kiara_tip, specs, image_url, images, category_id, brand_id, featured, active, quote_only, variant_label, variants, absorbed_by, updated_at",
              )
              .eq("active", true)
              .is("absorbed_by", null)
              .in("id", targetIds)
          : supabaseAdmin
              .from("products")
              .select(
                "id, slug, name, price_cop, stock, sku, short, description, kiara_tip, specs, image_url, images, category_id, brand_id, featured, active, quote_only, variant_label, variants, absorbed_by, updated_at",
              )
              .eq("active", true)
              .is("absorbed_by", null)
              .order("updated_at", { ascending: true })
              .limit(AGENT_PRODUCT_BATCH_SIZE),
      ]);

    const safeProviders = (providers ?? []).filter((p) => isSafePublicHttpsUrl(p.base_url));
    const activeProviders = orderProvidersForCatalogBot(safeProviders, botLlmPrefs);
    if (!activeProviders.length) {
      if (safeProviders.length > 0 && !botLlmPrefs.useKiaraOrder) {
        throw new Error(
          "Todos los proveedores activos están desactivados para el Importador y Bot. Habilita al menos uno en 'Usar en Importador y Bot' o activa 'Usar la misma configuración que Kiara'.",
        );
      }
      throw new Error(
        "No hay proveedores de IA activos. Configura uno en Configuración adicional → Proveedor de IA del bot.",
      );
    }

    const categories = (catsRaw ?? []) as AgentCategoryRef[];
    const brands = (brandsRaw ?? []) as AgentBrandRef[];
    const products: ExistingCatalogProduct[] = (prodsRes.data ?? []).map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      price_cop: Number(row.price_cop ?? 0),
      stock: Number(row.stock ?? 0),
      sku: row.sku ?? null,
      short: row.short ?? "",
      description: row.description ?? "",
      kiara_tip: row.kiara_tip ?? "",
      specs: Array.isArray(row.specs) ? (row.specs as ImportedSpec[]) : [],
      image_url: row.image_url ?? null,
      images: Array.isArray(row.images) ? (row.images as string[]) : [],
      category_id: row.category_id ?? null,
      brand_id: row.brand_id ?? null,
      featured: Boolean(row.featured),
      active: Boolean(row.active),
      quote_only: Boolean(row.quote_only),
      variant_label: row.variant_label ?? "Color",
      variants: parseVariants(row.variants),
      absorbed_by: row.absorbed_by ?? null,
      updated_at: row.updated_at ?? null,
    }));

    if (products.length === 0) {
      return {
        proposals: [],
        rejectedCount: 0,
        rejectedReasons: [],
        providerUsed: "N/A",
        warnings: [],
      };
    }

    const systemPrompt =
      data.mode === "products_batch"
        ? [
            SYSTEM_PROMPT_BASE,
            "",
            "### MODO: COMPLETAR FICHAS DE PRODUCTOS (SOLO TEXTO Y CLASIFICACIÓN)",
            "- NUNCA propongas `price_cop`, `stock`, `quote_only` ni `sku` en este modo.",
            "- NO inventes datos técnicos numéricos ni garantías que no puedan deducirse con certeza del nombre o texto existente.",
            'Formato de cada propuesta: `{ "kind": "product_update", "product_id": "<uuid>", "field": "short"|"description"|"kiara_tip"|"specs"|"category_id"|"brand_id", "value": <string o [{label,value}] para specs>, "reason": "<motivo breve>", "confidence": "alta"|"media"|"revisar", "needs_review": boolean }`',
          ].join("\n")
        : [
            SYSTEM_PROMPT_BASE,
            "",
            "### MODO: ACTUALIZAR CATÁLOGO E INVENTARIO DESDE CARPETA EN DESORDEN",
            "- Analiza los fragmentos reales de archivos subidos por el administrador para cada producto.",
            "- Puedes proponer: `short`, `description`, `kiara_tip`, `specs`, `category_id`, `brand_id`, `sku`, `price_cop` (entero COP sin símbolos), `stock` (entero >= 0), `quote_only` (boolean).",
            "- Para variantes existentes, incluye `variant_id` exacto (solo de la lista entregada) cuando el archivo especifique un precio, stock, SKU o texto de una variante concreta.",
            "- OBLIGATORIO: para `price_cop`, `stock` y `quote_only`, incluye `source_file` con el nombre exacto del archivo/fila de respaldo. Si el archivo NO menciona explícitamente un precio o stock para ese producto/variante, PROHIBIDO inventarlo u omitir `source_file`.",
            'Formato de cada propuesta: `{ "kind": "product_update", "product_id": "<uuid>", "variant_id": "<id variante|null>", "field": "<campo>", "value": <valor>, "source_file": "<archivo exacto>", "reason": "<motivo breve>", "confidence": "alta"|"media"|"revisar", "needs_review": boolean }`',
          ].join("\n");

    const customTermsLine =
      data.blockedTerms && data.blockedTerms.length > 0
        ? `\n- Proveedores adicionales bloqueados: ${data.blockedTerms.join(", ")}.`
        : "";
    const finalSystemPrompt = `${systemPrompt}${customTermsLine}`;

    const folderMap = new Map(
      (data.folderItems ?? []).map((item) => [item.productId, item.snippets]),
    );

    const userPrompt = JSON.stringify(
      {
        instruccion_admin:
          data.instruction?.trim() ||
          (data.mode === "folder_update"
            ? "Extrae y propone actualizaciones reales (inventario, precios, SKU, textos, specs) exclusivamente cuando estén respaldadas por los archivos adjuntos."
            : "Completa los textos faltantes, especificaciones verificables y categoría/marca si faltan."),
        categorias_activas: categories
          .filter((c) => c.is_active)
          .map((c) => ({ id: c.id, name: c.name, slug: c.slug })),
        marcas_activas: brands
          .filter((b) => b.is_active)
          .map((b) => ({ id: b.id, name: b.name })),
        productos: products.map((p) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          sku: p.sku,
          price_cop: p.price_cop,
          stock: p.stock,
          quote_only: p.quote_only,
          category_id: p.category_id,
          brand_id: p.brand_id,
          short: p.short,
          description: p.description.slice(0, 1800),
          kiara_tip: p.kiara_tip,
          specs: p.specs,
          variantes: p.variants.map((v) => ({
            id: v.id,
            name: v.name,
            sku: v.sku ?? null,
            price_cop: v.price_cop,
            stock: v.stock,
            quote_only: v.quote_only ?? null,
            inheritance_frozen: Boolean(v.inheritance_frozen),
          })),
          ...(data.mode === "folder_update"
            ? { archivos_carpeta: folderMap.get(p.id) ?? [] }
            : {}),
        })),
      },
      null,
      2,
    );

    const failures: string[] = [];
    const deadline = Date.now() + TOTAL_LLM_BUDGET_MS;

    for (const p of activeProviders) {
      const remainingBefore = deadline - Date.now();
      if (remainingBefore < 2_500) {
        failures.push(`${p.name}: omitido por presupuesto de tiempo agotado`);
        break;
      }

      const endpoint = `${p.base_url.replace(/\/+$/, "")}/chat/completions`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(p.api_key ? { Authorization: `Bearer ${p.api_key}` } : {}),
      };
      const baseBody = {
        model: p.model,
        temperature: 0.15,
        max_tokens: Math.min(Math.max(Number(p.max_tokens ?? 4096) || 4096, 1500), 8192),
        messages: [
          { role: "system", content: finalSystemPrompt },
          { role: "user", content: userPrompt },
        ],
      };

      const attempt = async (withJsonFormat: boolean) => {
        const timeoutMs = Math.max(2_000, Math.min(PER_ATTEMPT_TIMEOUT_MS, deadline - Date.now()));
        return fetch(endpoint, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
          headers,
          body: JSON.stringify(
            withJsonFormat
              ? { ...baseBody, response_format: { type: "json_object" } }
              : baseBody,
          ),
        });
      };

      try {
        let res = await attempt(true);
        if (res.status === 400 && deadline - Date.now() >= 4_000) {
          await res.body?.cancel().catch(() => undefined);
          res = await attempt(false);
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          failures.push(`${p.name}: ${summarizeProviderError(res.status)}`);
          continue;
        }
        const rawBody = await readBoundedResponseText(res, MAX_LLM_RESPONSE_BYTES);
        const json = JSON.parse(rawBody) as {
          choices?: { message?: { content?: string | { text?: string }[] } }[];
        };
        const content = json.choices?.[0]?.message?.content;
        const text =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content.map((c) => (typeof c === "string" ? c : c.text ?? "")).join("")
              : "";
        if (!text.trim()) {
          failures.push(`${p.name}: respuesta vacía`);
          continue;
        }
        const parsed = parseAgentJsonPayload(text);
        if (parsed.error) {
          failures.push(`${p.name}: ${parsed.error}`);
          continue;
        }
        const validated = validateAndSanitizeProductProposals(parsed.items, {
          mode: data.mode,
          products,
          categories,
          brands,
          blockedTerms: data.blockedTerms,
        });
        return {
          proposals: validated.proposals,
          rejectedCount: validated.rejectedCount,
          rejectedReasons: validated.rejectedReasons,
          providerUsed: `${p.name} (${p.model})`,
          warnings: failures,
        };
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "TimeoutError" || name === "AbortError") {
          failures.push(`${p.name}: tiempo de espera agotado`);
        } else if (err instanceof SyntaxError) {
          failures.push(`${p.name}: respuesta JSON inválida`);
        } else {
          failures.push(`${p.name}: error de comunicación con el proveedor`);
        }
      }
    }

    throw new Error(
      `Ningún proveedor de IA pudo generar propuestas. Detalle: ${failures.join(" | ")}`,
    );
  });
