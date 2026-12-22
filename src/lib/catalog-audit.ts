import type { ExistingCatalogProduct, ImportedProductDraft, ImportedSpec } from "@/lib/catalog-importer";

export const DEFAULT_SUPPLIER_BLOCKLIST = ["zuluprints", "suluprints"] as const;
export const DEFAULT_LEGACY_STORAGE_HOST = "pizulwniobctfiedefiu.supabase.co";

const GENERIC_SUBDOMAINS = new Set([
  "www",
  "shop",
  "store",
  "tienda",
  "cdn",
  "media",
  "static",
  "assets",
  "app",
  "m",
  "es",
  "en",
  "co",
]);

const GENERIC_TLDS = new Set([
  "com",
  "co",
  "net",
  "org",
  "io",
  "eu",
  "us",
  "es",
  "mx",
  "cl",
  "pe",
  "ar",
  "store",
  "shop",
  "online",
  "site",
  "info",
  "biz",
  "dev",
  "app",
]);

const MEDIA_OR_SUPPLIER_URL_RE =
  /(?:https?:\/\/[^\s"'<>()]+|www\.[^\s"'<>()]+)/gi;

const SUSPICIOUS_URL_PATTERN =
  /(\.(?:mp4|webm|mov|m4v|avi)(?:[?#][^\s"'<>)]*)?$|\/wp-content\/|bblcdn\.(?:com|eu)|zuluprints|suluprints)/i;

const MULTI_WORD_BLOCK_PHRASES_RE = /(?:wp-content\/uploads|bblcdn\.(?:com|eu))/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

/**
 * Normaliza términos/dominios ingresados por el admin separados por coma o salto de línea.
 */
export function parseSupplierTermsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const clean = normalizeToken(part);
    if (!clean || clean.length < 3 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Extrae dominio y token raíz de marca desde la URL de origen de un proveedor.
 * Ej: "https://www.zuluprints.co/producto/x" -> ["zuluprints.co", "zuluprints"].
 */
export function extractSourceBrandTokens(sourceUrl?: string | null): string[] {
  if (!sourceUrl || typeof sourceUrl !== "string") return [];
  try {
    const host = new URL(sourceUrl.trim()).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host.includes("supabase.co") || host.includes("localhost")) return [];
    const tokens = new Set<string>([host]);
    const labels = host.split(".").filter(Boolean);
    for (const label of labels) {
      if (label.length < 4) continue;
      if (GENERIC_SUBDOMAINS.has(label) || GENERIC_TLDS.has(label)) continue;
      tokens.add(label);
    }
    return Array.from(tokens);
  } catch {
    return [];
  }
}

export type CleanSupplierOptions = {
  /** Lista de marcas/dominios bloqueados (por defecto `DEFAULT_SUPPLIER_BLOCKLIST`). */
  blockedTerms?: readonly string[];
  /** URL de origen del proveedor para bloquear también su dominio automáticamente. */
  sourceUrl?: string | null;
  /** Si es `true`, borra también cualquier URL externa en texto plano (además de videos/wp-content/dominios bloqueados). */
  stripAllPlainUrls?: boolean;
  /**
   * Si es `true`, elimina etiquetas `<li>...</li>` o `<p>...</p>` que mencionen un término bloqueado.
   * Por defecto es `false` para no borrar contenido comercial sin revisión explícita.
   */
  removeBlockedLines?: boolean;
};

export type CleanSupplierResult = {
  cleaned: string;
  removedUrls: string[];
  removedLines: string[];
  remainingBrandMentions: string[];
  changed: boolean;
};

function buildBlockedTokens(options?: CleanSupplierOptions): string[] {
  const tokens = new Set<string>();
  const base = options?.blockedTerms ?? DEFAULT_SUPPLIER_BLOCKLIST;
  for (const t of base) {
    const norm = normalizeToken(t);
    if (norm.length >= 3) tokens.add(norm);
  }
  for (const t of extractSourceBrandTokens(options?.sourceUrl)) {
    if (t.length >= 3) tokens.add(t);
  }
  return Array.from(tokens);
}

function urlMatchesBlocked(url: string, blockedTokens: string[], stripAllPlainUrls: boolean): boolean {
  if (stripAllPlainUrls) return true;
  if (SUSPICIOUS_URL_PATTERN.test(url)) return true;
  const lower = url.toLowerCase();
  return blockedTokens.some((tok) => lower.includes(tok));
}

function findMentionedTokens(text: string, blockedTokens: string[]): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const tok of blockedTokens) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(tok)}(?![a-z0-9])`, "i");
    if (re.test(text) || (tok.includes(".") && text.toLowerCase().includes(tok))) {
      found.add(tok);
    }
  }
  if (MULTI_WORD_BLOCK_PHRASES_RE.test(text)) {
    const m = text.match(MULTI_WORD_BLOCK_PHRASES_RE);
    if (m?.[0]) found.add(m[0].toLowerCase());
  }
  return Array.from(found);
}

function cleanupEmptyHtmlAndSpacing(input: string, isHtml: boolean): string {
  let out = input;
  if (isHtml) {
    out = out
      .replace(/<(p|li|h2|h3|h4|blockquote)>\s*(?:&nbsp;|\u00a0|\s|<br\s*\/?>)*<\/\1>/gi, "")
      .replace(/<ul>\s*<\/ul>/gi, "")
      .replace(/<ol>\s*<\/ol>/gi, "");
  }
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n[ \t]+\n/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Limpia de forma determinística (sin depender del modelo de IA) URLs sueltas de videos/proveedores
 * y, opcionalmente, líneas `<li>`/`<p>` que contengan menciones a proveedores bloqueados.
 * Nunca inventa ni sustituye marcas a ciegas en frases comerciales.
 */
export function cleanSupplierTextAndUrls(
  raw: string | null | undefined,
  options?: CleanSupplierOptions,
): CleanSupplierResult {
  const input = raw ?? "";
  if (!input.trim()) {
    return {
      cleaned: input.trim(),
      removedUrls: [],
      removedLines: [],
      remainingBrandMentions: [],
      changed: false,
    };
  }

  const blockedTokens = buildBlockedTokens(options);
  const stripAllPlainUrls = Boolean(options?.stripAllPlainUrls);
  const removeBlockedLines = Boolean(options?.removeBlockedLines);
  const isHtml = /<\/?(?:p|li|ul|ol|h[2-4]|strong|em|br|blockquote)\b/i.test(input);

  const removedUrls: string[] = [];
  const removedLines: string[] = [];

  let next = input.replace(MEDIA_OR_SUPPLIER_URL_RE, (match) => {
    const trimmed = match.replace(/[.,;:!?]+$/, "");
    const suffix = match.slice(trimmed.length);
    if (urlMatchesBlocked(trimmed, blockedTokens, stripAllPlainUrls)) {
      removedUrls.push(trimmed);
      return suffix;
    }
    return match;
  });

  if (removeBlockedLines && blockedTokens.length > 0) {
    if (isHtml) {
      next = next.replace(/<(li|p)>([\s\S]*?)<\/\1>/gi, (full, _tag: string, inner: string) => {
        const plain = inner.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ");
        if (findMentionedTokens(plain, blockedTokens).length > 0) {
          removedLines.push(plain.replace(/\s+/g, " ").trim().slice(0, 140));
          return "";
        }
        return full;
      });
    } else {
      const lines = next.split(/\r?\n/);
      const kept = lines.filter((line) => {
        if (line.trim() && findMentionedTokens(line, blockedTokens).length > 0) {
          removedLines.push(line.trim().slice(0, 140));
          return false;
        }
        return true;
      });
      next = kept.join("\n");
    }
  }

  const cleaned = cleanupEmptyHtmlAndSpacing(next, isHtml);
  const remainingBrandMentions = findMentionedTokens(cleaned, blockedTokens);

  return {
    cleaned,
    removedUrls: Array.from(new Set(removedUrls)),
    removedLines,
    remainingBrandMentions,
    changed: cleaned !== input.trim(),
  };
}

export function cleanSupplierSpecs(
  specs: ImportedSpec[],
  options?: CleanSupplierOptions,
): {
  specs: ImportedSpec[];
  removedUrls: string[];
  remainingBrandMentions: string[];
  changed: boolean;
} {
  const removedUrls = new Set<string>();
  const mentions = new Set<string>();
  let changed = false;

  const cleanedSpecs: ImportedSpec[] = [];
  for (const spec of specs) {
    const labelRes = cleanSupplierTextAndUrls(spec.label, options);
    const valueRes = cleanSupplierTextAndUrls(spec.value, options);
    labelRes.removedUrls.forEach((u) => removedUrls.add(u));
    valueRes.removedUrls.forEach((u) => removedUrls.add(u));
    labelRes.remainingBrandMentions.forEach((m) => mentions.add(m));
    valueRes.remainingBrandMentions.forEach((m) => mentions.add(m));
    if (labelRes.changed || valueRes.changed) changed = true;
    if (!labelRes.cleaned && !valueRes.cleaned) continue;
    cleanedSpecs.push({
      label: labelRes.cleaned || spec.label.trim(),
      value: valueRes.cleaned,
    });
  }

  return {
    specs: cleanedSpecs,
    removedUrls: Array.from(removedUrls),
    remainingBrandMentions: Array.from(mentions),
    changed,
  };
}

export type DraftHygieneResult = {
  draft: ImportedProductDraft;
  removedUrls: string[];
  remainingBrandMentions: string[];
};

/**
 * Post-procesa cualquier borrador de producto (venga de IA, Shopify, WooCommerce o JSON pegado)
 * para garantizar higiene consistente sin depender del modelo de IA utilizado.
 */
export function applySupplierHygieneToDraft(
  draft: ImportedProductDraft,
  extraTerms?: readonly string[],
): DraftHygieneResult {
  const options: CleanSupplierOptions = {
    blockedTerms: extraTerms?.length
      ? Array.from(new Set([...DEFAULT_SUPPLIER_BLOCKLIST, ...extraTerms]))
      : DEFAULT_SUPPLIER_BLOCKLIST,
    sourceUrl: draft.source_url,
    stripAllPlainUrls: false,
    removeBlockedLines: false,
  };

  const removedUrls = new Set<string>();
  const mentions = new Set<string>();

  const shortRes = cleanSupplierTextAndUrls(draft.short, options);
  const descRes = cleanSupplierTextAndUrls(draft.description, options);
  const tipRes = cleanSupplierTextAndUrls(draft.kiara_tip, options);
  const specsRes = cleanSupplierSpecs(draft.specs, options);

  for (const r of [shortRes, descRes, tipRes]) {
    r.removedUrls.forEach((u) => removedUrls.add(u));
    r.remainingBrandMentions.forEach((m) => mentions.add(m));
  }
  specsRes.removedUrls.forEach((u) => removedUrls.add(u));
  specsRes.remainingBrandMentions.forEach((m) => mentions.add(m));

  const variants = draft.variants.map((v) => {
    const vShort = cleanSupplierTextAndUrls(v.short, options);
    const vDesc = cleanSupplierTextAndUrls(v.description, options);
    const vSpecs = v.specs ? cleanSupplierSpecs(v.specs, options) : null;
    vShort.removedUrls.forEach((u) => removedUrls.add(u));
    vDesc.removedUrls.forEach((u) => removedUrls.add(u));
    vShort.remainingBrandMentions.forEach((m) => mentions.add(m));
    vDesc.remainingBrandMentions.forEach((m) => mentions.add(m));
    if (vSpecs) {
      vSpecs.removedUrls.forEach((u) => removedUrls.add(u));
      vSpecs.remainingBrandMentions.forEach((m) => mentions.add(m));
    }
    return {
      ...v,
      short: v.short !== undefined ? vShort.cleaned : v.short,
      description: v.description !== undefined ? vDesc.cleaned : v.description,
      specs: vSpecs ? vSpecs.specs : v.specs,
    };
  });

  const remList = Array.from(mentions);
  const urlList = Array.from(removedUrls);

  const notes: string[] = [];
  if (draft.notes_for_review.trim()) notes.push(draft.notes_for_review.trim());
  if (urlList.length > 0 && !draft.notes_for_review.includes("URL(s) externa(s) eliminada(s)")) {
    notes.push(`Se limpiaron ${urlList.length} URL(s) externa(s) suelta(s) automáticamente.`);
  }
  if (remList.length > 0 && !draft.notes_for_review.includes("Revisar mención a proveedor")) {
    notes.push(`Revisar mención a proveedor detectada: ${remList.join(", ")}.`);
  }

  return {
    draft: {
      ...draft,
      short: shortRes.cleaned,
      description: descRes.cleaned,
      kiara_tip: tipRes.cleaned,
      specs: specsRes.specs,
      variants,
      needs_review: draft.needs_review || remList.length > 0,
      notes_for_review: notes.join(" "),
    },
    removedUrls: urlList,
    remainingBrandMentions: remList,
  };
}

export type AuditFieldName = "short" | "description" | "kiara_tip" | "specs";

export type AuditFieldChange = {
  field: AuditFieldName;
  before: string;
  after: string;
  removedUrls: string[];
  removedLines: string[];
  remainingMentions: string[];
};

export type AuditProductFinding = {
  productId: string;
  slug: string;
  name: string;
  active: boolean;
  absorbedBy: string | null;
  matchedTerms: string[];
  plainUrls: string[];
  hasLegacyImageHost: boolean;
  legacyCoverImage: boolean;
  legacyGalleryCount: number;
  variantTextHits: number;
  fieldChanges: AuditFieldChange[];
  proposedPatch: {
    short?: string;
    description?: string;
    kiara_tip?: string;
    specs?: ImportedSpec[];
  };
};

export type AuditOptions = {
  blockedTerms?: readonly string[];
  legacyStorageHost?: string;
  stripAllPlainUrls?: boolean;
  removeBlockedLines?: boolean;
};

export type LegacyBrandFinding = {
  id: string;
  name: string;
};

export type LegacySiteContentFinding = {
  key: string;
  occurrences: number;
};

export type CatalogAuditReport = {
  totalProductsScanned: number;
  textAffectedProducts: AuditProductFinding[];
  totalLooseUrls: number;
  totalBrandMentions: number;
  legacyImageProductCount: number;
  legacyCoverCount: number;
  legacyGalleryCount: number;
  legacyBrands: LegacyBrandFinding[];
  legacySiteContent: LegacySiteContentFinding[];
  blockedTerms: string[];
  legacyStorageHost: string;
};

function extractPlainUrls(text: string): string[] {
  if (!text) return [];
  const matches = text.match(MEDIA_OR_SUPPLIER_URL_RE) ?? [];
  return Array.from(new Set(matches.map((u) => u.replace(/[.,;:!?]+$/, ""))));
}

/**
 * Audita de forma solo-lectura productos, marcas y claves de `site_content`.
 * Nunca modifica URLs de imagen ni campos comerciales (precio, stock, estado, botones).
 */
export function auditCatalogProducts(
  products: ExistingCatalogProduct[],
  options?: AuditOptions & {
    brands?: { id: string; name: string; logo_url?: string | null; [k: string]: unknown }[];
    siteContent?: { key: string; value: unknown }[];
  },
): CatalogAuditReport {
  const blockedTerms = options?.blockedTerms?.length
    ? Array.from(new Set(options.blockedTerms.map(normalizeToken).filter((t) => t.length >= 3)))
    : [...DEFAULT_SUPPLIER_BLOCKLIST];
  const legacyHost = (options?.legacyStorageHost ?? DEFAULT_LEGACY_STORAGE_HOST).trim().toLowerCase();

  const cleanOpts: CleanSupplierOptions = {
    blockedTerms,
    stripAllPlainUrls: Boolean(options?.stripAllPlainUrls),
    removeBlockedLines: Boolean(options?.removeBlockedLines),
  };

  const textAffectedProducts: AuditProductFinding[] = [];
  let totalLooseUrls = 0;
  let totalBrandMentions = 0;
  let legacyImageProductCount = 0;
  let legacyCoverCount = 0;
  let legacyGalleryCount = 0;

  for (const p of products) {
    const legacyCover = Boolean(legacyHost && p.image_url?.toLowerCase().includes(legacyHost));
    const legacyGallery = legacyHost
      ? (p.images ?? []).filter((im) => typeof im === "string" && im.toLowerCase().includes(legacyHost)).length
      : 0;
    const hasLegacyImg = legacyCover || legacyGallery > 0;
    if (hasLegacyImg) legacyImageProductCount++;
    if (legacyCover) legacyCoverCount++;
    legacyGalleryCount += legacyGallery;

    const matchedTerms = new Set<string>();
    const plainUrls = new Set<string>();
    const fieldChanges: AuditFieldChange[] = [];
    const proposedPatch: AuditProductFinding["proposedPatch"] = {};

    const textFields: { name: "short" | "description" | "kiara_tip"; value: string }[] = [
      { name: "short", value: p.short ?? "" },
      { name: "description", value: p.description ?? "" },
      { name: "kiara_tip", value: p.kiara_tip ?? "" },
    ];

    for (const f of textFields) {
      const urls = extractPlainUrls(f.value);
      const hits = findMentionedTokens(f.value, blockedTerms);
      urls.forEach((u) => plainUrls.add(u));
      hits.forEach((h) => matchedTerms.add(h));

      if (urls.length > 0 || hits.length > 0) {
        const res = cleanSupplierTextAndUrls(f.value, cleanOpts);
        fieldChanges.push({
          field: f.name,
          before: f.value,
          after: res.cleaned,
          removedUrls: res.removedUrls,
          removedLines: res.removedLines,
          remainingMentions: res.remainingBrandMentions,
        });
        if (res.changed) {
          proposedPatch[f.name] = res.cleaned;
        }
      }
    }

    const specs = Array.isArray(p.specs) ? p.specs : [];
    const specsRaw = JSON.stringify(specs);
    const specUrls = extractPlainUrls(specsRaw);
    const specHits = findMentionedTokens(specsRaw, blockedTerms);
    specUrls.forEach((u) => plainUrls.add(u));
    specHits.forEach((h) => matchedTerms.add(h));
    if (specUrls.length > 0 || specHits.length > 0) {
      const sRes = cleanSupplierSpecs(specs, cleanOpts);
      fieldChanges.push({
        field: "specs",
        before: JSON.stringify(specs, null, 2),
        after: JSON.stringify(sRes.specs, null, 2),
        removedUrls: sRes.removedUrls,
        removedLines: [],
        remainingMentions: sRes.remainingBrandMentions,
      });
      if (sRes.changed) {
        proposedPatch.specs = sRes.specs;
      }
    }

    let variantTextHits = 0;
    for (const v of p.variants ?? []) {
      const vText = `${v.name ?? ""} ${v.short ?? ""} ${v.description ?? ""}`;
      const vUrls = extractPlainUrls(vText);
      const vHits = findMentionedTokens(vText, blockedTerms);
      if (vUrls.length > 0 || vHits.length > 0) {
        variantTextHits++;
        vUrls.forEach((u) => plainUrls.add(u));
        vHits.forEach((h) => matchedTerms.add(h));
      }
    }

    const nameHits = findMentionedTokens(p.name ?? "", blockedTerms);
    nameHits.forEach((h) => matchedTerms.add(h));

    if (matchedTerms.size > 0 || plainUrls.size > 0 || fieldChanges.length > 0) {
      totalLooseUrls += plainUrls.size;
      totalBrandMentions += matchedTerms.size;
      textAffectedProducts.push({
        productId: p.id,
        slug: p.slug,
        name: p.name,
        active: p.active,
        absorbedBy: p.absorbed_by,
        matchedTerms: Array.from(matchedTerms),
        plainUrls: Array.from(plainUrls),
        hasLegacyImageHost: hasLegacyImg,
        legacyCoverImage: legacyCover,
        legacyGalleryCount: legacyGallery,
        variantTextHits,
        fieldChanges,
        proposedPatch,
      });
    }
  }

  const legacyBrands: LegacyBrandFinding[] = [];
  if (legacyHost && options?.brands) {
    for (const b of options.brands) {
      if (JSON.stringify(b).toLowerCase().includes(legacyHost)) {
        legacyBrands.push({ id: b.id, name: b.name });
      }
    }
  }

  const legacySiteContent: LegacySiteContentFinding[] = [];
  if (legacyHost && options?.siteContent) {
    const hostRe = new RegExp(escapeRegExp(legacyHost), "gi");
    for (const row of options.siteContent) {
      const serialized = JSON.stringify(row.value ?? "");
      const matches = serialized.match(hostRe);
      if (matches && matches.length > 0) {
        legacySiteContent.push({ key: row.key, occurrences: matches.length });
      }
    }
  }

  return {
    totalProductsScanned: products.length,
    textAffectedProducts,
    totalLooseUrls,
    totalBrandMentions,
    legacyImageProductCount,
    legacyCoverCount,
    legacyGalleryCount,
    legacyBrands,
    legacySiteContent,
    blockedTerms,
    legacyStorageHost: legacyHost,
  };
}

/**
 * Genera una consulta SQL SELECT de solo lectura para auditar también filas ocultas por RLS.
 */
export function buildCatalogAuditSqlQuery(terms: readonly string[]): string {
  const cleanTerms = terms
    .map(normalizeToken)
    .filter((t) => /^[a-z0-9._-]+$/i.test(t) && t.length >= 3);
  const patternParts = Array.from(
    new Set([...cleanTerms, "wp-content", "bblcdn", "https?://", "www\\."]),
  );
  const regex = `(${patternParts.join("|")})`;
  return [
    "SELECT id, slug, name, active, absorbed_by",
    "FROM public.products",
    "WHERE (",
    "  COALESCE(name, '') || ' ' ||",
    "  COALESCE(short, '') || ' ' ||",
    "  COALESCE(description, '') || ' ' ||",
    "  COALESCE(kiara_tip, '') || ' ' ||",
    "  COALESCE(specs::text, '') || ' ' ||",
    "  COALESCE(variants::text, '')",
    `) ~* '${regex}'`,
    "ORDER BY active DESC, slug;",
  ].join("\n");
}
