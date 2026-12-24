import { z } from "zod";
import { isSafePublicHttpsUrl } from "@/lib/outbound-url";
import { generateUniqueSlug, slugify } from "@/lib/product-hierarchy";
import { newVariant, parseVariants, type ProductVariant } from "@/lib/product-variants";
import {
  applyQuickBuyButtons,
  DEFAULT_QUICK_BUY_SELECTION,
  parseProductButtons,
  type QuickBuySelection,
} from "@/lib/product-buttons";
import {
  applySupplierHygieneToDraft,
  cleanSupplierSpecs,
  cleanSupplierTextAndUrls,
} from "@/lib/catalog-audit";

export type ImportedSpec = {
  label: string;
  value: string;
};

export type ImportedVariantDraft = {
  name: string;
  sku?: string | null;
  price_cop?: number | null;
  stock?: number | null;
  is_active: boolean;
  featured?: boolean;
  short?: string;
  description?: string;
  specs?: ImportedSpec[];
  image_candidates: string[];
  /** Identificador temporal para enlazar archivos de una carpeta local en el navegador. */
  local_file_keys?: string[];
};

export type ImportedProductDraft = {
  tempId: string;
  name: string;
  slug: string;
  brand_name: string;
  category_path: string;
  price_cop: number;
  stock: number;
  sku: string | null;
  short: string;
  description: string;
  kiara_tip: string;
  specs: ImportedSpec[];
  variant_label: string;
  variants: ImportedVariantDraft[];
  image_candidates: string[];
  /** Identificador estable de la subcarpeta/grupo local para re-enlazar fotos tras IA. */
  local_group_key?: string;
  local_file_keys?: string[];
  quote_only: boolean;
  featured: boolean;
  featured_reason: string;
  needs_review: boolean;
  notes_for_review: string;
  source_url?: string | null;
};

export type TaxonomyCategoryRef = {
  id: string;
  slug: string;
  name: string;
  parent_id: string | null;
  is_active: boolean;
};

export type TaxonomyBrandRef = {
  id: string;
  name: string;
  slug: string | null;
  is_active: boolean;
};

export type ExistingCatalogProduct = {
  id: string;
  slug: string;
  name: string;
  price_cop: number;
  stock: number;
  sku: string | null;
  short: string;
  description: string;
  kiara_tip: string;
  specs: ImportedSpec[];
  image_url: string | null;
  images: string[];
  category_id: string | null;
  brand_id: string | null;
  featured: boolean;
  active: boolean;
  quote_only: boolean;
  variant_label: string;
  variants: ProductVariant[];
  absorbed_by: string | null;
  custom_buttons?: unknown;
  allowed_payment_method_ids?: unknown;
  show_whatsapp?: boolean;
  hide_default_cta?: boolean;
  updated_at?: string | null;
  /** Raw JSON array from DB before parseVariants strips invalid/blank-text button rows. */
  raw_variants?: unknown;
};

export type ImportAction = "create" | "update" | "skip";

export type ImportWarningCode =
  | "price_zero"
  | "absorbed_slug_collision"
  | "possible_duplicate"
  | "missing_category"
  | "missing_brand"
  | "missing_images"
  | "quote_only_flagged"
  | "featured_over_limit"
  | "supplier_reference";

export type ImportWarning = {
  code: ImportWarningCode;
  message: string;
  severity: "warning" | "info";
};

export type VariantMatchDiff = {
  draftIndex: number;
  name: string;
  matchedExistingId: string | null;
  matchedExistingName: string | null;
  preservesCommercialConfig: boolean;
};

export type ImportPreviewItem = {
  draft: ImportedProductDraft;
  action: ImportAction;
  matchedProduct: ExistingCatalogProduct | null;
  matchReason: "sku" | "slug" | "name" | "similar" | "absorbed" | null;
  categoryId: string | null;
  categoryLabel: string;
  brandId: string | null;
  brandLabel: string;
  uniqueSlug: string;
  selectedImageUrls: string[];
  selectedLocalFileKeys: string[];
  variantMatches: VariantMatchDiff[];
  warnings: ImportWarning[];
  active: boolean;
  quickBuy: QuickBuySelection;
  updateFields: {
    price: boolean;
    stock: boolean;
    short: boolean;
    description: boolean;
    specs: boolean;
    images: boolean;
    taxonomy: boolean;
    variants: boolean;
    featured: boolean;
    quoteOnly: boolean;
  };
};

export const CATALOG_IMPORT_JSON_SCHEMA = {
  type: "object",
  properties: {
    products: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          slug: { type: "string" },
          brand_name: { type: "string" },
          category_path: { type: "string" },
          price_cop: { type: "integer" },
          stock: { type: "integer" },
          sku: { type: "string" },
          short: { type: "string" },
          description: { type: "string" },
          kiara_tip: { type: "string" },
          specs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                value: { type: "string" },
              },
              required: ["label", "value"],
            },
          },
          variant_label: { type: "string" },
          variants: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                sku: { type: "string" },
                price_cop: { type: "integer" },
                stock: { type: "integer" },
                is_active: { type: "boolean" },
                featured: { type: "boolean" },
                short: { type: "string" },
                description: { type: "string" },
                image_candidates: {
                  type: "array",
                  items: { type: "string" },
                },
                local_file_keys: {
                  type: "array",
                  items: { type: "string" },
                },
              },
              required: ["name", "is_active"],
            },
          },
          image_candidates: {
            type: "array",
            items: { type: "string" },
          },
          local_group_key: { type: "string" },
          local_file_keys: {
            type: "array",
            items: { type: "string" },
          },
          quote_only: { type: "boolean" },
          featured: { type: "boolean" },
          featured_reason: { type: "string" },
          needs_review: { type: "boolean" },
          notes_for_review: { type: "string" },
        },
        required: [
          "name",
          "slug",
          "price_cop",
          "stock",
          "short",
          "description",
          "variant_label",
          "variants",
          "specs",
          "featured",
          "needs_review",
        ],
      },
    },
  },
  required: ["products"],
} as const;

function normalizeText(raw: string | null | undefined): string {
  return (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function buildCategoryPathLabel(
  categoryId: string,
  categories: TaxonomyCategoryRef[],
): string {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const parts: string[] = [];
  let current = byId.get(categoryId) ?? null;
  let guard = 0;
  while (current && guard++ < 12) {
    parts.unshift(current.name);
    current = current.parent_id ? (byId.get(current.parent_id) ?? null) : null;
  }
  return parts.join(" › ");
}

export function buildCatalogImportSystemPrompt(
  categories: TaxonomyCategoryRef[],
  brands: TaxonomyBrandRef[],
): string {
  const catLines = categories
    .filter((c) => c.is_active)
    .slice(0, 60)
    .map((c) => `- ${buildCategoryPathLabel(c.id, categories)}`)
    .filter(Boolean);
  const brandLines = brands
    .filter((b) => b.is_active)
    .slice(0, 60)
    .map((b) => b.name);

  return [
    "Eres el Arquitecto de Catálogo de WILL DESIGN 3D (Bogotá, Colombia).",
    "Analiza el contenido que te entregaré (HTML, texto, JSON de proveedor o listado de carpeta) y responde EXCLUSIVAMENTE con un JSON válido que respete nuestra tabla real `public.products` en Supabase.",
    "",
    "### CAMPOS REALES (OBLIGATORIOS):",
    '- Objeto raíz: `{ "products": [ ... ] }`',
    "- Cada producto: `name`, `slug` (minúsculas, guiones, sin tildes, máx. 80 chars), `brand_name`, `category_path`, `price_cop` (entero COP sin puntos ni $), `stock` (entero), `sku`, `short` (1-2 frases comerciales), `description` (HTML limpio con <p>, <ul>, <li>, <strong>; sin scripts ni estilos), `kiara_tip` (consejo técnico breve y útil para clientes de impresión 3D), `specs` ([{ label, value }]), `variant_label` (ej. Color, Peso, Presentación), `variants`, `image_candidates` (solo URLs reales https:// encontradas), `quote_only` (boolean), `featured` (boolean), `featured_reason`, `needs_review` (boolean), `notes_for_review`.",
    "- Cada variante: `{ name, sku, price_cop, stock, is_active, featured, short, description, image_candidates }`.",
    "- NO uses nombres inventados como `titulo`, `es_preventa`, `destacar_en_home`, `categoria_principal` ni `descripcion_corta`.",
    "",
    "### REGLAS CRÍTICAS:",
    "- NO dupliques productos cuando el proveedor solo cambia color, peso o presentación: crea UN solo producto padre y agrupa todas las opciones en `variants`.",
    "- Corrige errores tipográficos evidentes ('Standar' -> 'Standard', 'Bamb Lab' -> 'Bambu Lab'), pero conserva intactos los nombres técnicos de modelos.",
    "- NUNCA inventes precios ni especificaciones que no estén en el texto. Si no hay precio o es 0, deja `price_cop: 0` y `needs_review: true`.",
    "- Si es preventa o bajo pedido, marca `quote_only: true` e indícalo en `short` y `notes_for_review`.",
    "- Activa `featured: true` SOLO si es producto gancho, alto ticket/margen o equipo insignia (máximo 15-20% del lote). Justifica en `featured_reason`.",
    "- Si existen categorías y marcas parecidas en la lista inferior, usa exactamente esos nombres.",
    "- PROHIBIDO mencionar el nombre, dominio, tienda, redes, soporte o garantías de la página proveedor de origen (ej. ZuluPrints, SuluPrints u otra tienda externa) en `short`, `description`, `kiara_tip` ni `specs`. Reescribe esas frases de forma neutral para WILL DESIGN 3D o elimínalas.",
    "- PROHIBIDO incluir URLs externas (videos .mp4, enlaces a wp-content, store.bblcdn, tiendas o enlaces http/https) dentro de `short`, `description`, `kiara_tip` ni `specs`. Las URLs de fotos reales van únicamente en `image_candidates`.",
    "- Si el contenido de entrada incluye `local_group_key` (o `ID_CARPETA`) y/o `local_file_keys` (o `ID_ARCHIVO`), devuélvelos INTACTOS en el producto y la variante correspondiente. NUNCA inventes, renombres ni alteres esos identificadores.",
    "",
    catLines.length
      ? `### CATEGORÍAS ACTUALES DEL PANEL:\n${catLines.join("\n")}`
      : "### CATEGORÍAS ACTUALES DEL PANEL:\n(Usa la ruta más clara, ej. Impresoras 3D › FDM o Materiales › Resinas)",
    "",
    brandLines.length
      ? `### MARCAS ACTUALES DEL PANEL:\n${brandLines.join(", ")}`
      : "### MARCAS ACTUALES DEL PANEL:\n(Indica la marca exacta detectada)",
  ].join("\n");
}

/** Limpia HTML no confiable conservando solo etiquetas seguras que soporta RichDescription. */
export function sanitizeProductHtml(raw: string | null | undefined): string {
  const input = (raw ?? "").trim();
  if (!input) return "";

  const strippedBlocks = input
    .replace(/<(script|style|iframe|object|embed|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|style|iframe|object|embed|noscript|svg)\b[^>]*>[\s\S]*$/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const allowed = new Set([
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "h2",
    "h3",
    "h4",
    "blockquote",
  ]);

  return strippedBlocks
    .replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (match, tagName: string) => {
      const tag = tagName.toLowerCase();
      if (!allowed.has(tag)) return "";
      if (tag === "br") return "<br />";
      return match.startsWith("</") ? `</${tag}>` : `<${tag}>`;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function safeImageCandidates(urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || !isSafePublicHttpsUrl(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function toInt(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === "string") {
    const cleaned = value.replace(/[^\d.,-]/g, "").trim();
    if (!cleaned) return fallback;
    // Maneja formato colombiano "120.000" o decimal "120000.00"
    let normalized = cleaned;
    if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/\./g, "");
    } else if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/,/g, "");
    } else if (cleaned.includes(",") && cleaned.includes(".")) {
      normalized =
        cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")
          ? cleaned.replace(/\./g, "").replace(",", ".")
          : cleaned.replace(/,/g, "");
    } else if (cleaned.includes(",") && !cleaned.includes(".")) {
      normalized = /,\d{1,2}$/.test(cleaned) ? cleaned.replace(",", ".") : cleaned.replace(/,/g, "");
    }
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  return fallback;
}

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = toInt(value, -1);
  return n >= 0 ? n : null;
}

function makeTempId(prefix = "imp"): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `${prefix}-${crypto.randomUUID()}`
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const specSchema = z.object({
  label: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(500),
});

const rawVariantSchema = z.object({
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().max(120).nullable().optional(),
  price_cop: z.union([z.number(), z.string(), z.null()]).optional(),
  stock: z.union([z.number(), z.string(), z.null()]).optional(),
  is_active: z.boolean().optional(),
  featured: z.boolean().optional(),
  short: z.string().max(600).optional(),
  description: z.string().max(20000).optional(),
  specs: z.array(specSchema).optional(),
  image_candidates: z.array(z.string()).optional(),
  image_url: z.string().nullable().optional(),
  local_file_keys: z.array(z.string().trim().max(240)).max(60).optional(),
});

const rawProductSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(120).optional(),
  brand_name: z.string().trim().max(120).optional(),
  category_path: z.string().trim().max(200).optional(),
  price_cop: z.union([z.number(), z.string()]).optional(),
  stock: z.union([z.number(), z.string()]).optional(),
  sku: z.string().trim().max(120).nullable().optional(),
  short: z.string().max(800).optional(),
  description: z.string().max(40000).optional(),
  kiara_tip: z.string().max(1000).optional(),
  specs: z.array(specSchema).optional(),
  variant_label: z.string().trim().max(80).optional(),
  variants: z.array(rawVariantSchema).optional(),
  image_candidates: z.array(z.string()).optional(),
  image_url: z.string().nullable().optional(),
  images: z.array(z.string()).optional(),
  local_group_key: z.string().trim().max(160).optional(),
  local_file_keys: z.array(z.string().trim().max(240)).max(60).optional(),
  quote_only: z.boolean().optional(),
  featured: z.boolean().optional(),
  featured_reason: z.string().max(400).optional(),
  needs_review: z.boolean().optional(),
  notes_for_review: z.string().max(600).optional(),
  source_url: z.string().nullable().optional(),
});

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  const firstBracket = trimmed.indexOf("[");
  const lastBracket = trimmed.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    return trimmed.slice(firstBracket, lastBracket + 1);
  }
  return trimmed;
}

export type ParseAiCatalogOptions = {
  allowedLocalGroupKeys?: Iterable<string>;
  allowedLocalFileKeys?: Iterable<string>;
};

function filterAllowedKeys(raw: unknown, allowed: Set<string>): string[] {
  if (!Array.isArray(raw) || allowed.size === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const key = item.trim();
    if (!key || !allowed.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function parseAiCatalogJson(
  rawText: string,
  options?: ParseAiCatalogOptions,
): {
  products: ImportedProductDraft[];
  error: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonText(rawText));
  } catch {
    return { products: [], error: "La respuesta no contiene un JSON válido." };
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { products?: unknown }).products)
      ? (parsed as { products: unknown[] }).products
      : null;

  if (!rawList) {
    return {
      products: [],
      error: 'El JSON debe ser un arreglo de productos o un objeto con la propiedad "products".',
    };
  }

  const allowedGroupKeys = new Set(options?.allowedLocalGroupKeys ?? []);
  const allowedFileKeys = new Set(options?.allowedLocalFileKeys ?? []);

  const products: ImportedProductDraft[] = [];
  for (const item of rawList) {
    const checked = rawProductSchema.safeParse(item);
    if (!checked.success) continue;
    const p = checked.data;
    const price = toInt(p.price_cop, 0);
    const stock = toInt(p.stock, 0);
    const cleanSlug = (slugify(p.slug || p.name) || "producto").slice(0, 80);
    const imageCandidates = safeImageCandidates([
      ...(p.image_candidates ?? []),
      ...(p.image_url ? [p.image_url] : []),
      ...(p.images ?? []),
    ]);
    const validGroupKey =
      p.local_group_key && allowedGroupKeys.has(p.local_group_key.trim())
        ? p.local_group_key.trim()
        : undefined;
    const validParentFileKeys = filterAllowedKeys(p.local_file_keys, allowedFileKeys);

    const variants: ImportedVariantDraft[] = (p.variants ?? []).map((v) => {
      const validVarFileKeys = filterAllowedKeys(v.local_file_keys, allowedFileKeys);
      return {
        name: v.name.trim(),
        sku: v.sku?.trim() || null,
        price_cop: toNullableInt(v.price_cop),
        stock: toNullableInt(v.stock),
        is_active: v.is_active !== false,
        featured: Boolean(v.featured),
        short: (v.short ?? "").trim(),
        description: sanitizeProductHtml(v.description),
        specs: (v.specs ?? []).slice(0, 40),
        image_candidates: safeImageCandidates([
          ...(v.image_candidates ?? []),
          ...(v.image_url ? [v.image_url] : []),
        ]),
        ...(validVarFileKeys.length > 0 ? { local_file_keys: validVarFileKeys } : {}),
      };
    });

    const rawDraft: ImportedProductDraft = {
      tempId: makeTempId(),
      name: p.name.trim(),
      slug: cleanSlug,
      brand_name: (p.brand_name ?? "").trim(),
      category_path: (p.category_path ?? "").trim(),
      price_cop: price,
      stock,
      sku: p.sku?.trim() || null,
      short: (p.short ?? "").trim(),
      description: sanitizeProductHtml(p.description),
      kiara_tip: (p.kiara_tip ?? "").trim(),
      specs: (p.specs ?? []).slice(0, 40),
      variant_label: p.variant_label?.trim() || "Color",
      variants,
      image_candidates: imageCandidates,
      ...(validGroupKey ? { local_group_key: validGroupKey } : {}),
      ...(validParentFileKeys.length > 0 ? { local_file_keys: validParentFileKeys } : {}),
      quote_only: Boolean(p.quote_only),
      featured: Boolean(p.featured),
      featured_reason: (p.featured_reason ?? "").trim(),
      needs_review: Boolean(p.needs_review) || price === 0,
      notes_for_review: (p.notes_for_review ?? "").trim(),
      source_url: p.source_url && isSafePublicHttpsUrl(p.source_url) ? p.source_url : null,
    };
    products.push(applySupplierHygieneToDraft(rawDraft).draft);
  }

  if (!products.length) {
    return {
      products: [],
      error: "No se encontraron productos válidos en el JSON.",
    };
  }

  return { products, error: null };
}

function resolveTaxonomyCategory(
  categoryPath: string,
  categories: TaxonomyCategoryRef[],
): { id: string | null; label: string } {
  const needle = normalizeText(categoryPath);
  if (!needle) return { id: null, label: "" };

  const active = categories.filter((c) => c.is_active);
  const paths = active.map((c) => ({
    cat: c,
    full: normalizeText(buildCategoryPathLabel(c.id, categories)),
    name: normalizeText(c.name),
    slug: normalizeText(c.slug),
  }));

  const exactFull = paths.find((p) => p.full === needle);
  if (exactFull) return { id: exactFull.cat.id, label: buildCategoryPathLabel(exactFull.cat.id, categories) };

  const segments = needle
    .split(/[>/›|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const last = segments.at(-1) ?? needle;

  const exactLeaf = paths.find((p) => p.name === last || p.slug === slugify(last));
  if (exactLeaf) return { id: exactLeaf.cat.id, label: buildCategoryPathLabel(exactLeaf.cat.id, categories) };

  const partial = paths.find((p) => p.full.includes(last) || last.includes(p.name));
  if (partial) return { id: partial.cat.id, label: buildCategoryPathLabel(partial.cat.id, categories) };

  return { id: null, label: categoryPath };
}

function resolveTaxonomyBrand(
  brandName: string,
  brands: TaxonomyBrandRef[],
): { id: string | null; label: string } {
  const needle = normalizeText(brandName);
  if (!needle) return { id: null, label: "" };
  const exact = brands.find(
    (b) => normalizeText(b.name) === needle || normalizeText(b.slug) === slugify(needle),
  );
  if (exact) return { id: exact.id, label: exact.name };
  const partial = brands.find((b) => {
    const bn = normalizeText(b.name);
    return bn.length >= 3 && (needle.includes(bn) || bn.includes(needle));
  });
  if (partial) return { id: partial.id, label: partial.name };
  return { id: null, label: brandName };
}

function tokenSimilarity(a: string, b: string): number {
  const ta = new Set(normalizeText(a).split(/[^a-z0-9]+/).filter((t) => t.length >= 2));
  const tb = new Set(normalizeText(b).split(/[^a-z0-9]+/).filter((t) => t.length >= 2));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared++;
  }
  return shared / Math.max(ta.size, tb.size);
}

export function matchExistingProduct(
  draft: ImportedProductDraft,
  existingProducts: ExistingCatalogProduct[],
): {
  product: ExistingCatalogProduct | null;
  reason: "sku" | "slug" | "name" | "similar" | "absorbed" | null;
} {
  const live = existingProducts.filter((p) => !p.absorbed_by);
  const absorbed = existingProducts.filter((p) => Boolean(p.absorbed_by));

  const sku = normalizeText(draft.sku);
  if (sku) {
    const bySku = live.find((p) => normalizeText(p.sku) === sku);
    if (bySku) return { product: bySku, reason: "sku" };
  }

  const cleanSlug = slugify(draft.slug || draft.name);
  if (cleanSlug) {
    const bySlug = live.find((p) => p.slug.toLowerCase() === cleanSlug);
    if (bySlug) return { product: bySlug, reason: "slug" };
  }

  const normName = normalizeText(draft.name);
  if (normName) {
    const byName = live.find((p) => normalizeText(p.name) === normName);
    if (byName) return { product: byName, reason: "name" };
  }

  if (cleanSlug) {
    const absorbedHit = absorbed.find(
      (p) => p.slug.toLowerCase() === cleanSlug || normalizeText(p.name) === normName,
    );
    if (absorbedHit) return { product: absorbedHit, reason: "absorbed" };
  }

  let best: { product: ExistingCatalogProduct; score: number } | null = null;
  for (const p of live) {
    const score = tokenSimilarity(draft.name, p.name);
    if (score >= 0.72 && (!best || score > best.score)) {
      best = { product: p, score };
    }
  }
  if (best) return { product: best.product, reason: "similar" };

  return { product: null, reason: null };
}

function buildVariantMatches(
  draftVariants: ImportedVariantDraft[],
  existingProduct: ExistingCatalogProduct | null,
): VariantMatchDiff[] {
  const existingVars = existingProduct ? parseVariants(existingProduct.variants) : [];
  return draftVariants.map((dv, draftIndex) => {
    const skuNorm = normalizeText(dv.sku);
    const nameNorm = normalizeText(dv.name);
    const hit = existingVars.find((ev) => {
      if (skuNorm && normalizeText(ev.sku) === skuNorm) return true;
      return normalizeText(ev.name) === nameNorm;
    });
    return {
      draftIndex,
      name: dv.name,
      matchedExistingId: hit?.id ?? null,
      matchedExistingName: hit?.name ?? null,
      preservesCommercialConfig: Boolean(
        hit &&
          (hit.custom_buttons !== null ||
            hit.allowed_payment_method_ids !== null ||
            hit.inheritance_frozen),
      ),
    };
  });
}

export function buildImportPreview(
  drafts: ImportedProductDraft[],
  existingProducts: ExistingCatalogProduct[],
  categories: TaxonomyCategoryRef[],
  brands: TaxonomyBrandRef[],
): ImportPreviewItem[] {
  const reservedSlugs = existingProducts.map((p) => p.slug);
  const featuredCount = drafts.filter((d) => d.featured).length;
  const featuredOverLimit = drafts.length >= 4 && featuredCount > Math.max(1, Math.ceil(drafts.length * 0.2));

  return drafts.map((draft) => {
    const match = matchExistingProduct(draft, existingProducts);
    const isAbsorbedCollision = match.reason === "absorbed";
    const canUpdate = Boolean(match.product) && !isAbsorbedCollision && match.reason !== "similar";
    const action: ImportAction = canUpdate ? "update" : "create";

    const uniqueSlug = canUpdate
      ? match.product!.slug
      : generateUniqueSlug(draft.slug || draft.name, reservedSlugs).slice(0, 80);
    if (!canUpdate) reservedSlugs.push(uniqueSlug);

    const cat = resolveTaxonomyCategory(draft.category_path, categories);
    const br = resolveTaxonomyBrand(draft.brand_name, brands);

    const warnings: ImportWarning[] = [];
    if (draft.price_cop <= 0) {
      warnings.push({
        code: "price_zero",
        severity: "warning",
        message: "Precio en $0 o no detectado: revisa antes de publicar o actívalo como Solo cotización.",
      });
    }
    if (isAbsorbedCollision) {
      warnings.push({
        code: "absorbed_slug_collision",
        severity: "warning",
        message: `El slug coincide con un producto absorbido/inactivo ("${match.product!.name}"). Se asignó uno nuevo (${uniqueSlug}) para no reactivarlo.`,
      });
    } else if (match.reason === "similar" && match.product) {
      warnings.push({
        code: "possible_duplicate",
        severity: "warning",
        message: `Se parece mucho al producto existente "${match.product.name}". Confirma si deseas actualizarlo o crear uno aparte.`,
      });
    }
    if (draft.category_path && !cat.id) {
      warnings.push({
        code: "missing_category",
        severity: "info",
        message: `Categoría "${draft.category_path}" no encontrada; puedes asignarla o crearla antes de importar.`,
      });
    }
    if (draft.brand_name && !br.id) {
      warnings.push({
        code: "missing_brand",
        severity: "info",
        message: `Marca "${draft.brand_name}" no encontrada; puedes asignarla o crearla antes de importar.`,
      });
    }
    const totalImages =
      draft.image_candidates.length +
      (draft.local_file_keys?.length ?? 0) +
      draft.variants.reduce(
        (acc, v) => acc + v.image_candidates.length + (v.local_file_keys?.length ?? 0),
        0,
      );
    if (totalImages === 0 && !(canUpdate && match.product?.image_url)) {
      warnings.push({
        code: "missing_images",
        severity: "info",
        message: "Sin imágenes detectadas. Puedes subir fotos desde tu compu antes de guardar.",
      });
    }
    if (draft.quote_only) {
      warnings.push({
        code: "quote_only_flagged",
        severity: "info",
        message: "Marcado como solo cotización / bajo pedido.",
      });
    }
    if (featuredOverLimit && draft.featured) {
      warnings.push({
        code: "featured_over_limit",
        severity: "info",
        message: `Hay ${featuredCount} destacados en este lote (>20%). Revisa si conviene reducirlos.`,
      });
    }
    const hygieneCheck = applySupplierHygieneToDraft(draft);
    if (hygieneCheck.remainingBrandMentions.length > 0) {
      warnings.push({
        code: "supplier_reference",
        severity: "warning",
        message: `Posible mención a proveedor detectada (${hygieneCheck.remainingBrandMentions.join(", ")}). Revísala antes de guardar.`,
      });
    }

    return {
      draft,
      action,
      matchedProduct: isAbsorbedCollision ? null : match.product,
      matchReason: match.reason,
      categoryId: cat.id ?? (canUpdate ? match.product!.category_id : null),
      categoryLabel: cat.label,
      brandId: br.id ?? (canUpdate ? match.product!.brand_id : null),
      brandLabel: br.label,
      uniqueSlug,
      selectedImageUrls: [...draft.image_candidates],
      selectedLocalFileKeys: [...(draft.local_file_keys ?? [])],
      variantMatches: buildVariantMatches(draft.variants, canUpdate ? match.product : null),
      warnings,
      active: draft.price_cop > 0 || draft.quote_only,
      quickBuy: canUpdate
        ? { whatsapp: false, cart: false }
        : {
            whatsapp: DEFAULT_QUICK_BUY_SELECTION.whatsapp,
            cart: !draft.quote_only && DEFAULT_QUICK_BUY_SELECTION.cart,
          },
      updateFields: {
        price: draft.price_cop > 0,
        stock: true,
        short: Boolean(draft.short.trim()),
        description: Boolean(draft.description.trim()),
        specs: draft.specs.length > 0,
        images: draft.image_candidates.length > 0 || (draft.local_file_keys?.length ?? 0) > 0,
        taxonomy: Boolean(cat.id || br.id),
        variants: draft.variants.length > 0,
        featured: false,
        quoteOnly: false,
      },
    };
  });
}

/**
 * Fusiona variantes importadas con las existentes preservando SIEMPRE IDs,
 * `custom_buttons`, `allowed_payment_method_ids` e `inheritance_frozen`.
 */
export function mergeVariantsSafely(
  existingVariants: ProductVariant[],
  importedVariants: ImportedVariantDraft[],
  uploadedVariantImages: Record<number, string[]> = {},
): ProductVariant[] {
  const existingCopy = parseVariants(existingVariants);
  const usedIds = new Set<string>();
  const merged: ProductVariant[] = [];

  importedVariants.forEach((iv, idx) => {
    const skuNorm = normalizeText(iv.sku);
    const nameNorm = normalizeText(iv.name);
    const hit = existingCopy.find((ev) => {
      if (usedIds.has(ev.id)) return false;
      if (skuNorm && normalizeText(ev.sku) === skuNorm) return true;
      return normalizeText(ev.name) === nameNorm;
    });
    const uploaded = uploadedVariantImages[idx] ?? [];

    if (hit) {
      usedIds.add(hit.id);
      const nextImages = uploaded.length ? uploaded : hit.images;
      merged.push({
        ...hit,
        name: iv.name.trim() || hit.name,
        sku: iv.sku ?? hit.sku ?? null,
        price_cop: iv.price_cop !== null && iv.price_cop !== undefined ? iv.price_cop : hit.price_cop,
        stock: iv.stock !== null && iv.stock !== undefined ? iv.stock : hit.stock,
        is_active: iv.is_active,
        short: iv.short?.trim() ? iv.short.trim() : hit.short,
        description: iv.description?.trim() ? sanitizeProductHtml(iv.description) : hit.description,
        specs: iv.specs?.length ? iv.specs : hit.specs,
        image_url: nextImages[0] ?? hit.image_url,
        images: nextImages,
      });
    } else {
      const fresh = newVariant();
      merged.push({
        ...fresh,
        name: iv.name.trim(),
        sku: iv.sku ?? null,
        price_cop: iv.price_cop ?? null,
        stock: iv.stock ?? null,
        is_active: iv.is_active,
        featured: Boolean(iv.featured),
        short: (iv.short ?? "").trim(),
        description: sanitizeProductHtml(iv.description),
        specs: iv.specs ?? [],
        image_url: uploaded[0] ?? null,
        images: uploaded,
      });
    }
  });

  // Conserva variantes existentes que no aparecieron en el lote importado para no borrar historial/stock.
  for (const ev of existingCopy) {
    if (!usedIds.has(ev.id)) merged.push(ev);
  }

  return merged;
}

export function buildSafeProductPayload(
  item: ImportPreviewItem,
  uploadedParentImages: string[],
  uploadedVariantImages: Record<number, string[]> = {},
): Record<string, unknown> {
  const { draft, matchedProduct } = item;
  const hygieneOpts = { sourceUrl: draft.source_url };
  const cleanDescription = cleanSupplierTextAndUrls(
    sanitizeProductHtml(draft.description),
    hygieneOpts,
  ).cleaned;
  const cleanShort = cleanSupplierTextAndUrls(draft.short, hygieneOpts).cleaned;
  const cleanKiaraTip = cleanSupplierTextAndUrls(draft.kiara_tip, hygieneOpts).cleaned;
  const cleanSpecs = cleanSupplierSpecs(draft.specs, hygieneOpts).specs;
  const cleanDraftVariants = draft.variants.map((v) => ({
    ...v,
    short: v.short !== undefined ? cleanSupplierTextAndUrls(v.short, hygieneOpts).cleaned : v.short,
    description:
      v.description !== undefined
        ? cleanSupplierTextAndUrls(sanitizeProductHtml(v.description), hygieneOpts).cleaned
        : v.description,
    specs: v.specs ? cleanSupplierSpecs(v.specs, hygieneOpts).specs : v.specs,
  }));

  if (item.action === "update" && matchedProduct) {
    const patch: Record<string, unknown> = {
      name: draft.name.trim() || matchedProduct.name,
      sku: draft.sku?.trim() || matchedProduct.sku,
      kiara_tip: cleanKiaraTip || matchedProduct.kiara_tip,
    };
    if (item.updateFields.quoteOnly) {
      patch.quote_only = draft.quote_only;
    }
    if (item.updateFields.price && draft.price_cop > 0) patch.price_cop = Math.round(draft.price_cop);
    if (item.updateFields.stock) patch.stock = Math.max(0, Math.round(draft.stock));
    if (item.updateFields.short && cleanShort) patch.short = cleanShort;
    if (item.updateFields.description && cleanDescription) patch.description = cleanDescription;
    if (item.updateFields.specs && cleanSpecs.length > 0) patch.specs = cleanSpecs;
    if (item.updateFields.taxonomy) {
      if (item.categoryId) patch.category_id = item.categoryId;
      if (item.brandId) patch.brand_id = item.brandId;
    }
    if (item.updateFields.images && uploadedParentImages.length > 0) {
      patch.image_url = uploadedParentImages[0];
      patch.images = uploadedParentImages;
    }
    if (item.updateFields.variants && cleanDraftVariants.length > 0) {
      patch.variant_label = draft.variant_label || matchedProduct.variant_label || "Color";
      patch.variants = mergeVariantsSafely(
        matchedProduct.variants,
        cleanDraftVariants,
        uploadedVariantImages,
      );
    }
    if (item.updateFields.featured) patch.featured = draft.featured;
    const effectiveQuoteOnly = item.updateFields.quoteOnly
      ? draft.quote_only
      : matchedProduct.quote_only;
    const existingButtons = parseProductButtons(matchedProduct.custom_buttons);
    const mergedButtons = applyQuickBuyButtons(existingButtons, item.quickBuy, {
      quoteOnly: effectiveQuoteOnly,
      mode: "merge",
    });
    if (mergedButtons.addedWhatsapp || mergedButtons.addedCart) {
      patch.custom_buttons = mergedButtons.buttons;
    }
    return patch;
  }

  return {
    slug: (item.uniqueSlug || slugify(draft.name) || "producto").slice(0, 80),
    name: draft.name.trim(),
    price_cop: Math.max(0, Math.round(draft.price_cop)),
    stock: Math.max(0, Math.round(draft.stock)),
    sku: draft.sku?.trim() || null,
    category_id: item.categoryId || null,
    brand_id: item.brandId || null,
    short: cleanShort,
    description: cleanDescription,
    kiara_tip: cleanKiaraTip,
    specs: cleanSpecs,
    image_url: uploadedParentImages[0] ?? null,
    images: uploadedParentImages,
    featured: draft.featured,
    active: item.active,
    quote_only: draft.quote_only,
    variant_label: draft.variant_label || "Color",
    variants: mergeVariantsSafely([], cleanDraftVariants, uploadedVariantImages),
    btn_text: "Ver más",
    show_whatsapp: false,
    hide_default_cta: false,
    accepts_3d_file: false,
    custom_buttons: applyQuickBuyButtons([], item.quickBuy, {
      quoteOnly: draft.quote_only,
      mode: "merge",
    }).buttons,
    allowed_payment_method_ids: [],
  };
}

// ---------------------------------------------------------------------------
// Carpeta local del usuario (navegador, 100% compatible con Cloudflare)
// ---------------------------------------------------------------------------

export type LocalFolderSummary = {
  drafts: ImportedProductDraft[];
  filesByKey: Record<string, File>;
  companionText: string;
  imageCount: number;
  textFileNames: string[];
};

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)$/i;
const TEXT_EXT_RE = /\.(txt|md|csv|json|tsv)$/i;

function prettifyFileTitle(raw: string): string {
  return raw
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function groupLocalFolderFiles(
  files: { file: File; relativePath?: string }[],
): LocalFolderSummary {
  const filesByKey: Record<string, File> = {};
  const byGroup = new Map<string, { keys: string[]; fileNames: string[]; texts: string[] }>();
  const globalTexts: string[] = [];
  const textFileNames: string[] = [];
  let imageCount = 0;

  for (let idx = 0; idx < files.length; idx++) {
    const entry = files[idx];
    const rel = (entry.relativePath || entry.file.webkitRelativePath || entry.file.name).replace(/\\/g, "/");
    const parts = rel.split("/").filter(Boolean);
    const fileName = parts.at(-1) ?? entry.file.name;

    if (fileName.startsWith(".") || /^thumbs\.db$/i.test(fileName)) continue;

    if (IMAGE_EXT_RE.test(fileName)) {
      // Si viene como `CarpetaRaiz/SubcarpetaProducto/Color.jpg`, agrupa por `SubcarpetaProducto`.
      const groupName =
        parts.length >= 3
          ? parts[parts.length - 2]
          : parts.length === 2
            ? parts[0]
            : prettifyFileTitle(fileName) || "Producto";
      const key = `local-${idx}-${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      filesByKey[key] = entry.file;
      const bucket = byGroup.get(groupName) ?? { keys: [], fileNames: [], texts: [] };
      bucket.keys.push(key);
      bucket.fileNames.push(fileName);
      byGroup.set(groupName, bucket);
      imageCount++;
    } else if (TEXT_EXT_RE.test(fileName)) {
      textFileNames.push(rel);
      globalTexts.push(`ARCHIVO: ${rel}`);
    }
  }

  const drafts: ImportedProductDraft[] = [];
  const usedGroupKeys = new Set<string>();
  for (const [groupName, bucket] of byGroup.entries()) {
    const cleanName = prettifyFileTitle(groupName) || groupName;
    const baseKey = (slugify(groupName) || slugify(cleanName) || "producto").slice(0, 80);
    let groupKey = baseKey;
    let suffix = 2;
    while (usedGroupKeys.has(groupKey)) {
      groupKey = `${baseKey.slice(0, 74)}-${suffix++}`;
    }
    usedGroupKeys.add(groupKey);

    const isVariantFolder = bucket.keys.length >= 2;
    const variants: ImportedVariantDraft[] = isVariantFolder
      ? bucket.fileNames.map((fn, i) => ({
          name: prettifyFileTitle(fn) || `Opción ${i + 1}`,
          price_cop: null,
          stock: null,
          is_active: true,
          featured: false,
          short: "",
          description: "",
          image_candidates: [],
          local_file_keys: [bucket.keys[i]],
        }))
      : [];

    drafts.push({
      tempId: makeTempId("folder"),
      name: cleanName,
      slug: (slugify(cleanName) || "producto").slice(0, 80),
      brand_name: "",
      category_path: "",
      price_cop: 0,
      stock: 0,
      sku: null,
      short: "",
      description: "",
      kiara_tip: "",
      specs: [],
      variant_label: "Opción",
      variants,
      image_candidates: [],
      local_group_key: groupKey,
      local_file_keys: [...bucket.keys],
      quote_only: false,
      featured: false,
      featured_reason: "",
      needs_review: true,
      notes_for_review: `Importado desde carpeta local (${bucket.keys.length} foto${bucket.keys.length === 1 ? "" : "s"}). Revisa precio, categoría y descripción.`,
    });
  }

  return {
    drafts,
    filesByKey,
    companionText: globalTexts.join("\n"),
    imageCount,
    textFileNames,
  };
}

const UNMATCHED_LOCAL_FOLDER_NOTE =
  "No se pudo enlazar automáticamente con el texto de la IA; revisa y completa los datos.";

function draftHasLocalMedia(draft: ImportedProductDraft): boolean {
  if ((draft.local_file_keys?.length ?? 0) > 0) return true;
  return draft.variants.some((v) => (v.local_file_keys?.length ?? 0) > 0);
}

/**
 * Re-vincula de forma determinista las fotos locales de una carpeta con los borradores
 * devueltos por la IA, descartando claves inventadas y conservando siempre cualquier
 * subcarpeta con fotos que la IA haya omitido.
 */
export function reattachLocalFolderMedia(
  aiDrafts: ImportedProductDraft[],
  localDrafts: ImportedProductDraft[],
): ImportedProductDraft[] {
  if (localDrafts.length === 0) return aiDrafts;

  const validGroupKeys = new Set<string>();
  const validFileKeys = new Set<string>();
  for (const ld of localDrafts) {
    if (ld.local_group_key) validGroupKeys.add(ld.local_group_key);
    for (const k of ld.local_file_keys ?? []) validFileKeys.add(k);
    for (const v of ld.variants) {
      for (const k of v.local_file_keys ?? []) validFileKeys.add(k);
    }
  }

  const matchedLocalIndices = new Set<number>();

  const findBestLocalMatchIndex = (aiDraft: ImportedProductDraft): number => {
    const aiGroupKey = aiDraft.local_group_key?.trim();
    if (aiGroupKey) {
      const exactUnmatched = localDrafts.findIndex(
        (ld, i) => !matchedLocalIndices.has(i) && ld.local_group_key === aiGroupKey,
      );
      if (exactUnmatched >= 0) return exactUnmatched;
    }

    const aiNormName = normalizeText(aiDraft.name);
    const aiSlug = slugify(aiDraft.slug || aiDraft.name);
    const aiNameSlug = slugify(aiDraft.name);

    const exactNameOrSlug = localDrafts.findIndex((ld, i) => {
      if (matchedLocalIndices.has(i)) return false;
      const ldNorm = normalizeText(ld.name);
      const ldSlug = slugify(ld.slug || ld.name);
      return (
        (aiNormName && ldNorm === aiNormName) ||
        (aiSlug && (ldSlug === aiSlug || ld.local_group_key === aiSlug)) ||
        (aiNameSlug && (ldSlug === aiNameSlug || ld.local_group_key === aiNameSlug))
      );
    });
    if (exactNameOrSlug >= 0) return exactNameOrSlug;

    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < localDrafts.length; i++) {
      if (matchedLocalIndices.has(i)) continue;
      const ld = localDrafts[i];
      const ldNorm = normalizeText(ld.name);
      let score = tokenSimilarity(aiDraft.name, ld.name);
      if (aiSlug && ld.slug) {
        score = Math.max(score, tokenSimilarity(aiSlug.replace(/-/g, " "), ld.slug.replace(/-/g, " ")));
      }
      if (
        aiNormName.length >= 4 &&
        ldNorm.length >= 4 &&
        (aiNormName.includes(ldNorm) || ldNorm.includes(aiNormName))
      ) {
        score = Math.max(score, 0.55);
      }
      if (score >= 0.45 && score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const mergeUniqueKeys = (...lists: (string[] | undefined)[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const list of lists) {
      if (!list) continue;
      for (const k of list) {
        if (!validFileKeys.has(k) || seen.has(k)) continue;
        seen.add(k);
        out.push(k);
      }
    }
    return out;
  };

  const linked: ImportedProductDraft[] = aiDrafts.map((aiDraft) => {
    const matchIdx = findBestLocalMatchIndex(aiDraft);

    if (matchIdx < 0) {
      const safeParentKeys = filterAllowedKeys(aiDraft.local_file_keys, validFileKeys);
      const safeGroupKey =
        aiDraft.local_group_key && validGroupKeys.has(aiDraft.local_group_key)
          ? aiDraft.local_group_key
          : undefined;
      return {
        ...aiDraft,
        local_group_key: safeGroupKey,
        local_file_keys: safeParentKeys.length > 0 ? safeParentKeys : undefined,
        variants: aiDraft.variants.map((v) => {
          const safeVarKeys = filterAllowedKeys(v.local_file_keys, validFileKeys);
          return safeVarKeys.length > 0
            ? { ...v, local_file_keys: safeVarKeys }
            : { ...v, local_file_keys: undefined };
        }),
      };
    }

    matchedLocalIndices.add(matchIdx);
    const localDraft = localDrafts[matchIdx];
    const localDraftKeySet = new Set<string>([
      ...(localDraft.local_file_keys ?? []),
      ...localDraft.variants.flatMap((v) => v.local_file_keys ?? []),
    ]);

    const parentKeys = mergeUniqueKeys(
      (aiDraft.local_file_keys ?? []).filter((k) => localDraftKeySet.has(k)),
      localDraft.local_file_keys,
    );

    const usedLocalVariantIndices = new Set<number>();
    const nextVariants: ImportedVariantDraft[] = aiDraft.variants.map((av) => {
      const aiValidVarKeys = filterAllowedKeys(av.local_file_keys, localDraftKeySet);
      if (aiValidVarKeys.length > 0) {
        localDraft.variants.forEach((lv, lvi) => {
          if ((lv.local_file_keys ?? []).some((k) => aiValidVarKeys.includes(k))) {
            usedLocalVariantIndices.add(lvi);
          }
        });
        return { ...av, local_file_keys: aiValidVarKeys };
      }

      const avNorm = normalizeText(av.name);
      const avSlug = slugify(av.name);
      let hitIdx = localDraft.variants.findIndex((lv, lvi) => {
        if (usedLocalVariantIndices.has(lvi)) return false;
        const lvNorm = normalizeText(lv.name);
        return (avNorm && lvNorm === avNorm) || (avSlug && slugify(lv.name) === avSlug);
      });

      if (hitIdx < 0) {
        let bestVarScore = 0;
        for (let lvi = 0; lvi < localDraft.variants.length; lvi++) {
          if (usedLocalVariantIndices.has(lvi)) continue;
          const lv = localDraft.variants[lvi];
          const lvNorm = normalizeText(lv.name);
          let score = tokenSimilarity(av.name, lv.name);
          if (
            avNorm.length >= 3 &&
            lvNorm.length >= 3 &&
            (avNorm.includes(lvNorm) || lvNorm.includes(avNorm))
          ) {
            score = Math.max(score, 0.55);
          }
          if (score >= 0.5 && score > bestVarScore) {
            bestVarScore = score;
            hitIdx = lvi;
          }
        }
      }

      if (hitIdx >= 0) {
        usedLocalVariantIndices.add(hitIdx);
        const lvKeys = filterAllowedKeys(localDraft.variants[hitIdx].local_file_keys, validFileKeys);
        return {
          ...av,
          ...(lvKeys.length > 0 ? { local_file_keys: lvKeys } : { local_file_keys: undefined }),
        };
      }

      return { ...av, local_file_keys: undefined };
    });

    return {
      ...aiDraft,
      local_group_key: localDraft.local_group_key,
      local_file_keys: parentKeys,
      variants: nextVariants,
    };
  });

  // Conserva siempre cualquier subcarpeta local con fotos que la IA omitió.
  for (let i = 0; i < localDrafts.length; i++) {
    if (matchedLocalIndices.has(i)) continue;
    const ld = localDrafts[i];
    if (!draftHasLocalMedia(ld)) continue;
    const existingNote = (ld.notes_for_review ?? "").trim();
    const nextNote = existingNote.includes(UNMATCHED_LOCAL_FOLDER_NOTE)
      ? existingNote
      : existingNote
        ? `${existingNote} ${UNMATCHED_LOCAL_FOLDER_NOTE}`
        : UNMATCHED_LOCAL_FOLDER_NOTE;
    linked.push({
      ...ld,
      needs_review: true,
      notes_for_review: nextNote,
    });
  }

  return linked;
}

// ---------------------------------------------------------------------------
// Extracción estructurada sin Playwright (100% compatible con Cloudflare)
// ---------------------------------------------------------------------------

function resolveAbsoluteHttpsUrl(candidate: string | undefined | null, baseUrl: string): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith("data:")) return null;
  try {
    const abs = new URL(trimmed, baseUrl).toString();
    return isSafePublicHttpsUrl(abs) ? abs : null;
  } catch {
    return null;
  }
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractStructuredCatalogFromHtml(
  html: string,
  baseUrl: string,
): {
  products: ImportedProductDraft[];
  imageCandidates: string[];
  rawText: string;
} {
  const products: ImportedProductDraft[] = [];
  const allImages = new Set<string>();

  const pushImg = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const abs = resolveAbsoluteHttpsUrl(raw, baseUrl);
    if (abs && !/(logo|favicon|icon|pixel|sprite|badge|payment)/i.test(abs)) {
      allImages.add(abs);
    }
  };

  // 1. JSON-LD schema.org
  const ldRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = ldRegex.exec(html)) !== null) {
    try {
      const json = JSON.parse(match[1].trim());
      const nodes: Record<string, unknown>[] = [];
      const collect = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(collect);
          return;
        }
        const obj = node as Record<string, unknown>;
        nodes.push(obj);
        if (Array.isArray(obj["@graph"])) obj["@graph"].forEach(collect);
        if (Array.isArray(obj.itemListElement)) obj.itemListElement.forEach(collect);
        if (obj.item && typeof obj.item === "object") collect(obj.item);
      };
      collect(json);

      for (const n of nodes) {
        const typeVal = n["@type"];
        const isProduct =
          typeVal === "Product" ||
          (Array.isArray(typeVal) && typeVal.includes("Product"));
        if (!isProduct) continue;

        const name = typeof n.name === "string" ? n.name.trim() : "";
        if (!name) continue;

        const rawImages = Array.isArray(n.image) ? n.image : n.image ? [n.image] : [];
        const imgs: string[] = [];
        for (const ri of rawImages) {
          const urlStr =
            typeof ri === "string"
              ? ri
              : ri && typeof ri === "object" && typeof (ri as { url?: unknown }).url === "string"
                ? ((ri as { url: string }).url)
                : "";
          const abs = resolveAbsoluteHttpsUrl(urlStr, baseUrl);
          if (abs) {
            imgs.push(abs);
            allImages.add(abs);
          }
        }

        const offers = Array.isArray(n.offers) ? n.offers[0] : n.offers;
        const offerObj = offers && typeof offers === "object" ? (offers as Record<string, unknown>) : null;
        const price = offerObj ? toInt(offerObj.price ?? offerObj.lowPrice, 0) : 0;
        const availability = typeof offerObj?.availability === "string" ? offerObj.availability : "";
        const inStock = availability ? !/OutOfStock|SoldOut/i.test(availability) : false;

        const brandRaw = n.brand;
        const brandName =
          typeof brandRaw === "string"
            ? brandRaw
            : brandRaw && typeof brandRaw === "object" && typeof (brandRaw as { name?: unknown }).name === "string"
              ? ((brandRaw as { name: string }).name)
              : "";

        const desc = typeof n.description === "string" ? sanitizeProductHtml(n.description) : "";
        products.push(
          applySupplierHygieneToDraft({
            tempId: makeTempId("ld"),
            name,
            slug: (slugify(name) || "producto").slice(0, 80),
            brand_name: brandName.trim(),
            category_path: typeof n.category === "string" ? n.category.trim() : "",
            price_cop: price,
            stock: inStock ? 1 : 0,
            sku: typeof n.sku === "string" ? n.sku.trim() : null,
            short: stripHtmlTags(desc).slice(0, 180),
            description: desc,
            kiara_tip: "",
            specs: [],
            variant_label: "Color",
            variants: [],
            image_candidates: Array.from(new Set(imgs)),
            quote_only: false,
            featured: false,
            featured_reason: "",
            needs_review: price === 0,
            notes_for_review: "Extraído desde JSON-LD (schema.org/Product).",
            source_url: baseUrl,
          }).draft,
        );
      }
    } catch {
      // Ignora bloques JSON-LD malformados
    }
  }

  // 2. Open Graph fallback si no hubo JSON-LD
  const metaContent = (attr: string, name: string): string => {
    const re = new RegExp(
      `<meta[^>]*${attr}=["']${name}["'][^>]*content=["']([^"']+)["'][^>]*>|<meta[^>]*content=["']([^"']+)["'][^>]*${attr}=["']${name}["'][^>]*>`,
      "i",
    );
    const m = html.match(re);
    return (m?.[1] ?? m?.[2] ?? "").trim();
  };

  const ogTitle = metaContent("property", "og:title") || metaContent("name", "twitter:title");
  const ogDesc =
    metaContent("property", "og:description") || metaContent("name", "description");
  const ogImage = metaContent("property", "og:image");
  const ogPrice =
    metaContent("property", "product:price:amount") ||
    metaContent("property", "og:price:amount");
  if (ogImage) pushImg(ogImage);

  // Recolección adicional de <img> reales para ofrecer selector visual
  const imgRegex = /<img[^>]+(?:src|data-src)=["']([^"']+)["'][^>]*>/gi;
  let im: RegExpExecArray | null;
  while ((im = imgRegex.exec(html)) !== null && allImages.size < 40) {
    pushImg(im[1]);
  }

  if (!products.length && ogTitle) {
    const price = toInt(ogPrice, 0);
    products.push(
      applySupplierHygieneToDraft({
        tempId: makeTempId("og"),
        name: ogTitle,
        slug: (slugify(ogTitle) || "producto").slice(0, 80),
        brand_name: "",
        category_path: "",
        price_cop: price,
        stock: 0,
        sku: null,
        short: ogDesc.slice(0, 180),
        description: sanitizeProductHtml(ogDesc),
        kiara_tip: "",
        specs: [],
        variant_label: "Color",
        variants: [],
        image_candidates: Array.from(allImages).slice(0, 8),
        quote_only: false,
        featured: false,
        featured_reason: "",
        needs_review: true,
        notes_for_review: "Extraído desde metadatos Open Graph. Se recomienda analizar con IA.",
        source_url: baseUrl,
      }).draft,
    );
  }

  const rawText = stripHtmlTags(html).slice(0, 18_000);
  return {
    products,
    imageCandidates: Array.from(allImages),
    rawText,
  };
}

export function normalizeShopifyProductsJson(
  payload: unknown,
  baseUrl: string,
): ImportedProductDraft[] {
  const rawList =
    payload && typeof payload === "object"
      ? Array.isArray((payload as { products?: unknown }).products)
        ? (payload as { products: Record<string, unknown>[] }).products
        : (payload as { product?: unknown }).product &&
            typeof (payload as { product?: unknown }).product === "object"
          ? [(payload as { product: Record<string, unknown> }).product]
          : []
      : [];

  const drafts: ImportedProductDraft[] = [];
  for (const p of rawList.slice(0, 60)) {
    const title = typeof p.title === "string" ? p.title.trim() : "";
    if (!title) continue;
    const bodyHtml = typeof p.body_html === "string" ? sanitizeProductHtml(p.body_html) : "";
    const imagesRaw = Array.isArray(p.images) ? p.images : [];
    const imageMapById = new Map<string, string>();
    const allImages: string[] = [];
    for (const img of imagesRaw) {
      if (!img || typeof img !== "object") continue;
      const src = typeof (img as { src?: unknown }).src === "string" ? (img as { src: string }).src : "";
      const abs = resolveAbsoluteHttpsUrl(src, baseUrl);
      if (!abs) continue;
      allImages.push(abs);
      if ((img as { id?: unknown }).id !== undefined) {
        imageMapById.set(String((img as { id: unknown }).id), abs);
      }
    }
    const rawVariants = Array.isArray(p.variants) ? p.variants : [];
    const firstPrice = rawVariants[0] && typeof rawVariants[0] === "object"
      ? toInt((rawVariants[0] as { price?: unknown }).price, 0)
      : 0;

    const multiVariant =
      rawVariants.length > 1 ||
      (rawVariants.length === 1 &&
        typeof (rawVariants[0] as { title?: unknown }).title === "string" &&
        (rawVariants[0] as { title: string }).title.toLowerCase() !== "default title");

    const variants: ImportedVariantDraft[] = multiVariant
      ? rawVariants
          .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
          .map((v) => {
            const vImg =
              v.featured_image && typeof v.featured_image === "object" && typeof (v.featured_image as { src?: unknown }).src === "string"
                ? resolveAbsoluteHttpsUrl((v.featured_image as { src: string }).src, baseUrl)
                : v.image_id !== undefined
                  ? (imageMapById.get(String(v.image_id)) ?? null)
                  : null;
            return {
              name: typeof v.title === "string" ? v.title.trim() : "Variante",
              sku: typeof v.sku === "string" && v.sku.trim() ? v.sku.trim() : null,
              price_cop: toNullableInt(v.price),
              stock: v.available === true ? 1 : v.available === false ? 0 : null,
              is_active: true,
              featured: false,
              short: "",
              description: "",
              image_candidates: vImg ? [vImg] : [],
            };
          })
      : [];

    const optionsRaw = Array.isArray(p.options) ? p.options : [];
    const firstOptionName =
      optionsRaw[0] && typeof optionsRaw[0] === "object" && typeof (optionsRaw[0] as { name?: unknown }).name === "string"
        ? (optionsRaw[0] as { name: string }).name
        : "Color";

    drafts.push(
      applySupplierHygieneToDraft({
        tempId: makeTempId("shop"),
        name: title,
        slug: (slugify(typeof p.handle === "string" ? p.handle : title) || "producto").slice(0, 80),
        brand_name: typeof p.vendor === "string" ? p.vendor.trim() : "",
        category_path: typeof p.product_type === "string" ? p.product_type.trim() : "",
        price_cop: firstPrice,
        stock: variants.some((v) => (v.stock ?? 0) > 0) ? 1 : 0,
        sku:
          !multiVariant && rawVariants[0] && typeof (rawVariants[0] as { sku?: unknown }).sku === "string"
            ? ((rawVariants[0] as { sku: string }).sku.trim() || null)
            : null,
        short: stripHtmlTags(bodyHtml).slice(0, 180),
        description: bodyHtml,
        kiara_tip: "",
        specs: [],
        variant_label: firstOptionName === "Title" ? "Color" : firstOptionName,
        variants,
        image_candidates: Array.from(new Set(allImages)).slice(0, 12),
        quote_only: false,
        featured: false,
        featured_reason: "",
        needs_review: firstPrice === 0,
        notes_for_review: "Extraído desde catálogo estructurado Shopify.",
        source_url: baseUrl,
      }).draft,
    );
  }

  return drafts;
}

export function normalizeWooStoreProductsJson(
  payload: unknown,
  baseUrl: string,
): ImportedProductDraft[] {
  if (!Array.isArray(payload)) return [];
  const drafts: ImportedProductDraft[] = [];

  for (const raw of payload.slice(0, 60)) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const name = typeof p.name === "string" ? p.name.trim() : "";
    if (!name) continue;

    const prices = p.prices && typeof p.prices === "object" ? (p.prices as Record<string, unknown>) : null;
    const minorUnit = typeof prices?.currency_minor_unit === "number" ? prices.currency_minor_unit : 0;
    const rawPriceNum = prices ? Number(prices.price ?? prices.regular_price ?? 0) : 0;
    const price = Number.isFinite(rawPriceNum)
      ? Math.max(0, Math.round(rawPriceNum / Math.pow(10, minorUnit)))
      : 0;

    const images = Array.isArray(p.images)
      ? p.images
          .map((im) =>
            im && typeof im === "object" && typeof (im as { src?: unknown }).src === "string"
              ? resolveAbsoluteHttpsUrl((im as { src: string }).src, baseUrl)
              : null,
          )
          .filter((u): u is string => Boolean(u))
      : [];

    const cats = Array.isArray(p.categories)
      ? p.categories
          .map((c) =>
            c && typeof c === "object" && typeof (c as { name?: unknown }).name === "string"
              ? (c as { name: string }).name.trim()
              : "",
          )
          .filter(Boolean)
      : [];

    const desc = typeof p.description === "string" ? sanitizeProductHtml(p.description) : "";
    const shortDesc = typeof p.short_description === "string" ? stripHtmlTags(p.short_description) : "";

    drafts.push(
      applySupplierHygieneToDraft({
        tempId: makeTempId("woo"),
        name,
        slug: (slugify(typeof p.slug === "string" ? p.slug : name) || "producto").slice(0, 80),
        brand_name: "",
        category_path: cats.join(" › "),
        price_cop: price,
        stock: p.is_in_stock === true ? 1 : 0,
        sku: typeof p.sku === "string" && p.sku.trim() ? p.sku.trim() : null,
        short: (shortDesc || stripHtmlTags(desc)).slice(0, 180),
        description: desc || sanitizeProductHtml(shortDesc),
        kiara_tip: "",
        specs: [],
        variant_label: "Color",
        variants: [],
        image_candidates: Array.from(new Set(images)).slice(0, 12),
        quote_only: false,
        featured: false,
        featured_reason: "",
        needs_review: price === 0,
        notes_for_review: "Extraído desde WooCommerce Store API.",
        source_url: typeof p.permalink === "string" ? p.permalink : baseUrl,
      }).draft,
    );
  }

  return drafts;
}
