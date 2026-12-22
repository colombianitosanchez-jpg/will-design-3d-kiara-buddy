import { z } from "zod";
import { cleanSupplierSpecs, cleanSupplierTextAndUrls, DEFAULT_LEGACY_STORAGE_HOST } from "@/lib/catalog-audit";
import { sanitizeProductHtml, type ExistingCatalogProduct, type ImportedSpec } from "@/lib/catalog-importer";
import { HOME_SECTIONS, parseHomeOrder } from "@/lib/home-sections";
import { menuHref, SERVICE_ANCHORS, SITE_PAGES, type MenuItemRow } from "@/lib/menu";
import { slugify } from "@/lib/product-hierarchy";

export const AGENT_PRODUCT_BATCH_SIZE = 5;
export const UNDO_SNAPSHOT_STORAGE_KEY = "wd3d_store_agent_undo_v1";

/** Únicos campos de `products` que el agente tiene permitido proponer/editar. */
export const ALLOWED_PRODUCT_FIELDS = [
  "short",
  "description",
  "kiara_tip",
  "specs",
  "category_id",
  "brand_id",
] as const;

export type AllowedProductField = (typeof ALLOWED_PRODUCT_FIELDS)[number];

/** Campos blindados que el agente NUNCA debe tocar ni proponer. */
export const BLOCKED_PRODUCT_FIELDS = [
  "price_cop",
  "stock",
  "quote_only",
  "active",
  "custom_buttons",
  "allowed_payment_method_ids",
  "variants",
  "image_url",
  "images",
  "absorbed_by",
  "slug",
  "sku",
  "featured",
] as const;

/** Claves exactas de `site_content` seguras para edición asistida por el agente. */
export const ALLOWED_SITE_CONTENT_KEYS = [
  "site_title",
  "site_subtitle",
  "site_description",
  "seo_servicios_title",
  "seo_home_description",
  "seo_servicios_description",
  "hero_title",
  "hero_subtitle",
  "hero_badge_title",
  "services_section_title",
  "services_section_subtitle",
  "featured_products_title",
  "featured_products_subtitle",
  "portfolio_live_title",
  "portfolio_live_subtitle",
  "store_chip",
  "store_subtitle",
  "quoter_badge",
  "quoter_title",
  "quoter_subtitle",
  "quoter_service_label",
  "quoter_disclaimer",
  "about_title",
  "about_subtitle",
  "about_body",
  "about_mission",
  "about_vision",
  "home_sections_order",
] as const;

export type AllowedSiteContentKey = (typeof ALLOWED_SITE_CONTENT_KEYS)[number];

const ALLOWED_SITE_CONTENT_SET = new Set<string>(ALLOWED_SITE_CONTENT_KEYS);

const FORBIDDEN_SITE_KEY_RE =
  /(secret|token|password|api_key|image_url|media_url|logo_url|favicon_url|_cta_|button|theme|about_stats|hero_stats|about_values_items|about_workshop_items|canonical|contact_email|whatsapp|phone|map_embed|telegram|wompi|smtp)/i;

export function isAllowedSiteContentKey(key: string): key is AllowedSiteContentKey {
  const clean = key.trim();
  if (!ALLOWED_SITE_CONTENT_SET.has(clean)) return false;
  if (FORBIDDEN_SITE_KEY_RE.test(clean)) return false;
  return true;
}

export const ALLOWED_MENU_UPDATE_FIELDS = ["label", "display_order", "is_active"] as const;
export type AllowedMenuUpdateField = (typeof ALLOWED_MENU_UPDATE_FIELDS)[number];

export type AgentCategoryRef = {
  id: string;
  slug: string;
  name: string;
  parent_id: string | null;
  is_active: boolean;
  image_url?: string | null;
};

export type AgentBrandRef = {
  id: string;
  slug: string | null;
  name: string;
  is_active: boolean;
  logo_url?: string | null;
};

export type AgentServiceRef = {
  id: string;
  slug: string;
  title: string;
  lead?: string | null;
  is_active: boolean;
};

export type AgentMenuItemRef = MenuItemRow & {
  is_active: boolean;
};

export type AgentSiteContentRow = {
  key: string;
  value: string;
  section?: string | null;
};

export type StoreIssueSeverity = "alta" | "media" | "info";

export type StoreDiagnosisIssue = {
  id: string;
  area: "products" | "menu" | "site_content" | "taxonomy" | "alerts";
  severity: StoreIssueSeverity;
  title: string;
  detail: string;
  count: number;
  editableByAgent: boolean;
  suggestedAction?: "products_batch" | "site_and_menu";
  suggestedPrompt?: string;
  targetIds?: string[];
};

export type StoreDiagnosisReport = {
  scannedAt: string;
  score: number;
  totals: {
    activeProducts: number;
    missingShort: number;
    missingDescription: number;
    shortDescription: number;
    missingKiaraTip: number;
    missingSpecs: number;
    missingCategory: number;
    missingBrand: number;
    missingImage: number;
    legacyImageProducts: number;
    priceZeroNotQuoteOnly: number;
    stockZeroNotQuoteOnly: number;
    activeCategories: number;
    emptyLeafCategories: string[];
    categoriesMissingImage: number;
    activeBrands: number;
    legacyBrands: number;
    menuItems: number;
    brokenMenuItems: number;
    menuItemsToEmptyCategory: number;
    legacyMenuItems: number;
    activeServices: number;
    servicesMissingLead: number;
    emptySafeContentKeys: string[];
    suspiciousContentKeys: string[];
  };
  productIdsNeedingText: string[];
  editableIssues: StoreDiagnosisIssue[];
  readOnlyAlerts: StoreDiagnosisIssue[];
  homeOrder: string[];
};

const TRUNCATED_OR_SUSPICIOUS_COPY_RE =
  /(\biniciamos en\s*$|^\s*bienvenidos\s*$|\bsiguenos\b|\bmas\b\s*$|\bcolombia\s+es\s+el\s+m[aá]s\b)/i;

function plainTextLength(html: string | null | undefined): number {
  return (html ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim().length;
}

/**
 * Diagnóstico determinístico completo de la tienda (solo lectura).
 * Separa claramente lo corregible por el agente vs alertas comerciales/imágenes blindadas.
 */
export function diagnoseStore(input: {
  products: ExistingCatalogProduct[];
  categories: AgentCategoryRef[];
  brands: AgentBrandRef[];
  menuItems: AgentMenuItemRef[];
  services: AgentServiceRef[];
  siteContent: AgentSiteContentRow[];
  legacyStorageHost?: string;
}): StoreDiagnosisReport {
  const legacyHost = (input.legacyStorageHost ?? DEFAULT_LEGACY_STORAGE_HOST).trim().toLowerCase();
  const activeProducts = input.products.filter((p) => p.active && !p.absorbed_by);
  const activeCategories = input.categories.filter((c) => c.is_active);
  const activeBrands = input.brands.filter((b) => b.is_active);
  const activeServices = input.services.filter((s) => s.is_active);

  const catById = new Map(input.categories.map((c) => [c.id, c]));
  const brandById = new Map(input.brands.map((b) => [b.id, b]));
  const usedCatIds = new Set(activeProducts.map((p) => p.category_id).filter(Boolean) as string[]);
  const parentCatIds = new Set(activeCategories.map((c) => c.parent_id).filter(Boolean) as string[]);

  const emptyLeafCategories = activeCategories
    .filter((c) => !usedCatIds.has(c.id) && !parentCatIds.has(c.id))
    .map((c) => c.name);
  const emptyLeafCatIds = new Set(
    activeCategories.filter((c) => !usedCatIds.has(c.id) && !parentCatIds.has(c.id)).map((c) => c.id),
  );

  const missingShort = activeProducts.filter((p) => !(p.short ?? "").trim());
  const missingDescription = activeProducts.filter((p) => !(p.description ?? "").trim());
  const shortDescription = activeProducts.filter(
    (p) => (p.description ?? "").trim().length > 0 && plainTextLength(p.description) < 80,
  );
  const missingKiaraTip = activeProducts.filter((p) => !(p.kiara_tip ?? "").trim());
  const missingSpecs = activeProducts.filter((p) => !Array.isArray(p.specs) || p.specs.length === 0);
  const missingCategory = activeProducts.filter((p) => !p.category_id);
  const missingBrand = activeProducts.filter((p) => !p.brand_id);
  const missingImage = activeProducts.filter((p) => !(p.image_url ?? "").trim());
  const legacyImageProducts = legacyHost
    ? activeProducts.filter((p) => {
        const cov = (p.image_url ?? "").toLowerCase().includes(legacyHost);
        const gal = (p.images ?? []).some((im) => typeof im === "string" && im.toLowerCase().includes(legacyHost));
        return cov || gal;
      })
    : [];
  const priceZeroNotQuoteOnly = activeProducts.filter((p) => Number(p.price_cop) <= 0 && !p.quote_only);
  const stockZeroNotQuoteOnly = activeProducts.filter((p) => Number(p.stock) === 0 && !p.quote_only);

  const productIdsNeedingText = activeProducts
    .filter(
      (p) =>
        !(p.short ?? "").trim() ||
        plainTextLength(p.description) < 80 ||
        !(p.kiara_tip ?? "").trim() ||
        !Array.isArray(p.specs) ||
        p.specs.length === 0 ||
        !p.category_id ||
        !p.brand_id,
    )
    .map((p) => p.id);

  // Menús
  const activeServiceSlugs = new Set([
    ...activeServices.map((s) => s.slug),
    ...SERVICE_ANCHORS.map((a) => a.value),
  ]);
  const validPages = new Set(SITE_PAGES.map((p) => p.value));

  let brokenMenuItems = 0;
  let menuItemsToEmptyCategory = 0;
  let legacyMenuItems = 0;
  const brokenMenuIds: string[] = [];
  const emptyCatMenuIds: string[] = [];

  for (const m of input.menuItems) {
    if (!m.is_active) continue;
    if (!m.target_kind) {
      legacyMenuItems++;
      continue;
    }
    let broken = false;
    if (m.target_kind === "category") {
      const cat = m.category_id ? catById.get(m.category_id) : null;
      if (!cat || !cat.is_active) broken = true;
      else if (emptyLeafCatIds.has(cat.id)) {
        menuItemsToEmptyCategory++;
        emptyCatMenuIds.push(m.id);
      }
    } else if (m.target_kind === "category_brand") {
      const cat = m.category_id ? catById.get(m.category_id) : null;
      const br = m.brand_id ? brandById.get(m.brand_id) : null;
      if ((m.category_id && (!cat || !cat.is_active)) || (m.brand_id && (!br || !br.is_active))) broken = true;
    } else if (m.target_kind === "service") {
      if (m.service_anchor && !activeServiceSlugs.has(m.service_anchor)) broken = true;
    } else if (m.target_kind === "page") {
      if (m.site_page && !validPages.has(m.site_page) && m.site_page !== "/contacto#cotizador") broken = true;
    } else if (m.target_kind === "url") {
      if (!menuHref(m)) broken = true;
    }
    if (broken) {
      brokenMenuItems++;
      brokenMenuIds.push(m.id);
    }
  }

  // site_content seguro
  const contentMap = new Map(input.siteContent.map((r) => [r.key, r.value ?? ""]));
  const emptySafeContentKeys: string[] = [];
  const suspiciousContentKeys: string[] = [];

  for (const key of ALLOWED_SITE_CONTENT_KEYS) {
    if (key === "home_sections_order") continue;
    const rawVal = contentMap.get(key);
    const trimmed = (rawVal ?? "").trim();
    if (!trimmed) {
      emptySafeContentKeys.push(key);
      continue;
    }
    if (
      (rawVal !== undefined && rawVal !== trimmed && rawVal.endsWith(" ")) ||
      TRUNCATED_OR_SUSPICIOUS_COPY_RE.test(trimmed)
    ) {
      suspiciousContentKeys.push(key);
    }
  }

  const categoriesMissingImage = activeCategories.filter((c) => !(c.image_url ?? "").trim()).length;
  const legacyBrands = legacyHost
    ? activeBrands.filter((b) => (b.logo_url ?? "").toLowerCase().includes(legacyHost)).length
    : 0;
  const servicesMissingLead = activeServices.filter((s) => !(s.lead ?? "").trim()).length;
  const homeOrder = parseHomeOrder(contentMap.get("home_sections_order"));

  // Issue lists
  const editableIssues: StoreDiagnosisIssue[] = [];
  if (missingShort.length || missingDescription.length || shortDescription.length) {
    editableIssues.push({
      id: "prod-copy",
      area: "products",
      severity: "alta",
      title: "Productos sin resumen o descripción completa",
      detail: `${missingShort.length} sin short, ${missingDescription.length} sin descripción y ${shortDescription.length} con descripción muy corta (<80 chars).`,
      count: new Set([...missingShort, ...missingDescription, ...shortDescription].map((p) => p.id)).size,
      editableByAgent: true,
      suggestedAction: "products_batch",
      suggestedPrompt: "Completa resumen corto (short) y mejora la descripción sin inventar datos ni precios.",
      targetIds: productIdsNeedingText.slice(0, AGENT_PRODUCT_BATCH_SIZE),
    });
  }
  if (missingKiaraTip.length || missingSpecs.length) {
    editableIssues.push({
      id: "prod-specs-tip",
      area: "products",
      severity: "media",
      title: "Productos sin specs o consejo de Kiara",
      detail: `${missingSpecs.length} sin ficha técnica estructurada y ${missingKiaraTip.length} sin kiara_tip.`,
      count: new Set([...missingKiaraTip, ...missingSpecs].map((p) => p.id)).size,
      editableByAgent: true,
      suggestedAction: "products_batch",
      suggestedPrompt: "Redacta un kiara_tip práctico y extrae specs verificables desde la información real del producto.",
      targetIds: productIdsNeedingText.slice(0, AGENT_PRODUCT_BATCH_SIZE),
    });
  }
  if (missingCategory.length || missingBrand.length) {
    editableIssues.push({
      id: "prod-taxonomy",
      area: "products",
      severity: "media",
      title: "Productos sin categoría o marca asignada",
      detail: `${missingCategory.length} sin categoría y ${missingBrand.length} sin marca (solo se asignan si coinciden con tu taxonomía activa).`,
      count: new Set([...missingCategory, ...missingBrand].map((p) => p.id)).size,
      editableByAgent: true,
      suggestedAction: "products_batch",
      suggestedPrompt: "Sugiere categoría y marca reales (solo existentes en el panel) para los productos que no las tienen.",
      targetIds: Array.from(new Set([...missingCategory, ...missingBrand].map((p) => p.id))).slice(
        0,
        AGENT_PRODUCT_BATCH_SIZE,
      ),
    });
  }
  if (emptySafeContentKeys.length || suspiciousContentKeys.length) {
    editableIssues.push({
      id: "site-copy-seo",
      area: "site_content",
      severity: suspiciousContentKeys.length ? "alta" : "media",
      title: "Textos de página / SEO vacíos o incompletos",
      detail: `${emptySafeContentKeys.length} clave(s) segura(s) vacías y ${suspiciousContentKeys.length} con texto cortado o con ortografía por revisar (${[...suspiciousContentKeys, ...emptySafeContentKeys.slice(0, 4)].join(", ")}).`,
      count: emptySafeContentKeys.length + suspiciousContentKeys.length,
      editableByAgent: true,
      suggestedAction: "site_and_menu",
      suggestedPrompt:
        "Corrige los textos incompletos o con errores de ortografía en Nosotros, Portafolio y SEO, y redacta propuestas limpias para los subtítulos/títulos vacíos seguros de la tienda y cotizador.",
    });
  }
  if (brokenMenuItems || menuItemsToEmptyCategory || legacyMenuItems) {
    editableIssues.push({
      id: "menu-health",
      area: "menu",
      severity: brokenMenuItems ? "alta" : "media",
      title: "Ajustes recomendados en menús",
      detail: `${brokenMenuItems} enlace(s) roto(s), ${menuItemsToEmptyCategory} apuntando a categorías vacías y ${legacyMenuItems} en formato antiguo.`,
      count: brokenMenuItems + menuItemsToEmptyCategory + legacyMenuItems,
      editableByAgent: true,
      suggestedAction: "site_and_menu",
      suggestedPrompt:
        "Revisa el menú actual: propón ocultar temporalmente ítems que apuntan a categorías vacías o mejorar sus etiquetas sin borrar nada.",
      targetIds: [...brokenMenuIds, ...emptyCatMenuIds],
    });
  }

  // Solo alertas (blindadas: el agente NO las modifica)
  const readOnlyAlerts: StoreDiagnosisIssue[] = [];
  if (priceZeroNotQuoteOnly.length) {
    readOnlyAlerts.push({
      id: "alert-price-zero",
      area: "alerts",
      severity: "alta",
      title: "Productos con precio $0 sin 'Solo cotización'",
      detail: `${priceZeroNotQuoteOnly.length} producto(s): ${priceZeroNotQuoteOnly.slice(0, 4).map((p) => p.name).join(", ")}. Bloqueado para IA: ajústalo en /panel/productos.`,
      count: priceZeroNotQuoteOnly.length,
      editableByAgent: false,
    });
  }
  if (stockZeroNotQuoteOnly.length) {
    readOnlyAlerts.push({
      id: "alert-stock-zero",
      area: "alerts",
      severity: "info",
      title: "Productos activos con stock 0 (no cotización)",
      detail: `${stockZeroNotQuoteOnly.length} producto(s) figuran sin inventario. Bloqueado para IA: revísalo en /panel/productos.`,
      count: stockZeroNotQuoteOnly.length,
      editableByAgent: false,
    });
  }
  if (legacyImageProducts.length || legacyBrands) {
    readOnlyAlerts.push({
      id: "alert-legacy-storage",
      area: "alerts",
      severity: "alta",
      title: "Imágenes todavía en Storage antiguo de Lovable",
      detail: `${legacyImageProducts.length} producto(s) y ${legacyBrands} marca(s) dependen de ${legacyHost}. Usa la pestaña de limpieza para ver el detalle.`,
      count: legacyImageProducts.length + legacyBrands,
      editableByAgent: false,
    });
  }
  if (categoriesMissingImage) {
    readOnlyAlerts.push({
      id: "alert-cat-images",
      area: "taxonomy",
      severity: "info",
      title: "Categorías activas sin imagen",
      detail: `${categoriesMissingImage} de ${activeCategories.length} categorías no tienen imagen configurada en /panel/taxonomia.`,
      count: categoriesMissingImage,
      editableByAgent: false,
    });
  }
  if (emptyLeafCategories.length) {
    readOnlyAlerts.push({
      id: "alert-empty-cats",
      area: "taxonomy",
      severity: "media",
      title: "Categorías hoja activas sin productos",
      detail: `${emptyLeafCategories.join(", ")}. Conviene asignarles productos u ocultarlas en el menú hasta llenarlas.`,
      count: emptyLeafCategories.length,
      editableByAgent: false,
    });
  }

  // Score heurístico (0..100) solo orientativo
  const penalty =
    (priceZeroNotQuoteOnly.length ? 10 : 0) +
    (brokenMenuItems ? 15 : 0) +
    (missingShort.length ? 10 : 0) +
    (missingDescription.length ? 12 : 0) +
    (missingSpecs.length ? 10 : 0) +
    (missingKiaraTip.length ? 6 : 0) +
    (suspiciousContentKeys.length ? 8 : 0) +
    (emptySafeContentKeys.length ? 6 : 0) +
    (menuItemsToEmptyCategory ? 5 : 0) +
    (legacyImageProducts.length ? 10 : 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));

  return {
    scannedAt: new Date().toISOString(),
    score,
    totals: {
      activeProducts: activeProducts.length,
      missingShort: missingShort.length,
      missingDescription: missingDescription.length,
      shortDescription: shortDescription.length,
      missingKiaraTip: missingKiaraTip.length,
      missingSpecs: missingSpecs.length,
      missingCategory: missingCategory.length,
      missingBrand: missingBrand.length,
      missingImage: missingImage.length,
      legacyImageProducts: legacyImageProducts.length,
      priceZeroNotQuoteOnly: priceZeroNotQuoteOnly.length,
      stockZeroNotQuoteOnly: stockZeroNotQuoteOnly.length,
      activeCategories: activeCategories.length,
      emptyLeafCategories,
      categoriesMissingImage,
      activeBrands: activeBrands.length,
      legacyBrands,
      menuItems: input.menuItems.filter((m) => m.is_active).length,
      brokenMenuItems,
      menuItemsToEmptyCategory,
      legacyMenuItems,
      activeServices: activeServices.length,
      servicesMissingLead,
      emptySafeContentKeys,
      suspiciousContentKeys,
    },
    productIdsNeedingText,
    editableIssues,
    readOnlyAlerts,
    homeOrder,
  };
}

// ---------------------------------------------------------------------------
// Propuestas estructuradas + validación estricta post-IA
// ---------------------------------------------------------------------------

export type ProposalConfidence = "alta" | "media" | "revisar";

export type ProductUpdateProposal = {
  id: string;
  kind: "product_update";
  productId: string;
  slug: string;
  name: string;
  field: AllowedProductField;
  before: string;
  after: string;
  reason: string;
  confidence: ProposalConfidence;
  needsReview: boolean;
  warning?: string;
};

export type SiteContentProposal = {
  id: string;
  kind: "site_content_update";
  key: AllowedSiteContentKey;
  section: string;
  before: string;
  after: string;
  reason: string;
  confidence: ProposalConfidence;
  needsReview: boolean;
  warning?: string;
};

export type MenuUpdateProposal = {
  id: string;
  kind: "menu_update";
  menuItemId: string;
  label: string;
  field: AllowedMenuUpdateField;
  before: string;
  after: string;
  reason: string;
  confidence: ProposalConfidence;
  needsReview: boolean;
  warning?: string;
};

export type MenuCreateProposal = {
  id: string;
  kind: "menu_create";
  label: string;
  slug: string;
  target_kind: "category" | "page" | "service";
  category_id: string | null;
  service_anchor: string | null;
  site_page: string | null;
  parent_id: string | null;
  display_order: number;
  reason: string;
  confidence: ProposalConfidence;
  needsReview: boolean;
  warning?: string;
};

export type StoreAgentProposal =
  | ProductUpdateProposal
  | SiteContentProposal
  | MenuUpdateProposal
  | MenuCreateProposal;

const rawSpecSchema = z.object({
  label: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(400),
});

const rawProposalSchema = z.object({
  kind: z.enum(["product_update", "site_content_update", "menu_update", "menu_create"]),
  product_id: z.string().optional(),
  field: z.string().optional(),
  key: z.string().optional(),
  menu_item_id: z.string().optional(),
  value: z.unknown().optional(),
  label: z.string().optional(),
  target_kind: z.enum(["category", "page", "service"]).optional(),
  category_id: z.string().nullable().optional(),
  service_anchor: z.string().nullable().optional(),
  site_page: z.string().nullable().optional(),
  parent_id: z.string().nullable().optional(),
  display_order: z.number().int().min(0).max(999).optional(),
  reason: z.string().trim().min(1).max(400).optional(),
  confidence: z.enum(["alta", "media", "revisar"]).optional(),
  needs_review: z.boolean().optional(),
});

export type ValidationContext = {
  products: ExistingCatalogProduct[];
  categories: AgentCategoryRef[];
  brands: AgentBrandRef[];
  menuItems: AgentMenuItemRef[];
  services: AgentServiceRef[];
  siteContent: AgentSiteContentRow[];
};

function makeProposalId(prefix: string): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `${prefix}-${crypto.randomUUID().slice(0, 8)}`
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Valida y sanea de forma determinística cualquier propuesta devuelta por un LLM.
 * Descarta silenciosamente campos blindados, claves no permitidas, IDs inexistentes
 * y enlaces a categorías vacías o inactivas.
 */
export function validateAndSanitizeProposals(
  rawList: unknown[],
  ctx: ValidationContext,
): { proposals: StoreAgentProposal[]; rejectedCount: number; rejectedReasons: string[] } {
  const prodById = new Map(ctx.products.map((p) => [p.id, p]));
  const catById = new Map(ctx.categories.filter((c) => c.is_active).map((c) => [c.id, c]));
  const brandById = new Map(ctx.brands.filter((b) => b.is_active).map((b) => [b.id, b]));
  const menuById = new Map(ctx.menuItems.map((m) => [m.id, m]));
  const contentByKey = new Map(ctx.siteContent.map((r) => [r.key, r]));
  const activeServiceSlugs = new Set([
    ...ctx.services.filter((s) => s.is_active).map((s) => s.slug),
    ...SERVICE_ANCHORS.map((a) => a.value),
  ]);
  const validPages = new Set(SITE_PAGES.map((p) => p.value));

  const usedCatIds = new Set(
    ctx.products.filter((p) => p.active && !p.absorbed_by && p.category_id).map((p) => p.category_id!),
  );
  const parentCatIds = new Set(
    ctx.categories.filter((c) => c.is_active && c.parent_id).map((c) => c.parent_id!),
  );

  const proposals: StoreAgentProposal[] = [];
  const rejectedReasons: string[] = [];
  let rejectedCount = 0;

  const reject = (why: string) => {
    rejectedCount++;
    if (rejectedReasons.length < 10) rejectedReasons.push(why);
  };

  for (const rawItem of rawList.slice(0, 40)) {
    const parsed = rawProposalSchema.safeParse(rawItem);
    if (!parsed.success) {
      reject("Propuesta con formato inválido");
      continue;
    }
    const item = parsed.data;
    const confidence: ProposalConfidence = item.confidence ?? "media";
    const reason = item.reason ?? "Mejora sugerida por análisis de la tienda.";

    if (item.kind === "product_update") {
      const product = item.product_id ? prodById.get(item.product_id) : null;
      if (!product) {
        reject("Producto inexistente");
        continue;
      }
      const field = item.field as AllowedProductField;
      if (!ALLOWED_PRODUCT_FIELDS.includes(field)) {
        reject(`Campo blindado bloqueado: ${item.field ?? "desconocido"}`);
        continue;
      }

      if (field === "specs") {
        const specsArr = z.array(rawSpecSchema).max(30).safeParse(item.value);
        if (!specsArr.success || specsArr.data.length === 0) {
          reject(`Specs inválidas en ${product.slug}`);
          continue;
        }
        const cleanRes = cleanSupplierSpecs(specsArr.data);
        if (!cleanRes.specs.length) {
          reject(`Specs vacías tras limpieza en ${product.slug}`);
          continue;
        }
        const beforeStr = JSON.stringify(product.specs ?? [], null, 2);
        const afterStr = JSON.stringify(cleanRes.specs, null, 2);
        if (beforeStr === afterStr) continue;
        proposals.push({
          id: makeProposalId("prod"),
          kind: "product_update",
          productId: product.id,
          slug: product.slug,
          name: product.name,
          field,
          before: beforeStr,
          after: afterStr,
          reason,
          confidence: cleanRes.remainingBrandMentions.length ? "revisar" : confidence,
          needsReview: Boolean(item.needs_review) || cleanRes.remainingBrandMentions.length > 0 || confidence !== "alta",
          warning: cleanRes.remainingBrandMentions.length
            ? `Revisar posible mención a proveedor: ${cleanRes.remainingBrandMentions.join(", ")}`
            : undefined,
        });
        continue;
      }

      if (field === "category_id") {
        const catId = typeof item.value === "string" ? item.value.trim() : "";
        if (!catById.has(catId)) {
          reject(`Categoría inválida o inactiva para ${product.slug}`);
          continue;
        }
        if (product.category_id === catId) continue;
        proposals.push({
          id: makeProposalId("prod"),
          kind: "product_update",
          productId: product.id,
          slug: product.slug,
          name: product.name,
          field,
          before: product.category_id ?? "",
          after: catId,
          reason: `${reason} (→ ${catById.get(catId)!.name})`,
          confidence,
          needsReview: Boolean(item.needs_review) || Boolean(product.category_id),
          warning: product.category_id ? "El producto ya tenía categoría asignada." : undefined,
        });
        continue;
      }

      if (field === "brand_id") {
        const brId = typeof item.value === "string" ? item.value.trim() : "";
        if (!brandById.has(brId)) {
          reject(`Marca inválida o inactiva para ${product.slug}`);
          continue;
        }
        if (product.brand_id === brId) continue;
        proposals.push({
          id: makeProposalId("prod"),
          kind: "product_update",
          productId: product.id,
          slug: product.slug,
          name: product.name,
          field,
          before: product.brand_id ?? "",
          after: brId,
          reason: `${reason} (→ ${brandById.get(brId)!.name})`,
          confidence,
          needsReview: Boolean(item.needs_review) || Boolean(product.brand_id),
          warning: product.brand_id ? "El producto ya tenía marca asignada." : undefined,
        });
        continue;
      }

      const rawText = typeof item.value === "string" ? item.value : "";
      const sanitized = field === "description" ? sanitizeProductHtml(rawText) : rawText.trim();
      const hygiene = cleanSupplierTextAndUrls(sanitized, { stripAllPlainUrls: false });
      if (!hygiene.cleaned) {
        reject(`Texto vacío en ${product.slug}.${field}`);
        continue;
      }
      const before = product[field] ?? "";
      if (before.trim() === hygiene.cleaned.trim()) continue;
      proposals.push({
        id: makeProposalId("prod"),
        kind: "product_update",
        productId: product.id,
        slug: product.slug,
        name: product.name,
        field,
        before,
        after: hygiene.cleaned,
        reason,
        confidence: hygiene.remainingBrandMentions.length ? "revisar" : confidence,
        needsReview:
          Boolean(item.needs_review) ||
          hygiene.remainingBrandMentions.length > 0 ||
          confidence === "revisar",
        warning: hygiene.remainingBrandMentions.length
          ? `Revisar mención a proveedor: ${hygiene.remainingBrandMentions.join(", ")}`
          : hygiene.removedUrls.length
            ? `Se limpiaron ${hygiene.removedUrls.length} URL(s) externa(s) automáticamente.`
            : undefined,
      });
      continue;
    }

    if (item.kind === "site_content_update") {
      const key = (item.key ?? "").trim();
      if (!isAllowedSiteContentKey(key)) {
        reject(`Clave site_content protegida: ${key || "vacía"}`);
        continue;
      }
      const existing = contentByKey.get(key);
      const before = existing?.value ?? "";
      const section = existing?.section ?? "general";

      if (key === "home_sections_order") {
        let candidateRaw = "";
        if (Array.isArray(item.value)) {
          candidateRaw = JSON.stringify(item.value);
        } else if (typeof item.value === "string") {
          candidateRaw = item.value;
        }
        const normalized = parseHomeOrder(candidateRaw);
        if (normalized.length !== HOME_SECTIONS.length) {
          reject("Orden de inicio incompleto");
          continue;
        }
        const after = JSON.stringify(normalized);
        if (before.trim() === after) continue;
        proposals.push({
          id: makeProposalId("sc"),
          kind: "site_content_update",
          key,
          section,
          before,
          after,
          reason,
          confidence,
          needsReview: Boolean(item.needs_review) || true,
          warning: "Cambiar el orden reubica secciones del inicio inmediatamente.",
        });
        continue;
      }

      const rawVal = typeof item.value === "string" ? item.value.trim() : "";
      const hygiene = cleanSupplierTextAndUrls(rawVal, { stripAllPlainUrls: false });
      if (!hygiene.cleaned) {
        reject(`Valor vacío para site_content.${key}`);
        continue;
      }
      if (before.trim() === hygiene.cleaned.trim()) continue;
      proposals.push({
        id: makeProposalId("sc"),
        kind: "site_content_update",
        key,
        section,
        before,
        after: hygiene.cleaned,
        reason,
        confidence: hygiene.remainingBrandMentions.length ? "revisar" : confidence,
        needsReview: Boolean(item.needs_review) || hygiene.remainingBrandMentions.length > 0,
        warning: hygiene.remainingBrandMentions.length
          ? `Revisar mención a proveedor: ${hygiene.remainingBrandMentions.join(", ")}`
          : undefined,
      });
      continue;
    }

    if (item.kind === "menu_update") {
      const m = item.menu_item_id ? menuById.get(item.menu_item_id) : null;
      if (!m) {
        reject("Ítem de menú inexistente");
        continue;
      }
      const field = item.field as AllowedMenuUpdateField;
      if (!ALLOWED_MENU_UPDATE_FIELDS.includes(field)) {
        reject(`Campo de menú no permitido: ${item.field ?? "desconocido"}`);
        continue;
      }
      let before = "";
      let after = "";
      if (field === "label") {
        const cleanLabel = typeof item.value === "string" ? item.value.trim().slice(0, 60) : "";
        if (!cleanLabel) {
          reject("Etiqueta de menú vacía");
          continue;
        }
        before = m.label;
        after = cleanLabel;
      } else if (field === "display_order") {
        const n = Number(item.value);
        if (!Number.isFinite(n) || n < 0 || n > 999) {
          reject("display_order inválido");
          continue;
        }
        before = String(m.display_order);
        after = String(Math.round(n));
      } else {
        if (typeof item.value !== "boolean") {
          reject("is_active debe ser boolean");
          continue;
        }
        before = String(m.is_active);
        after = String(item.value);
      }
      if (before === after) continue;
      proposals.push({
        id: makeProposalId("menu"),
        kind: "menu_update",
        menuItemId: m.id,
        label: m.label,
        field,
        before,
        after,
        reason,
        confidence,
        needsReview: Boolean(item.needs_review) || field === "is_active",
      });
      continue;
    }

    if (item.kind === "menu_create") {
      const label = (item.label ?? "").trim().slice(0, 60);
      const kind = item.target_kind;
      if (!label || !kind) {
        reject("menu_create sin etiqueta o tipo de destino");
        continue;
      }
      if (item.parent_id && !menuById.has(item.parent_id)) {
        reject("parent_id de menú inexistente");
        continue;
      }
      if (kind === "category") {
        const cat = item.category_id ? catById.get(item.category_id) : null;
        if (!cat) {
          reject(`Categoría inválida en menu_create: ${label}`);
          continue;
        }
        const isEmptyLeaf = !usedCatIds.has(cat.id) && !parentCatIds.has(cat.id);
        if (isEmptyLeaf) {
          reject(`No se permite enlazar categoría vacía en menú: ${cat.name}`);
          continue;
        }
        proposals.push({
          id: makeProposalId("menuc"),
          kind: "menu_create",
          label,
          slug: slugify(label) || cat.slug,
          target_kind: "category",
          category_id: cat.id,
          service_anchor: null,
          site_page: null,
          parent_id: item.parent_id ?? null,
          display_order: item.display_order ?? ctx.menuItems.length + 1,
          reason,
          confidence,
          needsReview: true,
        });
      } else if (kind === "service") {
        if (!item.service_anchor || !activeServiceSlugs.has(item.service_anchor)) {
          reject(`Servicio inexistente en menu_create: ${label}`);
          continue;
        }
        proposals.push({
          id: makeProposalId("menuc"),
          kind: "menu_create",
          label,
          slug: slugify(label) || item.service_anchor,
          target_kind: "service",
          category_id: null,
          service_anchor: item.service_anchor,
          site_page: null,
          parent_id: item.parent_id ?? null,
          display_order: item.display_order ?? ctx.menuItems.length + 1,
          reason,
          confidence,
          needsReview: true,
        });
      } else {
        if (!item.site_page || !validPages.has(item.site_page)) {
          reject(`Página inválida en menu_create: ${label}`);
          continue;
        }
        proposals.push({
          id: makeProposalId("menuc"),
          kind: "menu_create",
          label,
          slug: slugify(label) || "pagina",
          target_kind: "page",
          category_id: null,
          service_anchor: null,
          site_page: item.site_page,
          parent_id: item.parent_id ?? null,
          display_order: item.display_order ?? ctx.menuItems.length + 1,
          reason,
          confidence,
          needsReview: true,
        });
      }
    }
  }

  return { proposals, rejectedCount, rejectedReasons };
}

// ---------------------------------------------------------------------------
// Snapshot local para botón "Deshacer último lote" (sin migración SQL)
// ---------------------------------------------------------------------------

export type UndoSnapshotEntry =
  | {
      table: "products";
      action: "update";
      id: string;
      label: string;
      before: Partial<Record<AllowedProductField, unknown>>;
    }
  | {
      table: "site_content";
      action: "upsert";
      key: string;
      section: string;
      existed: boolean;
      beforeValue: string;
      label: string;
    }
  | {
      table: "menu_items";
      action: "update";
      id: string;
      label: string;
      before: Partial<Record<AllowedMenuUpdateField, unknown>>;
    }
  | {
      table: "menu_items";
      action: "insert";
      id: string;
      label: string;
    };

export type UndoSnapshot = {
  createdAt: string;
  entries: UndoSnapshotEntry[];
};

export function saveUndoSnapshot(snapshot: UndoSnapshot): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(UNDO_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Silencioso en navegación privada o sin cuota.
  }
}

export function loadUndoSnapshot(): UndoSnapshot | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(UNDO_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UndoSnapshot;
    if (!parsed || !Array.isArray(parsed.entries) || !parsed.entries.length) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearUndoSnapshot(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(UNDO_SNAPSHOT_STORAGE_KEY);
  } catch {
    // No-op.
  }
}

export function parseAgentJsonPayload(rawText: string): { items: unknown[]; error: string | null } {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  const jsonText =
    firstBrace >= 0 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;

  try {
    const parsed = JSON.parse(jsonText);
    if (Array.isArray(parsed)) return { items: parsed, error: null };
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { proposals?: unknown }).proposals)) {
      return { items: (parsed as { proposals: unknown[] }).proposals, error: null };
    }
    return { items: [], error: 'La IA no devolvió el objeto esperado `{ "proposals": [...] }`.' };
  } catch {
    return { items: [], error: "La respuesta del modelo no contiene JSON válido." };
  }
}
