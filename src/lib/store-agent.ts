import { z } from "zod";
import {
  cleanSupplierSpecs,
  cleanSupplierTextAndUrls,
  DEFAULT_LEGACY_STORAGE_HOST,
  DEFAULT_SUPPLIER_BLOCKLIST,
} from "@/lib/catalog-audit";
import { sanitizeProductHtml, type ExistingCatalogProduct, type ImportedSpec } from "@/lib/catalog-importer";
import { HOME_SECTIONS, parseHomeOrder, type HomeSectionKey } from "@/lib/home-sections";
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
  "about_short",
  "about_long",
  "about_mission_text",
  "about_vision_text",
  "home_sections_order",
] as const;

export type AllowedSiteContentKey = (typeof ALLOWED_SITE_CONTENT_KEYS)[number];

/** Sección real usada por cada editor de `/panel` al hacer upsert en `site_content`. */
export const SITE_CONTENT_DEFAULT_SECTION: Record<AllowedSiteContentKey, string> = {
  site_title: "Marca y SEO",
  site_subtitle: "Marca y SEO",
  site_description: "Marca y SEO",
  seo_servicios_title: "Marca y SEO",
  seo_home_description: "Marca y SEO",
  seo_servicios_description: "Marca y SEO",
  hero_title: "Inicio",
  hero_subtitle: "Inicio",
  hero_badge_title: "Inicio",
  services_section_title: "Servicios",
  services_section_subtitle: "Servicios",
  featured_products_title: "Inicio",
  featured_products_subtitle: "Inicio",
  portfolio_live_title: "Inicio",
  portfolio_live_subtitle: "Inicio",
  store_chip: "Tienda",
  store_subtitle: "Tienda",
  quoter_badge: "Cotizadores",
  quoter_title: "Cotizadores",
  quoter_subtitle: "Cotizadores",
  quoter_service_label: "Cotizadores",
  quoter_disclaimer: "Cotizadores",
  about_title: "Inicio",
  about_subtitle: "Inicio",
  about_short: "Inicio",
  about_long: "Inicio",
  about_mission_text: "Inicio",
  about_vision_text: "Inicio",
  home_sections_order: "Inicio",
};

export function getDefaultSiteContentSection(key: AllowedSiteContentKey): string {
  return SITE_CONTENT_DEFAULT_SECTION[key] ?? "Inicio";
}

const ALLOWED_SITE_CONTENT_SET = new Set<string>(ALLOWED_SITE_CONTENT_KEYS);

const VALID_HOME_SECTION_SET = new Set<string>(HOME_SECTIONS.map((s) => s.key));

/**
 * Valida estrictamente un JSON de `home_sections_order` antes de normalizarlo.
 * Rechaza JSON inválido, no-arrays, arrays vacíos o claves desconocidas para
 * evitar sobrescribir el orden real con el orden por defecto.
 */
export function parseStrictHomeOrder(
  raw: unknown,
): { order: HomeSectionKey[] | null; error: string | null } {
  let list: unknown;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { order: null, error: "El orden de secciones del inicio está vacío." };
    }
    try {
      list = JSON.parse(trimmed);
    } catch {
      return { order: null, error: "JSON inválido en home_sections_order." };
    }
  } else {
    return { order: null, error: "Formato inválido en home_sections_order." };
  }

  if (!Array.isArray(list) || list.length === 0) {
    return { order: null, error: "home_sections_order debe ser un arreglo JSON no vacío." };
  }
  const invalid = list.filter((k) => typeof k !== "string" || !VALID_HOME_SECTION_SET.has(k));
  if (invalid.length > 0) {
    return {
      order: null,
      error: `Sección(es) desconocida(s) en home_sections_order: ${invalid.map(String).join(", ")}.`,
    };
  }
  return { order: parseHomeOrder(JSON.stringify(list)), error: null };
}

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
  /(\biniciamos en\s*$|^\s*bienvenidos\s*$|\bsiguenos\b|\bcolombia\s+es\s+el\s+m[aá]s\s*$)/i;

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
    if (TRUNCATED_OR_SUSPICIOUS_COPY_RE.test(trimmed)) {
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
  blockedTerms?: readonly string[];
};

const MAX_RAW_PROPOSALS = 40;

function mergeBlockedTerms(custom?: readonly string[]): string[] {
  const merged = new Set<string>(DEFAULT_SUPPLIER_BLOCKLIST);
  if (custom) {
    for (const raw of custom) {
      const norm = raw.trim().toLowerCase();
      if (norm.length >= 3) merged.add(norm);
    }
  }
  return Array.from(merged);
}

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

  const blockedTerms = mergeBlockedTerms(ctx.blockedTerms);
  const cleanOpts = { blockedTerms, stripAllPlainUrls: false } as const;

  const existingMenuSlugs = new Set(ctx.menuItems.map((m) => m.slug.trim().toLowerCase()));
  const existingMenuTargets = new Set(
    ctx.menuItems.map((m) => {
      if (m.target_kind === "category" && m.category_id) return `category:${m.category_id}`;
      if (m.target_kind === "service" && m.service_anchor) return `service:${m.service_anchor}`;
      if (m.target_kind === "page" && m.site_page) {
        const normalizedPage = m.site_page === "/contacto#cotizador" ? "/cotizador" : m.site_page;
        return `page:${normalizedPage}`;
      }
      return "";
    }).filter(Boolean),
  );
  let nextMenuDisplayOrder =
    ctx.menuItems.reduce((max, m) => Math.max(max, Number(m.display_order) || 0), 0) + 1;

  const proposals: StoreAgentProposal[] = [];
  const rejectedReasons: string[] = [];
  let rejectedCount = 0;

  const reject = (why: string) => {
    rejectedCount++;
    if (rejectedReasons.length < 10) rejectedReasons.push(why);
  };

  if (rawList.length > MAX_RAW_PROPOSALS) {
    const excess = rawList.length - MAX_RAW_PROPOSALS;
    rejectedCount += excess;
    rejectedReasons.push(`Se descartaron ${excess} propuesta(s) por exceder el máximo de ${MAX_RAW_PROPOSALS}.`);
  }

  for (const rawItem of rawList.slice(0, MAX_RAW_PROPOSALS)) {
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
      if (!product.active || product.absorbed_by) {
        reject(`Producto inactivo o absorbido bloqueado: ${product.slug}`);
        continue;
      }
      const field = item.field as AllowedProductField;
      if (!ALLOWED_PRODUCT_FIELDS.includes(field)) {
        reject(`Campo blindado bloqueado: ${item.field ?? "desconocido"}`);
        continue;
      }
      const hasVariants = Array.isArray(product.variants) && product.variants.length > 0;
      const variantWarning = hasVariants
        ? `Este producto tiene ${product.variants.length} variante(s); el cambio aplica al producto padre y a las variantes sin herencia congelada.`
        : undefined;

      if (field === "specs") {
        const specsArr = z.array(rawSpecSchema).max(30).safeParse(item.value);
        if (!specsArr.success || specsArr.data.length === 0) {
          reject(`Specs inválidas en ${product.slug}`);
          continue;
        }
        const cleanRes = cleanSupplierSpecs(specsArr.data, cleanOpts);
        if (!cleanRes.specs.length) {
          reject(`Specs vacías tras limpieza en ${product.slug}`);
          continue;
        }
        const beforeStr = JSON.stringify(product.specs ?? [], null, 2);
        const afterStr = JSON.stringify(cleanRes.specs, null, 2);
        if (beforeStr === afterStr) continue;
        const warnings: string[] = [];
        if (cleanRes.remainingBrandMentions.length) {
          warnings.push(`Revisar posible mención a proveedor: ${cleanRes.remainingBrandMentions.join(", ")}`);
        }
        if (variantWarning) warnings.push(variantWarning);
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
          warning: warnings.length ? warnings.join(" ") : undefined,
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
        const catWarnings: string[] = [];
        if (product.category_id) catWarnings.push("El producto ya tenía categoría asignada.");
        if (variantWarning) catWarnings.push(variantWarning);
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
          needsReview: Boolean(item.needs_review) || Boolean(product.category_id) || hasVariants,
          warning: catWarnings.length ? catWarnings.join(" ") : undefined,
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
        const brWarnings: string[] = [];
        if (product.brand_id) brWarnings.push("El producto ya tenía marca asignada.");
        if (variantWarning) brWarnings.push(variantWarning);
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
          needsReview: Boolean(item.needs_review) || Boolean(product.brand_id) || hasVariants,
          warning: brWarnings.length ? brWarnings.join(" ") : undefined,
        });
        continue;
      }

      const rawText = typeof item.value === "string" ? item.value : "";
      const sanitized = field === "description" ? sanitizeProductHtml(rawText) : rawText.trim();
      const hygiene = cleanSupplierTextAndUrls(sanitized, cleanOpts);
      if (!hygiene.cleaned) {
        reject(`Texto vacío en ${product.slug}.${field}`);
        continue;
      }
      const before = product[field] ?? "";
      if (before.trim() === hygiene.cleaned.trim()) continue;
      const textWarnings: string[] = [];
      if (hygiene.remainingBrandMentions.length) {
        textWarnings.push(`Revisar mención a proveedor: ${hygiene.remainingBrandMentions.join(", ")}`);
      } else if (hygiene.removedUrls.length) {
        textWarnings.push(`Se limpiaron ${hygiene.removedUrls.length} URL(s) externa(s) automáticamente.`);
      }
      if (variantWarning) textWarnings.push(variantWarning);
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
        warning: textWarnings.length ? textWarnings.join(" ") : undefined,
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
      const section = existing?.section ?? getDefaultSiteContentSection(key);

      if (key === "home_sections_order") {
        const strictOrder = parseStrictHomeOrder(item.value);
        if (!strictOrder.order || strictOrder.order.length !== HOME_SECTIONS.length) {
          reject(strictOrder.error ?? "Orden de inicio incompleto");
          continue;
        }
        const after = JSON.stringify(strictOrder.order);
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
          needsReview: true,
          warning: "Cambiar el orden reubica secciones del inicio inmediatamente.",
        });
        continue;
      }

      const rawVal = typeof item.value === "string" ? item.value.trim() : "";
      const hygiene = cleanSupplierTextAndUrls(rawVal, cleanOpts);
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
        const cleanLabel =
          typeof item.value === "string"
            ? cleanSupplierTextAndUrls(item.value, cleanOpts).cleaned.slice(0, 60)
            : "";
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
      const label = cleanSupplierTextAndUrls(item.label ?? "", cleanOpts).cleaned.slice(0, 60);
      const kind = item.target_kind;
      if (!label || !kind) {
        reject("menu_create sin etiqueta o tipo de destino");
        continue;
      }
      if (item.parent_id) {
        const parentItem = menuById.get(item.parent_id);
        if (!parentItem || !parentItem.is_active) {
          reject("parent_id de menú inexistente o inactivo");
          continue;
        }
      }
      const orderVal = Math.min(999, Math.max(0, item.display_order ?? nextMenuDisplayOrder));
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
        const slug = slugify(label) || cat.slug;
        const targetKey = `category:${cat.id}`;
        if (existingMenuTargets.has(targetKey) || existingMenuSlugs.has(slug.toLowerCase())) {
          reject(`Ítem de menú duplicado para categoría: ${cat.name}`);
          continue;
        }
        existingMenuTargets.add(targetKey);
        existingMenuSlugs.add(slug.toLowerCase());
        nextMenuDisplayOrder = Math.min(999, Math.max(nextMenuDisplayOrder, orderVal + 1));
        proposals.push({
          id: makeProposalId("menuc"),
          kind: "menu_create",
          label,
          slug,
          target_kind: "category",
          category_id: cat.id,
          service_anchor: null,
          site_page: null,
          parent_id: item.parent_id ?? null,
          display_order: orderVal,
          reason,
          confidence,
          needsReview: true,
        });
      } else if (kind === "service") {
        if (!item.service_anchor || !activeServiceSlugs.has(item.service_anchor)) {
          reject(`Servicio inexistente en menu_create: ${label}`);
          continue;
        }
        const slug = slugify(label) || item.service_anchor;
        const targetKey = `service:${item.service_anchor}`;
        if (existingMenuTargets.has(targetKey) || existingMenuSlugs.has(slug.toLowerCase())) {
          reject(`Ítem de menú duplicado para servicio: ${item.service_anchor}`);
          continue;
        }
        existingMenuTargets.add(targetKey);
        existingMenuSlugs.add(slug.toLowerCase());
        nextMenuDisplayOrder = Math.min(999, Math.max(nextMenuDisplayOrder, orderVal + 1));
        proposals.push({
          id: makeProposalId("menuc"),
          kind: "menu_create",
          label,
          slug,
          target_kind: "service",
          category_id: null,
          service_anchor: item.service_anchor,
          site_page: null,
          parent_id: item.parent_id ?? null,
          display_order: orderVal,
          reason,
          confidence,
          needsReview: true,
        });
      } else {
        const normalizedPage =
          item.site_page?.trim() === "/contacto#cotizador"
            ? "/cotizador"
            : item.site_page?.trim() ?? "";
        if (!normalizedPage || !validPages.has(normalizedPage)) {
          reject(`Página inválida en menu_create: ${label}`);
          continue;
        }
        const slug = slugify(label) || "pagina";
        const targetKey = `page:${normalizedPage}`;
        if (existingMenuTargets.has(targetKey) || existingMenuSlugs.has(slug.toLowerCase())) {
          reject(`Ítem de menú duplicado para página: ${normalizedPage}`);
          continue;
        }
        existingMenuTargets.add(targetKey);
        existingMenuSlugs.add(slug.toLowerCase());
        nextMenuDisplayOrder = Math.min(999, Math.max(nextMenuDisplayOrder, orderVal + 1));
        proposals.push({
          id: makeProposalId("menuc"),
          kind: "menu_create",
          label,
          slug,
          target_kind: "page",
          category_id: null,
          service_anchor: null,
          site_page: normalizedPage,
          parent_id: item.parent_id ?? null,
          display_order: orderVal,
          reason,
          confidence,
          needsReview: true,
        });
      }
    }
  }

  return { proposals, rejectedCount, rejectedReasons };
}

/**
 * Re-valida y sanea un valor editado manualmente por el admin ("Después")
 * justo antes de escribirlo en Supabase desde el cliente.
 */
export function sanitizeEditedProposalValue(
  prop: StoreAgentProposal,
  rawValue: string,
  ctx: {
    activeCategoryIds: ReadonlySet<string>;
    activeBrandIds: ReadonlySet<string>;
    blockedTerms?: readonly string[];
  },
): { ok: true; value: string | ImportedSpec[] | number | boolean | null } | { ok: false; error: string } {
  const cleanOpts = { blockedTerms: mergeBlockedTerms(ctx.blockedTerms), stripAllPlainUrls: false } as const;

  if (prop.kind === "product_update") {
    if (prop.field === "specs") {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawValue);
      } catch {
        return { ok: false, error: `${prop.slug}: JSON de specs inválido.` };
      }
      const specsArr = z.array(rawSpecSchema).max(30).safeParse(parsedJson);
      if (!specsArr.success || specsArr.data.length === 0) {
        return { ok: false, error: `${prop.slug}: specs debe ser un arreglo de 1 a 30 filas {label, value}.` };
      }
      const cleaned = cleanSupplierSpecs(specsArr.data, cleanOpts);
      if (!cleaned.specs.length) {
        return { ok: false, error: `${prop.slug}: specs quedó vacío tras sanitizar.` };
      }
      return { ok: true, value: cleaned.specs };
    }
    if (prop.field === "category_id") {
      const id = rawValue.trim();
      if (!id) return { ok: true, value: null };
      if (!ctx.activeCategoryIds.has(id)) {
        return { ok: false, error: `${prop.slug}: categoría inválida o inactiva.` };
      }
      return { ok: true, value: id };
    }
    if (prop.field === "brand_id") {
      const id = rawValue.trim();
      if (!id) return { ok: true, value: null };
      if (!ctx.activeBrandIds.has(id)) {
        return { ok: false, error: `${prop.slug}: marca inválida o inactiva.` };
      }
      return { ok: true, value: id };
    }
    const sanitized = prop.field === "description" ? sanitizeProductHtml(rawValue) : rawValue.trim();
    const hygiene = cleanSupplierTextAndUrls(sanitized, cleanOpts);
    if (!hygiene.cleaned) {
      return { ok: false, error: `${prop.slug}: el texto de ${prop.field} no puede quedar vacío.` };
    }
    return { ok: true, value: hygiene.cleaned };
  }

  if (prop.kind === "site_content_update") {
    if (!isAllowedSiteContentKey(prop.key)) {
      return { ok: false, error: `Clave protegida: ${prop.key}.` };
    }
    if (prop.key === "home_sections_order") {
      const strict = parseStrictHomeOrder(rawValue);
      if (!strict.order || strict.order.length !== HOME_SECTIONS.length) {
        return { ok: false, error: strict.error ?? "Orden de inicio incompleto." };
      }
      return { ok: true, value: JSON.stringify(strict.order) };
    }
    const hygiene = cleanSupplierTextAndUrls(rawValue.trim(), cleanOpts);
    if (!hygiene.cleaned) {
      return { ok: false, error: `site_content.${prop.key} no puede quedar vacío.` };
    }
    return { ok: true, value: hygiene.cleaned };
  }

  if (prop.kind === "menu_update") {
    if (prop.field === "label") {
      const cleaned = cleanSupplierTextAndUrls(rawValue, cleanOpts).cleaned.slice(0, 60);
      if (!cleaned) return { ok: false, error: `menu.${prop.label}: etiqueta vacía.` };
      return { ok: true, value: cleaned };
    }
    if (prop.field === "display_order") {
      const n = Number(rawValue);
      if (!Number.isFinite(n) || n < 0 || n > 999) {
        return { ok: false, error: `menu.${prop.label}: display_order debe estar entre 0 y 999.` };
      }
      return { ok: true, value: Math.round(n) };
    }
    const lowered = rawValue.trim().toLowerCase();
    if (lowered !== "true" && lowered !== "false" && lowered !== "1" && lowered !== "0") {
      return { ok: false, error: `menu.${prop.label}: is_active debe ser true o false.` };
    }
    return { ok: true, value: lowered === "true" || lowered === "1" };
  }

  const label = cleanSupplierTextAndUrls(rawValue, cleanOpts).cleaned.slice(0, 60);
  if (!label) return { ok: false, error: `menu_create: etiqueta vacía.` };
  return { ok: true, value: label };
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

export function saveUndoSnapshot(snapshot: UndoSnapshot): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    window.localStorage.setItem(UNDO_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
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
