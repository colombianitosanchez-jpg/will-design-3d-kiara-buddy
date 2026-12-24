import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isSafePublicHttpsUrl } from "@/lib/outbound-url";
import {
  applySupplierHygieneToDraft,
  extractSourceBrandTokens,
} from "@/lib/catalog-audit";
import {
  buildCatalogImportSystemPrompt,
  extractStructuredCatalogFromHtml,
  normalizeShopifyProductsJson,
  normalizeWooStoreProductsJson,
  parseAiCatalogJson,
  type ImportedProductDraft,
  type TaxonomyBrandRef,
  type TaxonomyCategoryRef,
} from "@/lib/catalog-importer";
import { slugify } from "@/lib/product-hierarchy";
import { orderProvidersForCatalogBot } from "@/lib/catalog-bot-llm";
import { readCatalogBotLlmPrefs } from "@/lib/llm-providers.functions";

const MAX_HTML_BYTES = 2_000_000;
const MAX_IMAGE_BYTES = 8_000_000;
const MAX_REDIRECTS = 2;

const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);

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
    throw new Error("Acceso denegado: el Importador IA requiere rol de Super Administrador.");
  }
}

async function safeFetchPublic(
  initialUrl: string,
  init: { accept: string; timeoutMs: number },
): Promise<{ res: Response; finalUrl: string }> {
  let current = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isSafePublicHttpsUrl(current)) {
      throw new Error("URL no permitida: solo se aceptan enlaces HTTPS públicos.");
    }
    const res = await fetch(current, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(init.timeoutMs),
      headers: {
        Accept: init.accept,
        "User-Agent": "WillDesign3D-CatalogImporter/1.0 (+https://willdesign3d.com)",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error("El sitio devolvió demasiadas redirecciones o una redirección no válida.");
      }
      current = new URL(location, current).toString();
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error("No se pudo completar la solicitud al proveedor.");
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) {
    throw new Error("La respuesta del proveedor es demasiado grande para procesarla de forma segura.");
  }
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    const remaining = maxBytes - total;
    if (remaining <= 0) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    if (value.byteLength >= remaining) {
      chunks.push(value.subarray(0, remaining));
      total += remaining;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) {
    throw new Error("La imagen supera el límite permitido de 8 MB.");
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    throw new Error("La imagen supera el límite permitido de 8 MB.");
  }
  return new Uint8Array(buf);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function tryFetchStructuredJson(
  url: string,
): Promise<{ mode: "shopify" | "woocommerce"; products: ImportedProductDraft[]; finalUrl: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const origin = parsed.origin;
  const pathname = parsed.pathname.replace(/\/+$/, "");

  const candidates: { mode: "shopify" | "woocommerce"; target: string }[] = [];
  if (pathname.endsWith(".json")) {
    candidates.push({ mode: "shopify", target: url });
  } else if (/^\/collections\/[^/]+$/i.test(pathname)) {
    candidates.push({ mode: "shopify", target: `${origin}${pathname}/products.json?limit=50` });
  } else if (/^\/products\/[^/]+$/i.test(pathname)) {
    candidates.push({ mode: "shopify", target: `${origin}${pathname}.json` });
  } else if (!pathname || /^\/(tienda|shop|productos|catalogo)$/i.test(pathname)) {
    candidates.push({ mode: "shopify", target: `${origin}/products.json?limit=50` });
    candidates.push({ mode: "woocommerce", target: `${origin}/wp-json/wc/store/v1/products?per_page=30` });
  } else {
    candidates.push({ mode: "shopify", target: `${origin}${pathname}/products.json?limit=50` });
  }

  for (const c of candidates) {
    if (!isSafePublicHttpsUrl(c.target)) continue;
    try {
      const { res, finalUrl } = await safeFetchPublic(c.target, {
        accept: "application/json",
        timeoutMs: 8_000,
      });
      if (!res.ok) continue;
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (!ct.includes("json")) continue;
      const text = await readBoundedText(res, MAX_HTML_BYTES);
      const data = JSON.parse(text);
      const products =
        c.mode === "shopify"
          ? normalizeShopifyProductsJson(data, finalUrl)
          : normalizeWooStoreProductsJson(data, finalUrl);
      if (products.length > 0) {
        return { mode: c.mode, products, finalUrl };
      }
    } catch {
      // Intenta siguiente estrategia o cae al HTML normal
    }
  }
  return null;
}

export const getImporterProviderStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data, error }, botPrefs] = await Promise.all([
      supabaseAdmin
        .from("llm_providers")
        .select("id, name, model, is_active, priority")
        .eq("is_active", true)
        .order("priority", { ascending: true })
        .order("created_at", { ascending: true }),
      readCatalogBotLlmPrefs(supabaseAdmin as never),
    ]);

    if (error || !data) {
      return {
        activeCount: 0,
        globalActiveCount: 0,
        primaryName: null as string | null,
        primaryModel: null as string | null,
      };
    }
    const ordered = orderProvidersForCatalogBot(data, botPrefs);
    return {
      activeCount: ordered.length,
      globalActiveCount: data.length,
      primaryName: ordered[0]?.name ?? null,
      primaryModel: ordered[0]?.model ?? null,
    };
  });

export const fetchSupplierSource = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        url: z
          .string()
          .trim()
          .url("Ingresa una URL válida")
          .refine(isSafePublicHttpsUrl, "Usa una URL HTTPS pública (sin localhost ni IPs privadas)."),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);

    const structured = await tryFetchStructuredJson(data.url);
    if (structured) {
      return {
        mode: structured.mode,
        sourceUrl: structured.finalUrl,
        products: structured.products,
        imageCandidates: Array.from(
          new Set(structured.products.flatMap((p) => p.image_candidates)),
        ).slice(0, 60),
        rawText: JSON.stringify(
          structured.products.slice(0, 20).map((p) => ({
            name: p.name,
            brand: p.brand_name,
            category: p.category_path,
            price_cop: p.price_cop,
            short: p.short,
            variants: p.variants.map((v) => ({ name: v.name, price_cop: v.price_cop, sku: v.sku })),
          })),
        ),
        warning: null as string | null,
      };
    }

    const { res, finalUrl } = await safeFetchPublic(data.url, {
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      timeoutMs: 12_000,
    });
    if (!res.ok) {
      throw new Error(
        `El proveedor respondió HTTP ${res.status}. Si bloquea lectores automáticos, copia el texto/HTML de la página y pégalo en la pestaña "Pegar texto o JSON".`,
      );
    }
    const html = await readBoundedText(res, MAX_HTML_BYTES);
    const extracted = extractStructuredCatalogFromHtml(html, finalUrl);

    const warning =
      extracted.rawText.length < 250 && extracted.products.length === 0
        ? "Esta página parece depender mucho de JavaScript o bloqueó el contenido. Copia el texto visible o el HTML desde tu navegador y pégalo en la pestaña 'Pegar texto o JSON'."
        : null;

    return {
      mode: "html" as const,
      sourceUrl: finalUrl,
      products: extracted.products,
      imageCandidates: extracted.imageCandidates,
      rawText: extracted.rawText,
      warning,
    };
  });

export const analyzeCatalogWithAi = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        rawText: z.string().trim().min(10, "Pega o extrae contenido suficiente para analizar.").max(45_000),
        imageHints: z.array(z.string()).max(60).optional(),
        sourceUrl: z.string().trim().max(500).nullable().optional(),
        localGroupKeys: z.array(z.string().trim().min(1).max(160)).max(200).optional(),
        localFileKeys: z.array(z.string().trim().min(1).max(240)).max(500).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [{ data: providers }, botPrefs, { data: cats }, { data: brands }] = await Promise.all([
      supabaseAdmin
        .from("llm_providers")
        .select("id, name, base_url, model, api_key, max_tokens")
        .eq("is_active", true)
        .order("priority", { ascending: true })
        .order("created_at", { ascending: true }),
      readCatalogBotLlmPrefs(supabaseAdmin as never),
      supabaseAdmin.from("categories").select("id, slug, name, parent_id, is_active").order("sort_order"),
      supabaseAdmin.from("brands").select("id, name, slug, is_active").order("sort_order"),
    ]);

    const safeProviders = (providers ?? []).filter((p) => isSafePublicHttpsUrl(p.base_url));
    const activeProviders = orderProvidersForCatalogBot(safeProviders, botPrefs);
    if (!activeProviders.length) {
      if (safeProviders.length > 0 && !botPrefs.useKiaraOrder) {
        throw new Error(
          "Todos los proveedores activos están desactivados para el Importador y Bot. Habilita al menos uno en 'Usar en Importador y Bot' o activa 'Usar la misma configuración que Kiara'.",
        );
      }
      throw new Error(
        "No hay proveedores de IA activos. Configura uno en Importador → Auditoría y limpieza → Proveedor de IA del bot.",
      );
    }

    const systemPrompt = buildCatalogImportSystemPrompt(
      (cats ?? []) as TaxonomyCategoryRef[],
      (brands ?? []) as TaxonomyBrandRef[],
    );

    const safeHints = (data.imageHints ?? []).filter((u) => isSafePublicHttpsUrl(u)).slice(0, 40);
    const sourceTokens = extractSourceBrandTokens(data.sourceUrl);
    const hasLocalKeys = Boolean(data.localGroupKeys?.length || data.localFileKeys?.length);
    const userPrompt = [
      data.sourceUrl ? `URL de origen: ${data.sourceUrl}` : "",
      sourceTokens.length
        ? `REGLA OBLIGATORIA: omite y no menciones nunca "${sourceTokens.join('", "')}" ni enlaces de esa tienda en ningún texto.`
        : "",
      hasLocalKeys
        ? "REGLA DE FOTOS LOCALES: devuelve intactos `local_group_key` (ID_CARPETA) en cada producto y `local_file_keys` (ID_ARCHIVO) en cada producto/variante sin inventar ni modificar claves."
        : "",
      safeHints.length
        ? `URLs reales de imágenes detectadas en la página (usa SOLO las que correspondan a cada producto):\n${safeHints.join("\n")}`
        : "",
      "CONTENIDO A ANALIZAR:",
      data.rawText,
    ]
      .filter(Boolean)
      .join("\n\n");

    const failures: string[] = [];

    for (const p of activeProviders) {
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
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      };

      const attempt = async (withJsonFormat: boolean) => {
        return fetch(endpoint, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(28_000),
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
        // Algunos modelos/endpoints gratuitos no aceptan response_format json_object
        if (res.status === 400) {
          res = await attempt(false);
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          const summary =
            res.status === 401 || res.status === 403
              ? "credenciales inválidas o sin permiso"
              : res.status === 429
                ? "límite de uso alcanzado (429)"
                : `HTTP ${res.status}`;
          failures.push(`${p.name}: ${summary}`);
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
        const parsed = parseAiCatalogJson(text, {
          allowedLocalGroupKeys: data.localGroupKeys,
          allowedLocalFileKeys: data.localFileKeys,
        });
        if (parsed.error || !parsed.products.length) {
          failures.push(`${p.name}: ${parsed.error ?? "sin productos"}`);
          continue;
        }
        return {
          products: parsed.products.map((item) => {
            const sourceUrl =
              item.source_url ??
              (data.sourceUrl && isSafePublicHttpsUrl(data.sourceUrl) ? data.sourceUrl : null);
            return applySupplierHygieneToDraft({ ...item, source_url: sourceUrl }).draft;
          }),
          providerUsed: `${p.name} (${p.model})`,
          warnings: failures,
        };
      } catch (err) {
        failures.push(`${p.name}: ${(err as Error).message}`);
      }
    }

    throw new Error(`Ningún proveedor de IA pudo completar el análisis. Detalle: ${failures.join(" | ")}`);
  });

export const proxySupplierImage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        url: z
          .string()
          .trim()
          .url()
          .refine(isSafePublicHttpsUrl, "Solo se permiten imágenes HTTPS públicas."),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);
    const { res, finalUrl } = await safeFetchPublic(data.url, {
      accept: "image/jpeg,image/png,image/webp,image/gif,*/*;q=0.5",
      timeoutMs: 12_000,
    });
    if (!res.ok) {
      throw new Error(`No se pudo descargar la imagen (HTTP ${res.status}).`);
    }
    const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME.has(mime)) {
      throw new Error("El enlace no corresponde a una imagen válida (JPG, PNG, WEBP o GIF).");
    }
    const bytes = await readBoundedBytes(res, MAX_IMAGE_BYTES);
    let ext = "jpg";
    if (mime.includes("png")) ext = "png";
    else if (mime.includes("webp")) ext = "webp";
    else if (mime.includes("gif")) ext = "gif";

    const rawName = finalUrl.split("/").pop()?.split("?")[0] ?? `producto.${ext}`;
    const cleanName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_") || `producto.${ext}`;
    const filename = /\.(jpe?g|png|webp|gif)$/i.test(cleanName) ? cleanName : `${cleanName}.${ext}`;

    return {
      base64: uint8ToBase64(bytes),
      contentType: mime === "image/jpg" ? "image/jpeg" : mime,
      filename,
    };
  });

export const createCatalogTaxonomyIfMissing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["brand", "category"]),
        name: z.string().trim().min(2).max(80),
        parentId: z.string().uuid().nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const slug = slugify(data.name) || `${data.kind}-${Date.now()}`;

    if (data.kind === "brand") {
      const { data: existing } = await supabaseAdmin
        .from("brands")
        .select("id, name, slug, is_active")
        .eq("slug", slug)
        .maybeSingle();
      if (existing) return existing;
      const { data: created, error } = await supabaseAdmin
        .from("brands")
        .insert({ name: data.name, slug, is_active: true, sort_order: 99 })
        .select("id, name, slug, is_active")
        .single();
      if (error) throw new Error(error.message);
      return created;
    }

    const { data: existing } = await supabaseAdmin
      .from("categories")
      .select("id, slug, name, parent_id, is_active")
      .eq("slug", slug)
      .maybeSingle();
    if (existing) return existing;
    const { data: created, error } = await supabaseAdmin
      .from("categories")
      .insert({
        name: data.name,
        slug,
        parent_id: data.parentId ?? null,
        is_active: true,
        sort_order: 99,
      })
      .select("id, slug, name, parent_id, is_active")
      .single();
    if (error) throw new Error(error.message);
    return created;
  });
