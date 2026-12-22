import type { ExistingCatalogProduct } from "@/lib/catalog-importer";
import { normalizeText } from "@/lib/product-variants";

export const FOLDER_AI_BATCH_SIZE = 4;
export const MAX_TOTAL_FOLDER_FILES = 500;
export const MAX_TEXT_FILE_BYTES = 250_000;
export const MAX_SNIPPET_CHARS = 3_000;
export const MAX_SNIPPETS_PER_PRODUCT = 6;

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)$/i;
const TEXT_EXT_RE = /\.(txt|md|csv|tsv|json)$/i;
const UNSUPPORTED_DOC_RE = /\.(xlsx?|pdf|docx?|ods|zip|rar)$/i;
const IGNORED_FILE_RE = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX\/)/i;

const STOP_WORDS = new Set([
  "de", "del", "la", "las", "el", "los", "un", "una", "para", "por", "con", "sin",
  "en", "al", "y", "o", "a", "es", "son", "img", "image", "imagen", "foto", "photo",
  "product", "producto", "productos", "nuevo", "nueva", "update", "actualizacion",
  "precio", "precios", "stock", "inventario", "datos", "info", "final", "copia",
  "copy", "v1", "v2", "v3", "png", "jpg", "jpeg", "webp", "gif", "txt", "csv", "json",
]);

export type FolderTextSnippet = {
  id: string;
  sourceFile: string;
  relativePath: string;
  text: string;
  truncated: boolean;
};

export type FolderImageEntry = {
  key: string;
  filename: string;
  relativePath: string;
  file?: File;
};

export type FolderMatchCandidate = {
  productId: string;
  slug: string;
  name: string;
  variantId?: string;
  variantName?: string;
  score: number;
  reason: string;
};

export type FolderMatchStatus = "matched" | "ambiguous" | "unmatched";

export type MatchedFolderSnippet = FolderTextSnippet & {
  status: FolderMatchStatus;
  assignedProductId: string | null;
  assignedVariantId?: string | null;
  candidates: FolderMatchCandidate[];
};

export type MatchedFolderImage = FolderImageEntry & {
  status: FolderMatchStatus;
  assignedProductId: string | null;
  assignedVariantId?: string | null;
  candidates: FolderMatchCandidate[];
};

export type FolderAnalysisIndex = {
  totalFilesSeen: number;
  ignoredCount: number;
  truncatedFiles: string[];
  unsupportedFiles: string[];
  snippets: MatchedFolderSnippet[];
  images: MatchedFolderImage[];
  warnings: string[];
};

export type FolderProductBatchItem = {
  productId: string;
  snippets: { sourceFile: string; text: string }[];
};

function makeEntryKey(prefix: string, idx: number, path: string): string {
  return `${prefix}-${idx}-${path.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-40)}`;
}

function getRelativePath(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return (rel && rel.trim() ? rel : file.name).replace(/\\/g, "/");
}

function tokenize(raw: string): string[] {
  const norm = normalizeText(raw)
    .replace(/\.[a-z0-9]{2,5}$/i, " ")
    .replace(/[^a-z0-9]+/g, " ");
  const out = new Set<string>();
  for (const part of norm.split(/\s+/)) {
    if (!part || part.length < 2) continue;
    if (STOP_WORDS.has(part)) continue;
    out.add(part);
  }
  return Array.from(out);
}

/** Detecta delimitador dominante y parsea filas CSV/TSV respetando comillas. */
export function parseDelimitedText(raw: string, forceTab = false): string[][] {
  const cleaned = raw.replace(/^\uFEFF/, "");
  const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? "";
  let sep = ",";
  if (forceTab || firstLine.includes("\t")) {
    sep = "\t";
  } else {
    const semis = (firstLine.match(/;/g) ?? []).length;
    const commas = (firstLine.match(/,/g) ?? []).length;
    if (semis > commas) sep = ";";
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

/** Convierte el contenido de un archivo de texto/tabla/JSON en fragmentos legibles y acotados. */
export function extractTextSnippetsFromContent(
  relativePath: string,
  content: string,
  wasTruncated = false,
): FolderTextSnippet[] {
  const trimmed = content.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return [];
  const lower = relativePath.toLowerCase();
  const baseName = relativePath.split("/").pop() ?? relativePath;

  // CSV / TSV: cada fila con encabezados se vuelve un fragmento independiente para cruzar SKU/precio/stock.
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    const rows = parseDelimitedText(trimmed, lower.endsWith(".tsv"));
    if (rows.length >= 2) {
      const headers = rows[0].map((h, i) => h || `col_${i + 1}`);
      return rows.slice(1, 251).map((cols, idx) => {
        const pairs = headers
          .map((h, cIdx) => (cols[cIdx] ? `${h}: ${cols[cIdx]}` : ""))
          .filter(Boolean)
          .join(" | ");
        const text = pairs.slice(0, MAX_SNIPPET_CHARS);
        return {
          id: makeEntryKey("csv", idx + 2, relativePath),
          sourceFile: `${baseName} (fila ${idx + 2})`,
          relativePath,
          text,
          truncated: wasTruncated || pairs.length > MAX_SNIPPET_CHARS,
        };
      });
    }
  }

  // JSON: si es un arreglo de objetos, cada entrada es un fragmento; si es un objeto, un fragmento único.
  if (lower.endsWith(".json")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.slice(0, 200).map((item, idx) => {
          const serialized = JSON.stringify(item, null, 0);
          return {
            id: makeEntryKey("json", idx + 1, relativePath),
            sourceFile: `${baseName} (#${idx + 1})`,
            relativePath,
            text: serialized.slice(0, MAX_SNIPPET_CHARS),
            truncated: wasTruncated || serialized.length > MAX_SNIPPET_CHARS,
          };
        });
      }
      if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        const arrField = Array.isArray(obj.products)
          ? obj.products
          : Array.isArray(obj.productos)
            ? obj.productos
            : Array.isArray(obj.items)
              ? obj.items
              : null;
        if (arrField) {
          return arrField.slice(0, 200).map((item, idx) => {
            const serialized = JSON.stringify(item, null, 0);
            return {
              id: makeEntryKey("json", idx + 1, relativePath),
              sourceFile: `${baseName} (#${idx + 1})`,
              relativePath,
              text: serialized.slice(0, MAX_SNIPPET_CHARS),
              truncated: wasTruncated || serialized.length > MAX_SNIPPET_CHARS,
            };
          });
        }
      }
    } catch {
      // Si el JSON está roto o truncado, lo tratamos como texto plano.
    }
  }

  // TXT / MD: si está separado por "---" en bloques múltiples, dividimos; si no, archivo completo acotado.
  const blocks = trimmed
    .split(/\r?\n-{3,}\r?\n/)
    .map((b) => b.trim())
    .filter((b) => b.length >= 4);

  if (blocks.length > 1 && blocks.length <= 100) {
    return blocks.map((b, idx) => ({
      id: makeEntryKey("txt", idx + 1, relativePath),
      sourceFile: `${baseName} (bloque ${idx + 1})`,
      relativePath,
      text: b.slice(0, MAX_SNIPPET_CHARS),
      truncated: wasTruncated || b.length > MAX_SNIPPET_CHARS,
    }));
  }

  return [
    {
      id: makeEntryKey("txt", 1, relativePath),
      sourceFile: baseName,
      relativePath,
      text: trimmed.slice(0, MAX_SNIPPET_CHARS),
      truncated: wasTruncated || trimmed.length > MAX_SNIPPET_CHARS,
    },
  ];
}

function scoreProductAgainstText(
  product: ExistingCatalogProduct,
  hintPath: string,
  hintText: string,
): FolderMatchCandidate | null {
  const combinedNorm = normalizeText(`${hintPath} ${hintText}`);
  const pathNorm = normalizeText(hintPath);
  const pathTokens = new Set(tokenize(hintPath));
  const combinedTokens = new Set(tokenize(`${hintPath} ${hintText}`));
  const nameTokens = tokenize(product.name);
  const slugTokens = tokenize(product.slug.replace(/-/g, " "));

  let score = 0;
  const reasons: string[] = [];

  const prodSku = (product.sku ?? "").trim();
  if (prodSku.length >= 3) {
    const skuNorm = normalizeText(prodSku);
    const skuEsc = skuNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const skuRe = new RegExp(`(?<![a-z0-9])${skuEsc}(?![a-z0-9])`, "i");
    if (skuRe.test(combinedNorm)) {
      score += 120;
      reasons.push(`SKU ${prodSku}`);
    }
  }

  const slugNorm = normalizeText(product.slug);
  if (slugNorm.length >= 5 && combinedNorm.includes(slugNorm)) {
    score += 110;
    reasons.push("slug exacto");
  }

  const prodNameNorm = normalizeText(product.name);
  if (prodNameNorm.length >= 5 && combinedNorm.includes(prodNameNorm)) {
    score += 95;
    reasons.push("nombre exacto");
  }

  // Coincidencia por variantes (SKU o nombre de variante + contexto del padre)
  let bestVariant: { id: string; name: string; bonus: number; reason: string } | null = null;
  for (const v of product.variants ?? []) {
    if (v.is_active === false) continue;
    const vSku = (v.sku ?? "").trim();
    if (vSku.length >= 3) {
      const vSkuNorm = normalizeText(vSku);
      const esc = vSkuNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, "i").test(combinedNorm)) {
        bestVariant = { id: v.id, name: v.name, bonus: 115, reason: `SKU variante ${vSku}` };
        break;
      }
    }
    const vNameNorm = normalizeText(v.name ?? "");
    if (vNameNorm.length >= 3 && (pathNorm.includes(vNameNorm) || (score >= 40 && combinedNorm.includes(vNameNorm)))) {
      if (!bestVariant || 35 > bestVariant.bonus) {
        bestVariant = { id: v.id, name: v.name, bonus: 35, reason: `variante "${v.name}"` };
      }
    }
  }
  if (bestVariant && (bestVariant.bonus >= 100 || score >= 30)) {
    score += bestVariant.bonus;
    reasons.push(bestVariant.reason);
  }

  // Coincidencia por tokens distintivos del nombre/slug
  const allProdTokens = Array.from(new Set([...nameTokens, ...slugTokens]));
  if (allProdTokens.length > 0) {
    let pathHits = 0;
    let totalHits = 0;
    for (const tok of allProdTokens) {
      if (pathTokens.has(tok)) pathHits++;
      if (combinedTokens.has(tok)) totalHits++;
    }
    const ratio = totalHits / allProdTokens.length;
    if (totalHits >= 2 && ratio >= 0.5) {
      score += Math.round(ratio * 70) + (pathHits >= 2 ? 20 : 0);
      reasons.push(`${totalHits}/${allProdTokens.length} palabras`);
    } else if (pathHits >= 1 && allProdTokens.length === 1) {
      score += 55;
      reasons.push("nombre en archivo");
    }
  }

  if (score < 45) return null;

  return {
    productId: product.id,
    slug: product.slug,
    name: product.name,
    variantId: bestVariant?.id,
    variantName: bestVariant?.name,
    score,
    reason: reasons.slice(0, 2).join(" · ") || "coincidencia de texto",
  };
}

export function matchTextToProducts(
  hintPath: string,
  hintText: string,
  products: ExistingCatalogProduct[],
): {
  status: FolderMatchStatus;
  assignedProductId: string | null;
  assignedVariantId?: string | null;
  candidates: FolderMatchCandidate[];
} {
  const active = products.filter((p) => p.active && !p.absorbed_by);
  const scored: FolderMatchCandidate[] = [];
  for (const p of active) {
    const m = scoreProductAgainstText(p, hintPath, hintText);
    if (m) scored.push(m);
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 5);
  if (top.length === 0) {
    return { status: "unmatched", assignedProductId: null, candidates: [] };
  }
  const best = top[0];
  const second = top[1];
  const clearlyUnique = best.score >= 70 && (!second || best.score - second.score >= 18);
  if (clearlyUnique) {
    return {
      status: "matched",
      assignedProductId: best.productId,
      assignedVariantId: best.variantId ?? null,
      candidates: top,
    };
  }
  return {
    status: "ambiguous",
    assignedProductId: null,
    assignedVariantId: null,
    candidates: top,
  };
}

/**
 * Indexa una carpeta local seleccionada desde el navegador (`webkitdirectory` o múltiples archivos)
 * y cruza textos e imágenes contra los productos y variantes existentes.
 */
export async function indexAndMatchLocalFolder(
  files: File[],
  products: ExistingCatalogProduct[],
): Promise<FolderAnalysisIndex> {
  const truncatedFiles: string[] = [];
  const unsupportedFiles: string[] = [];
  const warnings: string[] = [];
  const rawSnippets: FolderTextSnippet[] = [];
  const rawImages: FolderImageEntry[] = [];
  let ignoredCount = 0;

  const limitedFiles = files.slice(0, MAX_TOTAL_FOLDER_FILES);
  if (files.length > MAX_TOTAL_FOLDER_FILES) {
    warnings.push(
      `Se limitó la lectura a los primeros ${MAX_TOTAL_FOLDER_FILES} archivos de ${files.length} para mantener el navegador fluido.`,
    );
  }

  for (let i = 0; i < limitedFiles.length; i++) {
    const file = limitedFiles[i];
    const rel = getRelativePath(file);
    if (IGNORED_FILE_RE.test(rel)) {
      ignoredCount++;
      continue;
    }
    if (IMAGE_EXT_RE.test(file.name)) {
      rawImages.push({
        key: makeEntryKey("img", i, rel),
        filename: file.name,
        relativePath: rel,
        file,
      });
      continue;
    }
    if (TEXT_EXT_RE.test(file.name)) {
      let wasTruncated = false;
      let blob: Blob = file;
      if (file.size > MAX_TEXT_FILE_BYTES) {
        blob = file.slice(0, MAX_TEXT_FILE_BYTES);
        wasTruncated = true;
        truncatedFiles.push(rel);
      }
      const content = await blob.text();
      rawSnippets.push(...extractTextSnippetsFromContent(rel, content, wasTruncated));
      continue;
    }
    if (UNSUPPORTED_DOC_RE.test(file.name)) {
      unsupportedFiles.push(rel);
      continue;
    }
    ignoredCount++;
  }

  if (unsupportedFiles.length > 0) {
    warnings.push(
      `${unsupportedFiles.length} archivo(s) no compatible(s) (ej. Excel/PDF/Word). Expórtalos a CSV o TXT si quieres procesarlos.`,
    );
  }
  if (truncatedFiles.length > 0) {
    warnings.push(
      `${truncatedFiles.length} archivo(s) de texto superaron ${Math.round(MAX_TEXT_FILE_BYTES / 1000)} KB y se leyeron parcialmente.`,
    );
  }

  const snippets: MatchedFolderSnippet[] = rawSnippets.map((sn) => {
    const m = matchTextToProducts(sn.relativePath, sn.text, products);
    return {
      ...sn,
      status: m.status,
      assignedProductId: m.assignedProductId,
      assignedVariantId: m.assignedVariantId,
      candidates: m.candidates,
    };
  });

  const images: MatchedFolderImage[] = rawImages.map((img) => {
    const m = matchTextToProducts(img.relativePath, img.filename, products);
    return {
      ...img,
      status: m.status,
      assignedProductId: m.assignedProductId,
      assignedVariantId: m.assignedVariantId,
      candidates: m.candidates,
    };
  });

  return {
    totalFilesSeen: files.length,
    ignoredCount,
    truncatedFiles,
    unsupportedFiles,
    snippets,
    images,
    warnings,
  };
}

/** Agrupa fragmentos asignados por producto en lotes acotados para llamar a la IA de forma segura. */
export function buildFolderAiBatches(
  snippets: MatchedFolderSnippet[],
  batchSize = FOLDER_AI_BATCH_SIZE,
): FolderProductBatchItem[][] {
  const byProduct = new Map<string, { sourceFile: string; text: string }[]>();
  for (const sn of snippets) {
    if (!sn.assignedProductId) continue;
    const list = byProduct.get(sn.assignedProductId) ?? [];
    if (list.length < MAX_SNIPPETS_PER_PRODUCT) {
      list.push({ sourceFile: sn.sourceFile, text: sn.text.slice(0, MAX_SNIPPET_CHARS) });
    }
    byProduct.set(sn.assignedProductId, list);
  }

  const all: FolderProductBatchItem[] = Array.from(byProduct.entries()).map(
    ([productId, list]) => ({
      productId,
      snippets: list,
    }),
  );

  const size = Math.max(1, Math.min(FOLDER_AI_BATCH_SIZE, batchSize));
  const batches: FolderProductBatchItem[][] = [];
  for (let i = 0; i < all.length; i += size) {
    batches.push(all.slice(i, i + size));
  }
  return batches;
}
