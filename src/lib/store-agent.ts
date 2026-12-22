import { z } from "zod";
import {
  cleanSupplierSpecs,
  cleanSupplierTextAndUrls,
  DEFAULT_LEGACY_STORAGE_HOST,
  DEFAULT_SUPPLIER_BLOCKLIST,
} from "@/lib/catalog-audit";
import {
  sanitizeProductHtml,
  type ExistingCatalogProduct,
  type ImportedSpec,
} from "@/lib/catalog-importer";
import {
  applyQuickBuyButtons,
  getQuickBuyButtonState,
  isCustomizedQuickBuyButton,
  parseProductButtons,
  type ProductButton,
  type QuickBuySelection,
} from "@/lib/product-buttons";
import type { ProductVariant } from "@/lib/product-variants";

export const AGENT_PRODUCT_BATCH_SIZE = 5;
export const UNDO_SNAPSHOT_STORAGE_KEY = "wd3d_product_bot_undo_v2";
const LEGACY_UNDO_STORAGE_KEY = "wd3d_store_agent_undo_v1";

/** Campos de texto/taxonomía permitidos en enriquecimiento automático de productos. */
export const ENRICH_PRODUCT_FIELDS = [
  "short",
  "description",
  "kiara_tip",
  "specs",
  "category_id",
  "brand_id",
] as const;

export type EnrichProductField = (typeof ENRICH_PRODUCT_FIELDS)[number];

/** Campos comerciales sensibles: solo se permiten desde carpeta subida y siempre desmarcados por defecto. */
export const COMMERCIAL_PRODUCT_FIELDS = [
  "price_cop",
  "stock",
  "quote_only",
] as const;

export type CommercialProductField = (typeof COMMERCIAL_PRODUCT_FIELDS)[number];

/** Todos los campos que una propuesta de producto (padre) puede modificar tras confirmación humana. */
export const ALLOWED_PRODUCT_FIELDS = [
  "short",
  "description",
  "kiara_tip",
  "specs",
  "category_id",
  "brand_id",
  "sku",
  "price_cop",
  "stock",
  "quote_only",
] as const;

export type AllowedProductField = (typeof ALLOWED_PRODUCT_FIELDS)[number];

/** Campos que una propuesta de variante puede modificar (siempre preservando ID, botones y pagos). */
export const ALLOWED_VARIANT_FIELDS = [
  "short",
  "description",
  "kiara_tip",
  "specs",
  "sku",
  "price_cop",
  "stock",
  "quote_only",
] as const;

export type AllowedVariantField = (typeof ALLOWED_VARIANT_FIELDS)[number];

export function isCommercialProductField(field: string): field is CommercialProductField {
  return (COMMERCIAL_PRODUCT_FIELDS as readonly string[]).includes(field);
}

export const FIELD_DISPLAY_LABELS: Record<AllowedProductField, string> = {
  short: "Descripción corta",
  description: "Descripción larga",
  kiara_tip: "Consejo de Kiara",
  specs: "Especificaciones",
  category_id: "Categoría",
  brand_id: "Marca",
  sku: "SKU",
  price_cop: "Precio (COP)",
  stock: "Stock",
  quote_only: "Solo cotización",
};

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

// ---------------------------------------------------------------------------
// Saneamiento de texto plano y HTML
// ---------------------------------------------------------------------------

/** Limpia HTML residual y espacios extra en campos que deben ser texto plano (`short`, `kiara_tip`, `sku`). */
export function sanitizePlainText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/<(script|style|iframe|object|embed|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(script|style|iframe|object|embed|noscript|svg)\b[^>]*>[\s\S]*$/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:p|li|ul|ol|h[1-6]|div|strong|b|em|i|u|s|blockquote|span|a)[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function plainTextLength(html: string | null | undefined): number {
  return sanitizePlainText(html).length;
}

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

function textHasBlockedTerm(value: string, blockedTerms: string[]): string[] {
  if (!value) return [];
  const lower = value.toLowerCase();
  const hits: string[] = [];
  for (const tok of blockedTerms) {
    const clean = tok.trim().toLowerCase();
    if (!clean || clean.length < 3) continue;
    if (lower.includes(clean)) hits.push(clean);
  }
  return Array.from(new Set(hits));
}

function makeId(prefix: string): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `${prefix}-${crypto.randomUUID().slice(0, 8)}`
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

// ---------------------------------------------------------------------------
// Inspector y reparador seguro de botones (padre + variantes + JSON crudo)
// ---------------------------------------------------------------------------

export type ButtonIssueCode =
  | "raw_corrupt_or_empty_text"
  | "missing_quick_buy"
  | "explicit_empty_override"
  | "cart_on_quote_only"
  | "duplicate_whatsapp"
  | "duplicate_cart"
  | "invalid_link"
  | "invalid_whatsapp_phone"
  | "supplier_or_legacy_media"
  | "legacy_whatsapp_conflict"
  | "hidden_cta_without_buttons";

export type ButtonIssueSeverity = "alta" | "media" | "info";

export type ButtonAuditIssue = {
  code: ButtonIssueCode;
  severity: ButtonIssueSeverity;
  scope: "parent" | "variant";
  variantId?: string;
  variantName?: string;
  message: string;
  autoFixable: boolean;
};

export type RawButtonsParseSummary = {
  /** True si el campo vino explícitamente como array (aunque esté vacío `[]`). */
  isExplicitArray: boolean;
  isMalformedJson: boolean;
  rawRows: unknown[];
  corruptRowCount: number;
  parsed: ProductButton[];
};

export function inspectRawButtonsField(raw: unknown): RawButtonsParseSummary {
  if (raw === null || raw === undefined) {
    return { isExplicitArray: false, isMalformedJson: false, rawRows: [], corruptRowCount: 0, parsed: [] };
  }
  let list: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { isExplicitArray: false, isMalformedJson: false, rawRows: [], corruptRowCount: 0, parsed: [] };
    }
    try {
      list = JSON.parse(trimmed);
    } catch {
      return { isExplicitArray: false, isMalformedJson: true, rawRows: [], corruptRowCount: 1, parsed: [] };
    }
  }
  if (!Array.isArray(list)) {
    return { isExplicitArray: false, isMalformedJson: true, rawRows: [], corruptRowCount: 1, parsed: [] };
  }
  let corruptRowCount = 0;
  for (const row of list) {
    if (!row || typeof row !== "object") {
      corruptRowCount++;
      continue;
    }
    const text = (row as Record<string, unknown>).text;
    if (typeof text !== "string" || !text.trim()) {
      corruptRowCount++;
    }
  }
  return {
    isExplicitArray: true,
    isMalformedJson: false,
    rawRows: list,
    corruptRowCount,
    parsed: parseProductButtons(list),
  };
}

function isValidLinkDestination(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return !/^\/\/|\\/.test(trimmed);
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:" || u.protocol === "tel:";
  } catch {
    return false;
  }
}

export function inspectButtonSet(opts: {
  rawButtons: unknown;
  quoteOnly: boolean;
  showWhatsapp?: boolean;
  hideDefaultCta?: boolean;
  scope: "parent" | "variant";
  variantId?: string;
  variantName?: string;
  blockedTerms?: readonly string[];
  legacyStorageHost?: string;
}): {
  summary: RawButtonsParseSummary;
  issues: ButtonAuditIssue[];
} {
  const blocked = mergeBlockedTerms(opts.blockedTerms);
  const legacyHost = (opts.legacyStorageHost ?? DEFAULT_LEGACY_STORAGE_HOST).trim().toLowerCase();
  const summary = inspectRawButtonsField(opts.rawButtons);
  const issues: ButtonAuditIssue[] = [];

  const push = (
    code: ButtonIssueCode,
    severity: ButtonIssueSeverity,
    message: string,
    autoFixable: boolean,
  ) => {
    issues.push({
      code,
      severity,
      scope: opts.scope,
      variantId: opts.variantId,
      variantName: opts.variantName,
      message,
      autoFixable,
    });
  };

  if (summary.isMalformedJson) {
    push(
      "raw_corrupt_or_empty_text",
      "alta",
      "Los botones guardados tienen un formato dañado que no se puede leer correctamente.",
      true,
    );
  } else if (summary.corruptRowCount > 0) {
    push(
      "raw_corrupt_or_empty_text",
      "media",
      `Hay ${summary.corruptRowCount} botón(es) sin texto o con datos incompletos ocultos en el JSON.`,
      true,
    );
  }

  const buttons = summary.parsed;
  const quickState = getQuickBuyButtonState(buttons);
  const hasOrderRequest = buttons.some((b) => b.action_type === "order_request");
  const hasCheckout = buttons.some((b) => b.action_type === "checkout");

  // Variantes con `custom_buttons: []` explícito ocultan botones a propósito: solo aviso informativo.
  if (
    opts.scope === "variant" &&
    summary.isExplicitArray &&
    summary.rawRows.length === 0 &&
    !summary.isMalformedJson
  ) {
    push(
      "explicit_empty_override",
      "info",
      "Esta variante tiene la lista de botones explícitamente vacía ([]), no hereda los del padre.",
      false,
    );
  } else if (opts.scope === "parent") {
    const hasAnyUseful =
      quickState.hasWhatsapp ||
      quickState.hasCart ||
      hasOrderRequest ||
      hasCheckout ||
      Boolean(opts.showWhatsapp) ||
      !opts.hideDefaultCta;
    if (!hasAnyUseful) {
      push(
        "hidden_cta_without_buttons",
        "alta",
        "El botón por defecto está oculto y no hay ningún botón personalizado usable.",
        true,
      );
    } else if (!quickState.hasWhatsapp && !quickState.hasCart && !hasOrderRequest && !hasCheckout) {
      if (opts.quoteOnly) {
        push(
          "missing_quick_buy",
          "media",
          "Producto de solo cotización sin botón rápido de WhatsApp o solicitud de pedido.",
          true,
        );
      } else {
        push(
          "missing_quick_buy",
          "media",
          "No tiene botones rápidos de compra (WhatsApp ni carrito).",
          true,
        );
      }
    }
  }

  if (opts.quoteOnly && quickState.hasCart) {
    push(
      "cart_on_quote_only",
      "alta",
      "Tiene botón de Añadir al carrito pero está marcado como Solo cotización.",
      true,
    );
  }

  if (quickState.whatsappButtons.length > 1) {
    push(
      "duplicate_whatsapp",
      "media",
      `Tiene ${quickState.whatsappButtons.length} botones de WhatsApp duplicados.`,
      true,
    );
  }
  if (quickState.cartButtons.length > 1) {
    push(
      "duplicate_cart",
      "media",
      `Tiene ${quickState.cartButtons.length} botones de carrito duplicados.`,
      true,
    );
  }

  if (opts.scope === "parent" && opts.showWhatsapp === true && quickState.hasWhatsapp) {
    push(
      "legacy_whatsapp_conflict",
      "media",
      "El botón antiguo de WhatsApp está activo junto a un botón personalizado de WhatsApp (puede duplicarse).",
      true,
    );
  }

  for (const b of buttons) {
    if (b.action_type === "link" && !isValidLinkDestination(b.action_value)) {
      push(
        "invalid_link",
        "alta",
        `El botón "${b.text}" tiene un enlace vacío o inválido.`,
        false,
      );
    }
    if (
      b.action_type === "whatsapp" &&
      b.action_value.trim() &&
      b.action_value.replace(/\D/g, "").length < 7
    ) {
      push(
        "invalid_whatsapp_phone",
        "alta",
        `El botón "${b.text}" tiene un número de WhatsApp demasiado corto o inválido.`,
        false,
      );
    }
    const fieldsToCheck = [
      b.action_type === "link" ? b.action_value : "",
      b.whatsapp_message,
      b.whatsapp_image_url ?? "",
      b.media_url ?? "",
      b.icon_url ?? "",
    ].filter(Boolean);
    const badTerms = new Set<string>();
    let hitsLegacy = false;
    for (const val of fieldsToCheck) {
      for (const hit of textHasBlockedTerm(val, blocked)) badTerms.add(hit);
      if (legacyHost && val.toLowerCase().includes(legacyHost)) hitsLegacy = true;
    }
    if (badTerms.size > 0 || hitsLegacy) {
      const reasons: string[] = [];
      if (badTerms.size > 0) reasons.push(`proveedor (${Array.from(badTerms).join(", ")})`);
      if (hitsLegacy) reasons.push("storage antiguo");
      push(
        "supplier_or_legacy_media",
        badTerms.size > 0 ? "alta" : "media",
        `El botón "${b.text}" contiene referencia a ${reasons.join(" y ")}.`,
        false,
      );
    }
  }

  return { summary, issues };
}

export function buildSafeButtonRepairPlan(opts: {
  rawButtons: unknown;
  quoteOnly: boolean;
  quickBuySelection: QuickBuySelection;
  removeDuplicates: boolean;
  removeCartWhenQuoteOnly: boolean;
  disableLegacyWhatsappConflict?: boolean;
  showWhatsapp?: boolean;
  hideDefaultCta?: boolean;
}): {
  nextButtons: ProductButton[];
  removedCount: number;
  removedCustomized: ProductButton[];
  corruptCleaned: number;
  addedWhatsapp: boolean;
  addedCart: boolean;
  legacyFlagPatch: { show_whatsapp?: boolean; hide_default_cta?: boolean };
  requiresConfirmation: boolean;
} {
  const summary = inspectRawButtonsField(opts.rawButtons);
  const corruptCleaned = summary.corruptRowCount;
  let working = summary.parsed.map((b) => ({ ...b }));
  const removedButtons: ProductButton[] = [];

  if (opts.removeCartWhenQuoteOnly && opts.quoteOnly) {
    const kept: ProductButton[] = [];
    for (const b of working) {
      if (b.action_type === "add_to_cart") removedButtons.push(b);
      else kept.push(b);
    }
    working = kept;
  }

  if (opts.removeDuplicates) {
    let seenWa = false;
    let seenCart = false;
    const deduped: ProductButton[] = [];
    for (const b of working) {
      if (b.action_type === "whatsapp") {
        if (seenWa) {
          removedButtons.push(b);
          continue;
        }
        seenWa = true;
      } else if (b.action_type === "add_to_cart") {
        if (seenCart) {
          removedButtons.push(b);
          continue;
        }
        seenCart = true;
      }
      deduped.push(b);
    }
    working = deduped;
  }

  const merged = applyQuickBuyButtons(working, opts.quickBuySelection, {
    quoteOnly: opts.quoteOnly,
    mode: "merge",
  });

  const legacyFlagPatch: { show_whatsapp?: boolean; hide_default_cta?: boolean } = {};
  const nextQuickState = getQuickBuyButtonState(merged.buttons);
  if (opts.disableLegacyWhatsappConflict && opts.showWhatsapp === true && nextQuickState.hasWhatsapp) {
    legacyFlagPatch.show_whatsapp = false;
  }
  if (opts.hideDefaultCta === true && merged.buttons.length > 0 && !nextQuickState.hasWhatsapp && !nextQuickState.hasCart) {
    legacyFlagPatch.hide_default_cta = false;
  }

  const removedCustomized = removedButtons.filter(isCustomizedQuickBuyButton);
  return {
    nextButtons: merged.buttons,
    removedCount: removedButtons.length,
    removedCustomized,
    corruptCleaned,
    addedWhatsapp: merged.addedWhatsapp,
    addedCart: merged.addedCart,
    legacyFlagPatch,
    requiresConfirmation:
      removedButtons.length > 0 ||
      removedCustomized.length > 0 ||
      corruptCleaned > 0 ||
      Object.keys(legacyFlagPatch).length > 0,
  };
}

// ---------------------------------------------------------------------------
// Diagnóstico 100% enfocado en productos y variantes (sin puntaje 0-100)
// ---------------------------------------------------------------------------

export type ProductIssueFilter =
  | "all"
  | "missing_text"
  | "missing_image"
  | "legacy_storage"
  | "button_issues"
  | "inventory"
  | "supplier"
  | "with_variants";

export type ProductAuditRow = {
  product: ExistingCatalogProduct;
  issues: ProductIssueFilter[];
  missingShort: boolean;
  missingDescription: boolean;
  shortDescription: boolean;
  missingKiaraTip: boolean;
  missingSpecs: boolean;
  missingCategory: boolean;
  missingBrand: boolean;
  missingImage: boolean;
  hasLegacyImage: boolean;
  legacyCover: boolean;
  legacyGalleryCount: number;
  priceZeroNotQuoteOnly: boolean;
  stockZeroNotQuoteOnly: boolean;
  supplierHits: string[];
  supplierUrlCount: number;
  buttonIssues: ButtonAuditIssue[];
  variantMissingImageCount: number;
  variantMissingTextCount: number;
  variantLegacyImageCount: number;
  variantSupplierHits: number;
};

export type CatalogDiagnosticReport = {
  scannedAt: string;
  totals: {
    activeProducts: number;
    missingText: number;
    missingShort: number;
    missingDescription: number;
    shortDescription: number;
    missingKiaraTip: number;
    missingSpecs: number;
    missingCategory: number;
    missingBrand: number;
    missingImage: number;
    legacyStorage: number;
    buttonIssues: number;
    priceZeroNotQuoteOnly: number;
    stockZeroNotQuoteOnly: number;
    supplier: number;
    withVariants: number;
  };
  rows: ProductAuditRow[];
  productIdsNeedingText: string[];
};

const PLAIN_URL_RE = /(?:https?:\/\/[^\s"'<>()]+|www\.[^\s"'<>()]+)/gi;

export function diagnoseCatalog(input: {
  products: ExistingCatalogProduct[];
  blockedTerms?: readonly string[];
  legacyStorageHost?: string;
}): CatalogDiagnosticReport {
  const blocked = mergeBlockedTerms(input.blockedTerms);
  const legacyHost = (input.legacyStorageHost ?? DEFAULT_LEGACY_STORAGE_HOST).trim().toLowerCase();
  const activeProducts = input.products.filter((p) => p.active && !p.absorbed_by);

  const rows: ProductAuditRow[] = [];
  const totals = {
    activeProducts: activeProducts.length,
    missingText: 0,
    missingShort: 0,
    missingDescription: 0,
    shortDescription: 0,
    missingKiaraTip: 0,
    missingSpecs: 0,
    missingCategory: 0,
    missingBrand: 0,
    missingImage: 0,
    legacyStorage: 0,
    buttonIssues: 0,
    priceZeroNotQuoteOnly: 0,
    stockZeroNotQuoteOnly: 0,
    supplier: 0,
    withVariants: 0,
  };
  const productIdsNeedingText: string[] = [];

  for (const p of activeProducts) {
    const missingShort = !sanitizePlainText(p.short);
    const descLen = plainTextLength(p.description);
    const missingDescription = descLen === 0;
    const shortDescription = descLen > 0 && descLen < 80;
    const missingKiaraTip = !sanitizePlainText(p.kiara_tip);
    const missingSpecs = !Array.isArray(p.specs) || p.specs.length === 0;
    const missingCategory = !p.category_id;
    const missingBrand = !p.brand_id;
    const missingImage = !(p.image_url ?? "").trim() && !(p.images ?? []).some((u) => Boolean(u?.trim()));

    const legacyCover = Boolean(legacyHost && (p.image_url ?? "").toLowerCase().includes(legacyHost));
    const legacyGalleryCount = legacyHost
      ? (p.images ?? []).filter((im) => typeof im === "string" && im.toLowerCase().includes(legacyHost)).length
      : 0;

    const priceZeroNotQuoteOnly = Number(p.price_cop) <= 0 && !p.quote_only;
    const stockZeroNotQuoteOnly = Number(p.stock) === 0 && !p.quote_only;

    // Supplier check on parent texts
    const combinedText = [
      p.name ?? "",
      p.short ?? "",
      p.description ?? "",
      p.kiara_tip ?? "",
      JSON.stringify(p.specs ?? []),
    ].join(" ");
    const supplierHits = textHasBlockedTerm(combinedText, blocked);
    const supplierUrls = (combinedText.match(PLAIN_URL_RE) ?? []).filter((u) => {
      const low = u.toLowerCase();
      return (
        /\.(mp4|webm|mov|m4v|avi)(?:[?#]|$)|\/wp-content\/|bblcdn\./i.test(low) ||
        blocked.some((b) => low.includes(b))
      );
    });

    // Buttons check (parent + variants, reading raw JSON before parse filters blank rows)
    const buttonIssues: ButtonAuditIssue[] = [
      ...inspectButtonSet({
        rawButtons: p.custom_buttons,
        quoteOnly: Boolean(p.quote_only),
        showWhatsapp: p.show_whatsapp,
        hideDefaultCta: p.hide_default_cta,
        scope: "parent",
        blockedTerms: blocked,
        legacyStorageHost: legacyHost,
      }).issues,
    ];

    const rawVars = Array.isArray(p.raw_variants) ? p.raw_variants : [];
    const activeVariants = (p.variants ?? []).filter((v) => v.is_active !== false);
    let variantMissingImageCount = 0;
    let variantMissingTextCount = 0;
    let variantLegacyImageCount = 0;
    let variantSupplierHits = 0;

    for (let idx = 0; idx < activeVariants.length; idx++) {
      const v: ProductVariant = activeVariants[idx];
      const rawVarObj = rawVars.find(
        (rv) => rv && typeof rv === "object" && (rv as { id?: unknown }).id === v.id,
      ) as Record<string, unknown> | undefined;
      const rawVarButtons =
        rawVarObj && "custom_buttons" in rawVarObj
          ? rawVarObj.custom_buttons
          : v.custom_buttons;

      buttonIssues.push(
        ...inspectButtonSet({
          rawButtons: rawVarButtons,
          quoteOnly: v.quote_only ?? Boolean(p.quote_only),
          scope: "variant",
          variantId: v.id,
          variantName: v.name || `Variante ${idx + 1}`,
          blockedTerms: blocked,
          legacyStorageHost: legacyHost,
        }).issues,
      );

      const hasVarImg = Boolean((v.image_url ?? "").trim()) || v.images.some((u) => Boolean(u?.trim()));
      if (v.inheritance_frozen && !hasVarImg) variantMissingImageCount++;
      if (v.inheritance_frozen && (!sanitizePlainText(v.short) || plainTextLength(v.description) === 0)) {
        variantMissingTextCount++;
      }
      if (
        legacyHost &&
        ((v.image_url ?? "").toLowerCase().includes(legacyHost) ||
          v.images.some((u) => u.toLowerCase().includes(legacyHost)))
      ) {
        variantLegacyImageCount++;
      }
      const vText = `${v.name ?? ""} ${v.short ?? ""} ${v.description ?? ""} ${JSON.stringify(v.specs ?? [])}`;
      if (textHasBlockedTerm(vText, blocked).length > 0 || /\/wp-content\/|bblcdn\.|\.(mp4|webm)/i.test(vText)) {
        variantSupplierHits++;
      }
    }

    const hasLegacyImage = legacyCover || legacyGalleryCount > 0 || variantLegacyImageCount > 0;
    const needsText =
      missingShort ||
      missingDescription ||
      shortDescription ||
      missingKiaraTip ||
      missingSpecs ||
      missingCategory ||
      missingBrand ||
      variantMissingTextCount > 0;
    const hasButtonIssue = buttonIssues.some((bi) => bi.severity !== "info");
    const hasInventoryIssue = priceZeroNotQuoteOnly || stockZeroNotQuoteOnly;
    const hasSupplierIssue =
      supplierHits.length > 0 || supplierUrls.length > 0 || variantSupplierHits > 0;

    const issues: ProductIssueFilter[] = [];
    if (needsText) {
      issues.push("missing_text");
      totals.missingText++;
      productIdsNeedingText.push(p.id);
    }
    if (missingShort) totals.missingShort++;
    if (missingDescription) totals.missingDescription++;
    if (shortDescription) totals.shortDescription++;
    if (missingKiaraTip) totals.missingKiaraTip++;
    if (missingSpecs) totals.missingSpecs++;
    if (missingCategory) totals.missingCategory++;
    if (missingBrand) totals.missingBrand++;
    if (missingImage || variantMissingImageCount > 0) {
      issues.push("missing_image");
      totals.missingImage++;
    }
    if (hasLegacyImage) {
      issues.push("legacy_storage");
      totals.legacyStorage++;
    }
    if (hasButtonIssue) {
      issues.push("button_issues");
      totals.buttonIssues++;
    }
    if (hasInventoryIssue) {
      issues.push("inventory");
      if (priceZeroNotQuoteOnly) totals.priceZeroNotQuoteOnly++;
      if (stockZeroNotQuoteOnly) totals.stockZeroNotQuoteOnly++;
    }
    if (hasSupplierIssue) {
      issues.push("supplier");
      totals.supplier++;
    }
    if (activeVariants.length > 0) {
      issues.push("with_variants");
      totals.withVariants++;
    }

    rows.push({
      product: p,
      issues,
      missingShort,
      missingDescription,
      shortDescription,
      missingKiaraTip,
      missingSpecs,
      missingCategory,
      missingBrand,
      missingImage,
      hasLegacyImage,
      legacyCover,
      legacyGalleryCount,
      priceZeroNotQuoteOnly,
      stockZeroNotQuoteOnly,
      supplierHits,
      supplierUrlCount: supplierUrls.length,
      buttonIssues,
      variantMissingImageCount,
      variantMissingTextCount,
      variantLegacyImageCount,
      variantSupplierHits,
    });
  }

  return {
    scannedAt: new Date().toISOString(),
    totals,
    rows,
    productIdsNeedingText,
  };
}

// ---------------------------------------------------------------------------
// Propuestas unificadas de productos (Enriquecimiento + Carpeta en desorden)
// ---------------------------------------------------------------------------

export type ProposalConfidence = "alta" | "media" | "revisar";
export type ProposalOrigin = "bot" | "folder" | "cleanup";

export type ProductUpdateProposal = {
  id: string;
  kind: "product_update";
  origin: ProposalOrigin;
  productId: string;
  slug: string;
  name: string;
  variantId?: string;
  variantName?: string;
  field: AllowedProductField;
  before: string;
  after: string;
  reason: string;
  sourceFile?: string;
  confidence: ProposalConfidence;
  needsReview: boolean;
  defaultSelected: boolean;
  warning?: string;
};

export type FolderImageProposal = {
  id: string;
  kind: "folder_image";
  origin: "folder";
  productId: string;
  slug: string;
  name: string;
  variantId?: string;
  variantName?: string;
  localFileKey: string;
  filename: string;
  mode: "replace_cover" | "add_gallery";
  reason: string;
  confidence: ProposalConfidence;
  needsReview: boolean;
  defaultSelected: boolean;
  warning?: string;
};

export type ProductAgentProposal = ProductUpdateProposal | FolderImageProposal;

const rawSpecSchema = z.object({
  label: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(400),
});

const rawProposalSchema = z.object({
  kind: z.enum(["product_update"]).default("product_update"),
  product_id: z.string().min(1),
  variant_id: z.string().nullable().optional(),
  field: z.string().min(1),
  value: z.unknown(),
  reason: z.string().trim().min(1).max(400).optional(),
  source_file: z.string().trim().max(260).optional(),
  confidence: z.enum(["alta", "media", "revisar"]).optional(),
  needs_review: z.boolean().optional(),
});

export type ProductValidationContext = {
  mode: "products_batch" | "folder_update";
  products: ExistingCatalogProduct[];
  categories: AgentCategoryRef[];
  brands: AgentBrandRef[];
  blockedTerms?: readonly string[];
};

const MAX_RAW_PROPOSALS = 60;

export function validateAndSanitizeProductProposals(
  rawList: unknown[],
  ctx: ProductValidationContext,
): { proposals: ProductUpdateProposal[]; rejectedCount: number; rejectedReasons: string[] } {
  const prodById = new Map(ctx.products.map((p) => [p.id, p]));
  const catById = new Map(ctx.categories.filter((c) => c.is_active).map((c) => [c.id, c]));
  const brandById = new Map(ctx.brands.filter((b) => b.is_active).map((b) => [b.id, b]));
  const blockedTerms = mergeBlockedTerms(ctx.blockedTerms);
  const cleanOpts = { blockedTerms, stripAllPlainUrls: false } as const;
  const origin: ProposalOrigin = ctx.mode === "folder_update" ? "folder" : "bot";

  const proposals: ProductUpdateProposal[] = [];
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
    const product = prodById.get(item.product_id);
    if (!product) {
      reject("Producto inexistente");
      continue;
    }
    if (!product.active || product.absorbed_by) {
      reject(`Producto inactivo o absorbido bloqueado: ${product.slug}`);
      continue;
    }

    const field = item.field as AllowedProductField;
    if (ctx.mode === "products_batch") {
      if (!(ENRICH_PRODUCT_FIELDS as readonly string[]).includes(field)) {
        reject(`Campo protegido en modo textos: ${item.field}`);
        continue;
      }
    } else if (!(ALLOWED_PRODUCT_FIELDS as readonly string[]).includes(field)) {
      reject(`Campo blindado bloqueado: ${item.field}`);
      continue;
    }

    // Variante opcional (solo en folder_update o si existe realmente)
    const variantId = item.variant_id?.trim() || undefined;
    let targetVariant: ProductVariant | undefined;
    if (variantId) {
      targetVariant = (product.variants ?? []).find((v) => v.id === variantId);
      if (!targetVariant) {
        reject(`Variante inexistente en ${product.slug}: ${variantId}`);
        continue;
      }
      if (!(ALLOWED_VARIANT_FIELDS as readonly string[]).includes(field)) {
        reject(`Campo ${field} no aplica a variantes`);
        continue;
      }
    }

    const confidence: ProposalConfidence = item.confidence ?? "media";
    const reason = item.reason ?? (origin === "folder" ? "Extraído de la carpeta local." : "Mejora sugerida por el bot.");
    const sourceFile = item.source_file?.trim() || undefined;

    if (ctx.mode === "folder_update" && isCommercialProductField(field) && !sourceFile) {
      reject(`Se descartó ${product.slug}.${field} por no citar archivo de respaldo de la carpeta.`);
      continue;
    }

    const hasVariants = !targetVariant && Array.isArray(product.variants) && product.variants.length > 0;
    const variantNote = hasVariants
      ? `Tiene ${product.variants.length} variante(s); las que tienen herencia congelada no se modifican desde el padre.`
      : undefined;

    const currentNumericPrice = targetVariant ? targetVariant.price_cop : product.price_cop;
    const currentNumericStock = targetVariant ? targetVariant.stock : product.stock;
    const currentQuoteOnly = targetVariant ? targetVariant.quote_only : product.quote_only;

    if (field === "price_cop") {
      const n = Number(item.value);
      if (!Number.isFinite(n) || n < 0 || n > 500_000_000) {
        reject(`Precio inválido en ${product.slug}`);
        continue;
      }
      const rounded = Math.round(n);
      if (currentNumericPrice === rounded) continue;
      proposals.push({
        id: makeId("prod"),
        kind: "product_update",
        origin,
        productId: product.id,
        slug: product.slug,
        name: product.name,
        variantId: targetVariant?.id,
        variantName: targetVariant?.name,
        field,
        before: currentNumericPrice === null || currentNumericPrice === undefined ? "" : String(currentNumericPrice),
        after: String(rounded),
        reason,
        sourceFile,
        confidence,
        needsReview: true,
        defaultSelected: false,
        warning: "Campo comercial sensible: verifica el precio antes de marcarlo.",
      });
      continue;
    }

    if (field === "stock") {
      const n = Number(item.value);
      if (!Number.isFinite(n) || n < 0 || n > 100_000 || !Number.isInteger(n)) {
        reject(`Stock inválido en ${product.slug}`);
        continue;
      }
      if (currentNumericStock === n) continue;
      proposals.push({
        id: makeId("prod"),
        kind: "product_update",
        origin,
        productId: product.id,
        slug: product.slug,
        name: product.name,
        variantId: targetVariant?.id,
        variantName: targetVariant?.name,
        field,
        before: currentNumericStock === null || currentNumericStock === undefined ? "" : String(currentNumericStock),
        after: String(n),
        reason,
        sourceFile,
        confidence,
        needsReview: true,
        defaultSelected: false,
        warning: "Campo de inventario sensible: verifica las unidades antes de marcarlo.",
      });
      continue;
    }

    if (field === "quote_only") {
      if (typeof item.value !== "boolean") {
        reject(`quote_only debe ser boolean en ${product.slug}`);
        continue;
      }
      if (Boolean(currentQuoteOnly) === item.value) continue;
      proposals.push({
        id: makeId("prod"),
        kind: "product_update",
        origin,
        productId: product.id,
        slug: product.slug,
        name: product.name,
        variantId: targetVariant?.id,
        variantName: targetVariant?.name,
        field,
        before: currentQuoteOnly === undefined ? "" : String(currentQuoteOnly),
        after: String(item.value),
        reason,
        sourceFile,
        confidence,
        needsReview: true,
        defaultSelected: false,
        warning: "Cambiar modo cotización afecta si se permite comprar directo.",
      });
      continue;
    }

    if (field === "specs") {
      const specsArr = z.array(rawSpecSchema).max(30).safeParse(item.value);
      if (!specsArr.success || specsArr.data.length === 0) {
        reject(`Specs inválidas en ${product.slug}`);
        continue;
      }
      const cleanRes = cleanSupplierSpecs(
        specsArr.data.map((s) => ({
          label: sanitizePlainText(s.label),
          value: sanitizePlainText(s.value),
        })),
        cleanOpts,
      );
      if (!cleanRes.specs.length) {
        reject(`Specs vacías tras limpieza en ${product.slug}`);
        continue;
      }
      const beforeSpecs = targetVariant ? targetVariant.specs ?? [] : product.specs ?? [];
      const beforeStr = JSON.stringify(beforeSpecs, null, 2);
      const afterStr = JSON.stringify(cleanRes.specs, null, 2);
      if (beforeStr === afterStr) continue;
      const warnings: string[] = [];
      if (cleanRes.remainingBrandMentions.length) {
        warnings.push(`Revisar posible mención a proveedor: ${cleanRes.remainingBrandMentions.join(", ")}`);
      }
      if (variantNote) warnings.push(variantNote);
      proposals.push({
        id: makeId("prod"),
        kind: "product_update",
        origin,
        productId: product.id,
        slug: product.slug,
        name: product.name,
        variantId: targetVariant?.id,
        variantName: targetVariant?.name,
        field,
        before: beforeStr,
        after: afterStr,
        reason,
        sourceFile,
        confidence: cleanRes.remainingBrandMentions.length ? "revisar" : confidence,
        needsReview:
          Boolean(item.needs_review) || cleanRes.remainingBrandMentions.length > 0 || confidence !== "alta",
        defaultSelected: false,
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
      const warnings: string[] = [];
      if (product.category_id) warnings.push("El producto ya tenía categoría asignada.");
      if (variantNote) warnings.push(variantNote);
      proposals.push({
        id: makeId("prod"),
        kind: "product_update",
        origin,
        productId: product.id,
        slug: product.slug,
        name: product.name,
        field,
        before: product.category_id ?? "",
        after: catId,
        reason: `${reason} (→ ${catById.get(catId)!.name})`,
        sourceFile,
        confidence,
        needsReview: Boolean(item.needs_review) || Boolean(product.category_id) || hasVariants,
        defaultSelected: !item.needs_review && confidence === "alta" && !product.category_id && !hasVariants,
        warning: warnings.length ? warnings.join(" ") : undefined,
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
      const warnings: string[] = [];
      if (product.brand_id) warnings.push("El producto ya tenía marca asignada.");
      if (variantNote) warnings.push(variantNote);
      proposals.push({
        id: makeId("prod"),
        kind: "product_update",
        origin,
        productId: product.id,
        slug: product.slug,
        name: product.name,
        field,
        before: product.brand_id ?? "",
        after: brId,
        reason: `${reason} (→ ${brandById.get(brId)!.name})`,
        sourceFile,
        confidence,
        needsReview: Boolean(item.needs_review) || Boolean(product.brand_id) || hasVariants,
        defaultSelected: !item.needs_review && confidence === "alta" && !product.brand_id && !hasVariants,
        warning: warnings.length ? warnings.join(" ") : undefined,
      });
      continue;
    }

    // Text fields: description (HTML permitido seguro), short/kiara_tip/sku (texto plano estricto)
    const rawText = typeof item.value === "string" ? item.value : "";
    const sanitized =
      field === "description"
        ? sanitizeProductHtml(rawText)
        : field === "sku"
          ? sanitizePlainText(rawText).slice(0, 80)
          : sanitizePlainText(rawText);
    const hygiene = cleanSupplierTextAndUrls(sanitized, cleanOpts);
    if (!hygiene.cleaned) {
      reject(`Texto vacío en ${product.slug}.${field}`);
      continue;
    }
    const before =
      field === "sku"
        ? (targetVariant ? targetVariant.sku : product.sku) ?? ""
        : (targetVariant ? targetVariant[field] : product[field]) ?? "";
    if (before.trim() === hygiene.cleaned.trim()) continue;
    const textWarnings: string[] = [];
    if (hygiene.remainingBrandMentions.length) {
      textWarnings.push(`Revisar mención a proveedor: ${hygiene.remainingBrandMentions.join(", ")}`);
    } else if (hygiene.removedUrls.length) {
      textWarnings.push(`Se limpiaron ${hygiene.removedUrls.length} URL(s) externa(s) automáticamente.`);
    }
    if (variantNote) textWarnings.push(variantNote);
    const needsReview =
      Boolean(item.needs_review) ||
      hygiene.remainingBrandMentions.length > 0 ||
      confidence === "revisar";
    proposals.push({
      id: makeId("prod"),
      kind: "product_update",
      origin,
      productId: product.id,
      slug: product.slug,
      name: product.name,
      variantId: targetVariant?.id,
      variantName: targetVariant?.name,
      field,
      before,
      after: hygiene.cleaned,
      reason,
      sourceFile,
      confidence: hygiene.remainingBrandMentions.length ? "revisar" : confidence,
      needsReview,
      defaultSelected: !needsReview && confidence === "alta",
      warning: textWarnings.length ? textWarnings.join(" ") : undefined,
    });
  }

  return { proposals, rejectedCount, rejectedReasons };
}

/**
 * Re-valida y sanea un valor editado manualmente por el admin ("Después"),
 * devolviendo también menciones restantes a proveedores para que la alerta nunca se oculte.
 */
export function sanitizeEditedProposalValue(
  prop: ProductUpdateProposal,
  rawValue: string,
  ctx: {
    activeCategoryIds: ReadonlySet<string>;
    activeBrandIds: ReadonlySet<string>;
    blockedTerms?: readonly string[];
  },
):
  | {
      ok: true;
      value: string | ImportedSpec[] | number | boolean | null;
      remainingBrandMentions: string[];
    }
  | { ok: false; error: string } {
  const cleanOpts = {
    blockedTerms: mergeBlockedTerms(ctx.blockedTerms),
    stripAllPlainUrls: false,
  } as const;

  if (prop.field === "price_cop") {
    const clean = rawValue.replace(/[$,\s]/g, "");
    const n = Number(clean);
    if (!clean || !Number.isFinite(n) || n < 0 || n > 500_000_000) {
      return { ok: false, error: `${prop.slug}: precio COP inválido.` };
    }
    return { ok: true, value: Math.round(n), remainingBrandMentions: [] };
  }

  if (prop.field === "stock") {
    const clean = rawValue.trim();
    const n = Number(clean);
    if (!clean || !Number.isInteger(n) || n < 0 || n > 100_000) {
      return { ok: false, error: `${prop.slug}: stock debe ser un entero entre 0 y 100000.` };
    }
    return { ok: true, value: n, remainingBrandMentions: [] };
  }

  if (prop.field === "quote_only") {
    const low = rawValue.trim().toLowerCase();
    if (low !== "true" && low !== "false") {
      return { ok: false, error: `${prop.slug}: quote_only debe ser true o false.` };
    }
    return { ok: true, value: low === "true", remainingBrandMentions: [] };
  }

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
    const cleaned = cleanSupplierSpecs(
      specsArr.data.map((s) => ({
        label: sanitizePlainText(s.label),
        value: sanitizePlainText(s.value),
      })),
      cleanOpts,
    );
    if (!cleaned.specs.length) {
      return { ok: false, error: `${prop.slug}: specs quedó vacío tras sanitizar.` };
    }
    return {
      ok: true,
      value: cleaned.specs,
      remainingBrandMentions: cleaned.remainingBrandMentions,
    };
  }

  if (prop.field === "category_id") {
    const id = rawValue.trim();
    if (!id) return { ok: true, value: null, remainingBrandMentions: [] };
    if (!ctx.activeCategoryIds.has(id)) {
      return { ok: false, error: `${prop.slug}: categoría inválida o inactiva.` };
    }
    return { ok: true, value: id, remainingBrandMentions: [] };
  }

  if (prop.field === "brand_id") {
    const id = rawValue.trim();
    if (!id) return { ok: true, value: null, remainingBrandMentions: [] };
    if (!ctx.activeBrandIds.has(id)) {
      return { ok: false, error: `${prop.slug}: marca inválida o inactiva.` };
    }
    return { ok: true, value: id, remainingBrandMentions: [] };
  }

  const sanitized =
    prop.field === "description"
      ? sanitizeProductHtml(rawValue)
      : prop.field === "sku"
        ? sanitizePlainText(rawValue).slice(0, 80)
        : sanitizePlainText(rawValue);
  const hygiene = cleanSupplierTextAndUrls(sanitized, cleanOpts);
  if (!hygiene.cleaned) {
    return { ok: false, error: `${prop.slug}: el valor de ${prop.field} no puede quedar vacío.` };
  }
  return {
    ok: true,
    value: hygiene.cleaned,
    remainingBrandMentions: hygiene.remainingBrandMentions,
  };
}

// ---------------------------------------------------------------------------
// Respaldo unificado para Deshacer (solo `products`, con `updated_at`)
// ---------------------------------------------------------------------------

export type ProductUndoBeforeSnapshot = Partial<{
  short: string;
  description: string;
  kiara_tip: string;
  specs: ImportedSpec[];
  category_id: string | null;
  brand_id: string | null;
  sku: string | null;
  price_cop: number;
  stock: number;
  quote_only: boolean;
  image_url: string | null;
  images: string[];
  custom_buttons: unknown;
  show_whatsapp: boolean;
  hide_default_cta: boolean;
  variants: unknown;
}>;

export type UndoSnapshotEntry = {
  id: string;
  label: string;
  /** updated_at observado justo después de aplicar el cambio; previene pisar ediciones manuales posteriores. */
  appliedUpdatedAt: string | null;
  before: ProductUndoBeforeSnapshot;
};

export type UndoSnapshot = {
  createdAt: string;
  source: "bot" | "folder" | "cleanup" | "buttons" | "image" | "inline";
  persisted: boolean;
  entries: UndoSnapshotEntry[];
};

export function saveUndoSnapshot(snapshot: Omit<UndoSnapshot, "persisted">): UndoSnapshot {
  const withPersisted: UndoSnapshot = { ...snapshot, persisted: false };
  try {
    if (typeof window === "undefined" || !window.localStorage) return withPersisted;
    window.localStorage.removeItem(LEGACY_UNDO_STORAGE_KEY);
    window.localStorage.setItem(
      UNDO_SNAPSHOT_STORAGE_KEY,
      JSON.stringify({ ...snapshot, persisted: true }),
    );
    return { ...snapshot, persisted: true };
  } catch {
    return withPersisted;
  }
}

export function loadUndoSnapshot(): UndoSnapshot | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    window.localStorage.removeItem(LEGACY_UNDO_STORAGE_KEY);
    const raw = window.localStorage.getItem(UNDO_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UndoSnapshot;
    if (!parsed || !Array.isArray(parsed.entries) || !parsed.entries.length) return null;
    return { ...parsed, persisted: true };
  } catch {
    return null;
  }
}

export function clearUndoSnapshot(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(UNDO_SNAPSHOT_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_UNDO_STORAGE_KEY);
  } catch {
    // No-op.
  }
}

export function hasUpdatedAtConflict(
  expectedUpdatedAt: string | null | undefined,
  currentUpdatedAt: string | null | undefined,
): boolean {
  if (!expectedUpdatedAt || !currentUpdatedAt) return false;
  return expectedUpdatedAt !== currentUpdatedAt;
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
