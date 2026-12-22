import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isSafePublicHttpsUrl } from "@/lib/outbound-url";
import { HOME_SECTIONS, parseHomeOrder } from "@/lib/home-sections";
import { SERVICE_ANCHORS, SITE_PAGES } from "@/lib/menu";
import type { ExistingCatalogProduct, ImportedSpec } from "@/lib/catalog-importer";
import { parseVariants } from "@/lib/product-variants";
import {
  AGENT_PRODUCT_BATCH_SIZE,
  ALLOWED_SITE_CONTENT_KEYS,
  parseAgentJsonPayload,
  validateAndSanitizeProposals,
  type AgentBrandRef,
  type AgentCategoryRef,
  type AgentMenuItemRef,
  type AgentServiceRef,
  type AgentSiteContentRow,
} from "@/lib/store-agent";

async function assertSuperAdmin(context: { supabase: unknown; userId: string }) {
  const supabase = context.supabase as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (
          c: string,
          v: string,
        ) => { maybeSingle: () => Promise<{ data: { role: string; is_active: boolean } | null }> };
      };
    };
  };
  const { data } = await supabase
    .from("user_roles")
    .select("role, is_active")
    .eq("user_id", context.userId)
    .maybeSingle();

  if (!data || !data.is_active || data.role !== "super_admin") {
    throw new Error("Acceso denegado: el Agente de Configuración requiere rol de Super Administrador.");
  }
}

const SYSTEM_PROMPT_COMMON = [
  "Eres el Agente Meticuloso de Configuración de WILL DESIGN 3D (Bogotá, Colombia).",
  "Tu única salida debe ser un JSON válido con la estructura `{ \"proposals\": [ ... ] }`.",
  "",
  "### REGLAS DE SEGURIDAD (INQUEBRANTABLES):",
  "- NUNCA propongas cambios a `price_cop`, `stock`, `quote_only`, `active`, `custom_buttons`, `allowed_payment_method_ids`, `variants`, `image_url`, `images`, `logo_url`, `hero_stats`, `about_stats`, `site_canonical_domain`, `contact_email` ni secretos.",
  "- NUNCA menciones ni copies nombres/dominios de proveedores externos (ej. ZuluPrints, SuluPrints) ni pegues URLs http/https o videos .mp4 dentro de textos comerciales.",
  "- NO inventes especificaciones numéricas, precios, garantías ni datos técnicos que no puedan deducirse con certeza del nombre o texto existente. Si no estás seguro, pon `confidence: \"revisar\"` y `needs_review: true`.",
  "- Escribe en español natural, profesional y claro, sin errores de ortografía ni frases cortadas.",
  "- Si no hace falta cambiar algo, NO generes una propuesta redundante.",
].join("\n");

export const runStoreAgentTask = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        mode: z.enum(["products_batch", "site_and_menu"]),
        instruction: z.string().trim().min(3).max(1200),
        productIds: z.array(z.string().uuid()).max(AGENT_PRODUCT_BATCH_SIZE).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [
      { data: providers },
      { data: catsRaw },
      { data: brandsRaw },
      { data: menuRaw },
      { data: servicesRaw },
      { data: contentRaw },
    ] = await Promise.all([
      supabaseAdmin
        .from("llm_providers")
        .select("id, name, base_url, model, api_key, max_tokens")
        .eq("is_active", true)
        .order("priority", { ascending: true })
        .order("created_at", { ascending: true }),
      supabaseAdmin
        .from("categories")
        .select("id, slug, name, parent_id, is_active, image_url")
        .order("sort_order"),
      supabaseAdmin
        .from("brands")
        .select("id, slug, name, is_active, logo_url")
        .order("sort_order"),
      supabaseAdmin
        .from("menu_items")
        .select(
          "id, parent_id, label, slug, display_order, target_kind, category_id, brand_id, attribute_value_id, service_anchor, custom_url, site_page, link_type, link_value, is_active",
        )
        .order("display_order"),
      supabaseAdmin
        .from("site_services")
        .select("id, slug, title, lead, is_active")
        .order("sort_order"),
      supabaseAdmin
        .from("site_content")
        .select("key, value, section")
        .in("key", [...ALLOWED_SITE_CONTENT_KEYS]),
    ]);

    const activeProviders = (providers ?? []).filter((p) => isSafePublicHttpsUrl(p.base_url));
    if (!activeProviders.length) {
      throw new Error(
        "No hay proveedores de IA activos. Configura uno en Panel → Kiara IA → Proveedores de IA.",
      );
    }

    const categories = (catsRaw ?? []) as AgentCategoryRef[];
    const brands = (brandsRaw ?? []) as AgentBrandRef[];
    const menuItems = (menuRaw ?? []) as AgentMenuItemRef[];
    const services = (servicesRaw ?? []) as AgentServiceRef[];
    const siteContent = (contentRaw ?? []) as AgentSiteContentRow[];

    let products: ExistingCatalogProduct[] = [];
    if (data.mode === "products_batch") {
      const baseQuery = supabaseAdmin
        .from("products")
        .select(
          "id, slug, name, price_cop, stock, sku, short, description, kiara_tip, specs, image_url, images, category_id, brand_id, featured, active, quote_only, variant_label, variants, absorbed_by",
        );

      const { data: prodsRaw } = data.productIds?.length
        ? await baseQuery.in("id", data.productIds.slice(0, AGENT_PRODUCT_BATCH_SIZE))
        : await baseQuery
            .eq("active", true)
            .is("absorbed_by", null)
            .order("updated_at", { ascending: true })
            .limit(AGENT_PRODUCT_BATCH_SIZE);

      products = (prodsRaw ?? []).map((row) => ({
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
      }));
    } else {
      // En modo site_and_menu cargamos solo IDs/categorías para validar menús vacíos en servidor.
      const { data: prodsMin } = await supabaseAdmin
        .from("products")
        .select("id, slug, name, category_id, brand_id, active, absorbed_by")
        .eq("active", true)
        .is("absorbed_by", null);
      products = (prodsMin ?? []).map((row) => ({
        id: row.id,
        slug: row.slug,
        name: row.name,
        price_cop: 0,
        stock: 0,
        sku: null,
        short: "",
        description: "",
        kiara_tip: "",
        specs: [],
        image_url: null,
        images: [],
        category_id: row.category_id ?? null,
        brand_id: row.brand_id ?? null,
        featured: false,
        active: Boolean(row.active),
        quote_only: false,
        variant_label: "Color",
        variants: [],
        absorbed_by: row.absorbed_by ?? null,
      }));
    }

    const usedCatIds = new Set(products.filter((p) => p.category_id).map((p) => p.category_id!));
    const parentCatIds = new Set(
      categories.filter((c) => c.is_active && c.parent_id).map((c) => c.parent_id!),
    );

    const systemPrompt =
      data.mode === "products_batch"
        ? [
            SYSTEM_PROMPT_COMMON,
            "",
            "### MODO: COMPLETAR FICHAS DE PRODUCTOS (SOLO CAMPOS SEGUROS)",
            "Cada elemento en `proposals` debe tener:",
            '`{ "kind": "product_update", "product_id": "<uuid>", "field": "short"|"description"|"kiara_tip"|"specs"|"category_id"|"brand_id", "value": <string o [{label,value}] para specs>, "reason": "<motivo breve>", "confidence": "alta"|"media"|"revisar", "needs_review": boolean }`',
            "- Para `description`, usa HTML sencillo (`<p>`, `<ul>`, `<li>`, `<strong>`).",
            "- Para `category_id` y `brand_id`, usa EXCLUSIVAMENTE UUIDs de la lista real entregada.",
            "- NO devuelvas propuestas para campos que no aparecen arriba.",
          ].join("\n")
        : [
            SYSTEM_PROMPT_COMMON,
            "",
            "### MODO: CONFIGURACIÓN DE PÁGINA (TEXTOS/SEO) Y MENÚS",
            "Formatos permitidos dentro de `proposals`:",
            '1) Texto/SEO o orden del inicio: `{ "kind": "site_content_update", "key": "<clave permitida>", "value": "<texto o JSON array de home_sections_order>", "reason": "<motivo>", "confidence": "alta"|"media"|"revisar", "needs_review": boolean }`',
            '2) Ajuste de ítem de menú existente: `{ "kind": "menu_update", "menu_item_id": "<uuid>", "field": "label"|"display_order"|"is_active", "value": <string|number|boolean>, "reason": "<motivo>", "confidence": "alta"|"media"|"revisar", "needs_review": boolean }`',
            '3) Nuevo ítem de menú (solo si hace falta y apunta a destino real con productos/activo): `{ "kind": "menu_create", "label": "<texto>", "target_kind": "category"|"page"|"service", "category_id": "<uuid|null>", "service_anchor": "<slug|null>", "site_page": "<ruta|null>", "parent_id": "<uuid|null>", "display_order": <int>, "reason": "<motivo>", "confidence": "media"|"revisar", "needs_review": true }`',
            `- Claves permitidas de \`site_content\`: ${ALLOWED_SITE_CONTENT_KEYS.join(", ")}`,
            `- Claves válidas de \`home_sections_order\`: ${HOME_SECTIONS.map((s) => s.key).join(", ")} (todas incluidas sin repetir).`,
            `- Páginas válidas: ${SITE_PAGES.map((p) => p.value).join(", ")}`,
            `- Anclajes de servicio válidos: ${[...new Set([...services.filter((s) => s.is_active).map((s) => s.slug), ...SERVICE_ANCHORS.map((a) => a.value)])].join(", ")}`,
          ].join("\n");

    const userPrompt =
      data.mode === "products_batch"
        ? JSON.stringify(
            {
              instruccion_admin: data.instruction,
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
                category_id: p.category_id,
                brand_id: p.brand_id,
                short: p.short,
                description: p.description.slice(0, 2200),
                kiara_tip: p.kiara_tip,
                specs: p.specs,
              })),
            },
            null,
            2,
          )
        : JSON.stringify(
            {
              instruccion_admin: data.instruction,
              home_sections_order_actual: parseHomeOrder(
                siteContent.find((r) => r.key === "home_sections_order")?.value,
              ),
              site_content_editable: ALLOWED_SITE_CONTENT_KEYS.filter(
                (k) => k !== "home_sections_order",
              ).map((k) => ({
                key: k,
                value: siteContent.find((r) => r.key === k)?.value ?? "",
              })),
              categorias_activas: categories
                .filter((c) => c.is_active)
                .map((c) => ({
                  id: c.id,
                  name: c.name,
                  vacia: !usedCatIds.has(c.id) && !parentCatIds.has(c.id),
                })),
              menu_actual: menuItems.map((m) => ({
                id: m.id,
                label: m.label,
                parent_id: m.parent_id,
                display_order: m.display_order,
                is_active: m.is_active,
                target_kind: m.target_kind,
                category_id: m.category_id,
                service_anchor: m.service_anchor,
                site_page: m.site_page,
              })),
              servicios_activos: services
                .filter((s) => s.is_active)
                .map((s) => ({ slug: s.slug, title: s.title })),
            },
            null,
            2,
          );

    const failures: string[] = [];

    for (const p of activeProviders) {
      const endpoint = `${p.base_url.replace(/\/+$/, "")}/chat/completions`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(p.api_key ? { Authorization: `Bearer ${p.api_key}` } : {}),
      };
      const baseBody = {
        model: p.model,
        temperature: 0.2,
        max_tokens: Math.min(Math.max(Number(p.max_tokens ?? 4096) || 4096, 1500), 8192),
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      };

      const attempt = async (withJsonFormat: boolean) =>
        fetch(endpoint, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(25_000),
          headers,
          body: JSON.stringify(
            withJsonFormat
              ? { ...baseBody, response_format: { type: "json_object" } }
              : baseBody,
          ),
        });

      try {
        let res = await attempt(true);
        if (res.status === 400) res = await attempt(false);
        if (!res.ok) {
          const detail = (await res.text().catch(() => "")).slice(0, 140);
          failures.push(`${p.name}: HTTP ${res.status}${detail ? ` (${detail})` : ""}`);
          continue;
        }
        const json = (await res.json()) as {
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
        const validated = validateAndSanitizeProposals(parsed.items, {
          products,
          categories,
          brands,
          menuItems,
          services,
          siteContent,
        });
        return {
          proposals: validated.proposals,
          rejectedCount: validated.rejectedCount,
          rejectedReasons: validated.rejectedReasons,
          providerUsed: `${p.name} (${p.model})`,
          warnings: failures,
        };
      } catch (err) {
        failures.push(`${p.name}: ${(err as Error).message}`);
      }
    }

    throw new Error(
      `Ningún proveedor de IA pudo generar propuestas. Detalle: ${failures.join(" | ")}`,
    );
  });
