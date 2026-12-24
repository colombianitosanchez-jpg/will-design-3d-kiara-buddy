import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileJson,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CatalogAuditPanel } from "@/components/CatalogAuditPanel";
import { QuickBuyButtonsControl } from "@/components/QuickBuyButtonsControl";
import {
  DEFAULT_QUICK_BUY_SELECTION,
  type QuickBuySelection,
} from "@/lib/product-buttons";
import { compressForWhatsapp } from "@/lib/whatsapp-image";
import { parseVariants } from "@/lib/product-variants";
import {
  buildCatalogImportSystemPrompt,
  buildCategoryPathLabel,
  buildImportPreview,
  buildSafeProductPayload,
  CATALOG_IMPORT_JSON_SCHEMA,
  groupLocalFolderFiles,
  parseAiCatalogJson,
  reattachLocalFolderMedia,
  type ExistingCatalogProduct,
  type ImportAction,
  type ImportedProductDraft,
  type ImportPreviewItem,
  type TaxonomyBrandRef,
  type TaxonomyCategoryRef,
} from "@/lib/catalog-importer";
import {
  analyzeCatalogWithAi,
  createCatalogTaxonomyIfMissing,
  fetchSupplierSource,
  getImporterProviderStatus,
  proxySupplierImage,
} from "@/lib/catalog-importer.functions";

export const Route = createFileRoute("/panel/importador")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Importador IA · Panel Will Design 3D" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: CatalogImporterPage,
});

function formatCOP(n: number) {
  return n.toLocaleString("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  });
}

function base64ToFile(base64: string, contentType: string, filename: string): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: contentType });
}

async function uploadProductImage(file: File): Promise<string> {
  let prepared = file;
  if (
    prepared.type.startsWith("image/") &&
    prepared.type !== "image/gif" &&
    prepared.type !== "image/svg+xml"
  ) {
    try {
      prepared = await compressForWhatsapp(prepared);
    } catch {
      // Si el navegador no pudo recomprimir, intentamos subir el original si es válido.
    }
  }
  const path = `${crypto.randomUUID()}-${prepared.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const up = await supabase.storage.from("product-images").upload(path, prepared, {
    cacheControl: "3600",
    upsert: false,
  });
  if (up.error) throw up.error;
  const signed = await supabase.storage
    .from("product-images")
    .createSignedUrl(path, 60 * 60 * 24 * 365 * 10);
  if (signed.error) throw signed.error;
  return signed.data.signedUrl;
}

type ImportExecutionResult = {
  created: number;
  updated: number;
  skipped: number;
  imagesUploaded: number;
  errors: string[];
};

function CatalogImporterPage() {
  const { isSuperAdmin } = useAuth();
  const queryClient = useQueryClient();

  const fnStatus = useServerFn(getImporterProviderStatus);
  const fnFetchUrl = useServerFn(fetchSupplierSource);
  const fnAnalyze = useServerFn(analyzeCatalogWithAi);
  const fnProxyImage = useServerFn(proxySupplierImage);
  const fnCreateTax = useServerFn(createCatalogTaxonomyIfMissing);

  const [existingProducts, setExistingProducts] = useState<ExistingCatalogProduct[]>([]);
  const [categories, setCategories] = useState<TaxonomyCategoryRef[]>([]);
  const [brands, setBrands] = useState<TaxonomyBrandRef[]>([]);
  const [providerStatus, setProviderStatus] = useState<{
    activeCount: number;
    globalActiveCount?: number;
    primaryName: string | null;
    primaryModel: string | null;
  } | null>(null);
  const [loadingBase, setLoadingBase] = useState(true);

  const [pageTab, setPageTab] = useState<"import" | "audit">("import");
  const [sourceTab, setSourceTab] = useState("url");
  const [supplierUrl, setSupplierUrl] = useState("");
  const [pastedText, setPastedText] = useState("");
  const [extractedContext, setExtractedContext] = useState<{
    rawText: string;
    imageCandidates: string[];
    sourceUrl: string | null;
    mode: string;
  } | null>(null);

  const [localFilesByKey, setLocalFilesByKey] = useState<Record<string, File>>({});
  const [localPreviews, setLocalPreviews] = useState<Record<string, string>>({});
  const [localCompanionText, setLocalCompanionText] = useState("");
  const [localMetaFiles, setLocalMetaFiles] = useState<string[]>([]);

  const [items, setItems] = useState<ImportPreviewItem[]>([]);
  const [batchQuickBuy, setBatchQuickBuy] = useState<QuickBuySelection>(DEFAULT_QUICK_BUY_SELECTION);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [aiDialogOpen, setAiDialogOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [lastResult, setLastResult] = useState<ImportExecutionResult | null>(null);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const folderDraftsRef = useRef<ImportedProductDraft[]>([]);
  const previewUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      previewUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  async function loadCatalogBase() {
    setLoadingBase(true);
    try {
      const [prodRes, catRes, brRes, provRes] = await Promise.all([
        supabase
          .from("products")
          .select(
            "id,slug,name,price_cop,stock,sku,short,description,kiara_tip,specs,image_url,images,category_id,brand_id,featured,active,quote_only,variant_label,variants,absorbed_by,custom_buttons,allowed_payment_method_ids",
          )
          .order("sort_order", { ascending: true }),
        supabase.from("categories").select("id,slug,name,parent_id,is_active").order("sort_order"),
        supabase.from("brands").select("id,name,slug,is_active").order("sort_order"),
        isSuperAdmin
          ? fnStatus()
          : Promise.resolve({ activeCount: 0, globalActiveCount: 0, primaryName: null, primaryModel: null }),
      ]);
      if (prodRes.error) throw prodRes.error;
      const mappedProducts: ExistingCatalogProduct[] = (prodRes.data ?? []).map((row) => ({
        ...(row as unknown as ExistingCatalogProduct),
        specs: Array.isArray(row.specs) ? (row.specs as { label: string; value: string }[]) : [],
        images: Array.isArray(row.images) ? (row.images as string[]) : [],
        variants: parseVariants(row.variants),
      }));
      setExistingProducts(mappedProducts);
      setCategories((catRes.data ?? []) as TaxonomyCategoryRef[]);
      setBrands((brRes.data ?? []) as TaxonomyBrandRef[]);
      setProviderStatus(provRes);
    } catch (err) {
      toast.error("No pudimos cargar tu catálogo base", {
        description: (err as Error).message,
      });
    } finally {
      setLoadingBase(false);
    }
  }

  useEffect(() => {
    void loadCatalogBase();
  }, [isSuperAdmin]);

  function loadDraftsIntoQueue(drafts: ImportedProductDraft[]) {
    const preview = buildImportPreview(drafts, existingProducts, categories, brands).map((p) => ({
      ...p,
      quickBuy:
        p.action === "update"
          ? p.quickBuy
          : {
              whatsapp: batchQuickBuy.whatsapp,
              cart: !p.draft.quote_only && batchQuickBuy.cart,
            },
    }));
    setItems(preview);
    setLastResult(null);
    setExpandedIds(new Set(preview.slice(0, 2).map((p) => p.draft.tempId)));
  }

  function applyQuickBuyToBatch(next: QuickBuySelection) {
    setBatchQuickBuy(next);
    setItems((prev) =>
      prev.map((it) => ({
        ...it,
        quickBuy: {
          whatsapp: next.whatsapp,
          cart: !it.draft.quote_only && next.cart,
        },
      })),
    );
  }

  function registerLocalFiles(newFiles: Record<string, File>) {
    const newUrls: Record<string, string> = {};
    for (const [k, f] of Object.entries(newFiles)) {
      const objUrl = URL.createObjectURL(f);
      newUrls[k] = objUrl;
      previewUrlsRef.current.push(objUrl);
    }
    setLocalFilesByKey((prev) => ({ ...prev, ...newFiles }));
    setLocalPreviews((prev) => ({ ...prev, ...newUrls }));
  }

  async function handleReadUrl() {
    const url = supplierUrl.trim();
    if (!url) {
      toast.error("Escribe la URL del proveedor.");
      return;
    }
    setBusyStep("Leyendo página del proveedor…");
    try {
      const res = await fnFetchUrl({ data: { url } });
      setExtractedContext({
        rawText: res.rawText,
        imageCandidates: res.imageCandidates,
        sourceUrl: res.sourceUrl,
        mode: res.mode,
      });
      if (res.warning) toast.warning(res.warning);

      if (res.products.length > 0) {
        folderDraftsRef.current = [];
        loadDraftsIntoQueue(res.products);
        toast.success(
          `Se detectaron ${res.products.length} producto${res.products.length === 1 ? "" : "s"} desde ${res.mode.toUpperCase()}.`,
        );
      } else if (res.rawText.trim().length > 40) {
        toast.info(
          "Página leída. Ahora presiona 'Analizar y agrupar con IA' para estructurar los productos.",
        );
      } else {
        toast.warning("No se encontró contenido suficiente en esa URL.");
      }
    } catch (err) {
      toast.error("No se pudo leer esa página", { description: (err as Error).message });
    } finally {
      setBusyStep(null);
    }
  }

  async function handleAnalyzeRawWithAi(
    rawOverride?: string,
    hintsOverride?: string[],
    sourceUrl?: string | null,
    options?: { useLocalFolder?: boolean },
  ) {
    const text = (rawOverride ?? extractedContext?.rawText ?? pastedText).trim();
    if (text.length < 10) {
      toast.error("Primero lee una página o pega texto/HTML para analizar.");
      return;
    }
    const localDrafts = options?.useLocalFolder ? folderDraftsRef.current : [];
    const localGroupKeys = Array.from(
      new Set(localDrafts.map((d) => d.local_group_key).filter((k): k is string => Boolean(k))),
    ).slice(0, 200);
    const localFileKeys = Array.from(
      new Set(
        localDrafts.flatMap((d) => [
          ...(d.local_file_keys ?? []),
          ...d.variants.flatMap((v) => v.local_file_keys ?? []),
        ]),
      ),
    ).slice(0, 500);

    setBusyStep("Analizando con tu proveedor de IA gratuito…");
    try {
      const res = await fnAnalyze({
        data: {
          rawText: text.slice(0, 44_000),
          imageHints: hintsOverride ?? extractedContext?.imageCandidates ?? [],
          sourceUrl: sourceUrl ?? extractedContext?.sourceUrl ?? null,
          ...(localGroupKeys.length > 0 ? { localGroupKeys } : {}),
          ...(localFileKeys.length > 0 ? { localFileKeys } : {}),
        },
      });
      const drafts =
        localDrafts.length > 0
          ? reattachLocalFolderMedia(res.products, localDrafts)
          : res.products;
      const preservedUnmatched =
        localDrafts.length > 0 ? Math.max(0, drafts.length - res.products.length) : 0;
      loadDraftsIntoQueue(drafts);
      if (preservedUnmatched > 0) {
        toast.warning(
          `Análisis listo con ${res.providerUsed}: ${drafts.length} producto(s). Se conservaron ${preservedUnmatched} carpeta(s) con fotos sin enlazar automáticamente para revisión.`,
        );
      } else {
        toast.success(`Análisis listo con ${res.providerUsed}: ${drafts.length} producto(s).`);
      }
    } catch (err) {
      toast.error("No se pudo completar el análisis con IA", {
        description: (err as Error).message,
      });
    } finally {
      setBusyStep(null);
    }
  }

  function handleParsePastedJson() {
    const res = parseAiCatalogJson(pastedText);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    folderDraftsRef.current = [];
    loadDraftsIntoQueue(res.products);
    toast.success(`JSON válido cargado: ${res.products.length} producto(s) listos para revisar.`);
  }

  async function handleFolderSelected(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    setBusyStep("Leyendo carpeta local…");
    try {
      const entries = Array.from(fileList).map((file) => ({
        file,
        relativePath: file.webkitRelativePath || file.name,
      }));
      const summary = groupLocalFolderFiles(entries);

      // Lee archivos de apoyo (.txt, .md, .csv, .json, .tsv) directo en el navegador
      const textSnippets: string[] = [];
      for (const entry of entries) {
        if (/\.(txt|md|csv|json|tsv)$/i.test(entry.file.name) && entry.file.size <= 500_000) {
          const content = await entry.file.text();
          textSnippets.push(`--- ${entry.relativePath} ---\n${content.slice(0, 8000)}`);
        }
      }

      registerLocalFiles(summary.filesByKey);
      folderDraftsRef.current = summary.drafts;
      setLocalMetaFiles(summary.textFileNames);
      setLocalCompanionText(
        [
          "CARPETAS Y ARCHIVOS DETECTADOS (CONSERVA EXACTAMENTE ID_CARPETA Y ID_ARCHIVO):",
          ...summary.drafts.map((d) => {
            const parentKeys = (d.local_file_keys ?? []).join(", ");
            const variantLines = d.variants.map(
              (v) =>
                `  * Variante: ${v.name} | ID_ARCHIVO (local_file_keys): [${(v.local_file_keys ?? []).join(", ")}]`,
            );
            return [
              `- Producto: ${d.name} | ID_CARPETA (local_group_key): ${d.local_group_key ?? ""} | ID_ARCHIVO (local_file_keys): [${parentKeys}] (${d.local_file_keys?.length ?? 0} foto(s))`,
              ...variantLines,
            ].join("\n");
          }),
          ...textSnippets,
        ].join("\n\n"),
      );

      loadDraftsIntoQueue(summary.drafts);
      toast.success(
        `Carpeta procesada: ${summary.drafts.length} grupo(s) y ${summary.imageCount} foto(s) detectadas.`,
      );
    } catch (err) {
      toast.error("Error leyendo la carpeta", { description: (err as Error).message });
    } finally {
      setBusyStep(null);
    }
  }

  function updateItem(tempId: string, updater: (item: ImportPreviewItem) => ImportPreviewItem) {
    setItems((prev) => prev.map((it) => (it.draft.tempId === tempId ? updater(it) : it)));
  }

  function toggleExpand(tempId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tempId)) next.delete(tempId);
      else next.add(tempId);
      return next;
    });
  }

  async function handleQuickCreateTaxonomy(tempId: string, kind: "brand" | "category", name: string) {
    if (!name.trim()) return;
    try {
      const created = await fnCreateTax({ data: { kind, name: name.trim(), parentId: null } });
      if (kind === "brand") {
        const b = created as TaxonomyBrandRef;
        setBrands((prev) => (prev.some((x) => x.id === b.id) ? prev : [...prev, b]));
        updateItem(tempId, (it) => ({
          ...it,
          brandId: b.id,
          brandLabel: b.name,
          warnings: it.warnings.filter((w) => w.code !== "missing_brand"),
          updateFields: { ...it.updateFields, taxonomy: true },
        }));
        toast.success(`Marca "${b.name}" lista.`);
      } else {
        const c = created as TaxonomyCategoryRef;
        setCategories((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]));
        updateItem(tempId, (it) => ({
          ...it,
          categoryId: c.id,
          categoryLabel: c.name,
          warnings: it.warnings.filter((w) => w.code !== "missing_category"),
          updateFields: { ...it.updateFields, taxonomy: true },
        }));
        toast.success(`Categoría "${c.name}" lista.`);
      }
      void queryClient.invalidateQueries({ queryKey: [kind === "brand" ? "brands" : "categories"] });
    } catch (err) {
      toast.error(`No se pudo crear la ${kind === "brand" ? "marca" : "categoría"}`, {
        description: (err as Error).message,
      });
    }
  }

  function attachExtraLocalPhotos(tempId: string, files: FileList | null) {
    if (!files?.length) return;
    const valid = Array.from(files).filter((f) => /\.(jpe?g|png|webp|gif)$/i.test(f.name) || f.type.startsWith("image/"));
    if (!valid.length) return;
    const added: Record<string, File> = {};
    const keys: string[] = [];
    for (const f of valid) {
      const key = `extra-${crypto.randomUUID()}-${f.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      added[key] = f;
      keys.push(key);
    }
    registerLocalFiles(added);
    updateItem(tempId, (it) => ({
      ...it,
      selectedLocalFileKeys: [...it.selectedLocalFileKeys, ...keys],
      updateFields: { ...it.updateFields, images: true },
      warnings: it.warnings.filter((w) => w.code !== "missing_images"),
    }));
  }

  async function resolveAndUploadImages(
    urls: string[],
    localKeys: string[],
    uploadedLocalCache?: Map<string, string>,
  ): Promise<{ uploaded: string[]; warnings: string[] }> {
    const uploaded: string[] = [];
    const warnings: string[] = [];

    for (const key of localKeys) {
      const cached = uploadedLocalCache?.get(key);
      if (cached) {
        uploaded.push(cached);
        continue;
      }
      const f = localFilesByKey[key];
      if (!f) continue;
      const uploadedUrl = await uploadProductImage(f);
      uploadedLocalCache?.set(key, uploadedUrl);
      uploaded.push(uploadedUrl);
    }
    for (const url of urls) {
      try {
        const proxied = await fnProxyImage({ data: { url } });
        const file = base64ToFile(proxied.base64, proxied.contentType, proxied.filename);
        uploaded.push(await uploadProductImage(file));
      } catch (err) {
        warnings.push(`${url}: ${(err as Error).message}`);
      }
    }
    return { uploaded, warnings };
  }

  async function executeImport() {
    setConfirmOpen(false);
    const actionable = items.filter((it) => it.action !== "skip");
    if (!actionable.length) return;

    setApplying(true);
    setProgressPct(0);
    const result: ImportExecutionResult = {
      created: 0,
      updated: 0,
      skipped: items.length - actionable.length,
      imagesUploaded: 0,
      errors: [],
    };

    try {
      for (let i = 0; i < actionable.length; i++) {
        const item = actionable[i];
        setProgressLabel(`(${i + 1}/${actionable.length}) Procesando ${item.draft.name}…`);
        setProgressPct(Math.round((i / actionable.length) * 100));

        try {
          const shouldUploadImages = item.action === "create" || item.updateFields.images;
          let parentUploaded: string[] = [];
          const variantUploaded: Record<number, string[]> = {};

          if (shouldUploadImages) {
            const localUploadCache = new Map<string, string>();
            const pImg = await resolveAndUploadImages(
              item.selectedImageUrls,
              item.selectedLocalFileKeys,
              localUploadCache,
            );
            parentUploaded = pImg.uploaded;
            result.imagesUploaded += parentUploaded.length;
            pImg.warnings.forEach((w) => result.errors.push(`Imagen omitida en "${item.draft.name}": ${w}`));

            for (let vi = 0; vi < item.draft.variants.length; vi++) {
              const v = item.draft.variants[vi];
              if (!v.is_active) continue;
              if (!v.image_candidates.length && !(v.local_file_keys?.length ?? 0)) continue;
              const reusedCount = (v.local_file_keys ?? []).filter((k) =>
                localUploadCache.has(k),
              ).length;
              const vImg = await resolveAndUploadImages(
                v.image_candidates.slice(0, 2),
                v.local_file_keys ?? [],
                localUploadCache,
              );
              if (vImg.uploaded.length) {
                variantUploaded[vi] = vImg.uploaded;
                result.imagesUploaded += Math.max(0, vImg.uploaded.length - reusedCount);
              }
            }
          }

          const payload = buildSafeProductPayload(item, parentUploaded, variantUploaded);

          if (item.action === "update" && item.matchedProduct) {
            const { error } = await supabase
              .from("products")
              .update(payload as never)
              .eq("id", item.matchedProduct.id);
            if (error) throw error;
            result.updated++;
          } else {
            const { error } = await supabase
              .from("products")
              .insert(payload as never);
            if (error) throw error;
            result.created++;
          }
        } catch (err) {
          result.errors.push(`"${item.draft.name}": ${(err as Error).message}`);
        }
      }

      setProgressPct(100);
      setProgressLabel("¡Importación finalizada!");
      setLastResult(result);
      void queryClient.invalidateQueries({ queryKey: ["products"] });
      await loadCatalogBase();

      if (result.errors.length === 0) {
        toast.success(`Listo: ${result.created} creados y ${result.updated} actualizados.`);
      } else {
        toast.warning(
          `Completado con avisos: ${result.created} creados, ${result.updated} actualizados, ${result.errors.length} incidencia(s).`,
        );
      }
    } finally {
      setApplying(false);
    }
  }

  const stats = useMemo(() => {
    const createCount = items.filter((i) => i.action === "create").length;
    const updateCount = items.filter((i) => i.action === "update").length;
    const skipCount = items.filter((i) => i.action === "skip").length;
    const priceZeroCount = items.filter((i) => i.action !== "skip" && i.draft.price_cop <= 0).length;
    const featuredCount = items.filter((i) => i.action !== "skip" && i.draft.featured).length;
    const totalActive = createCount + updateCount;
    const featuredPct = totalActive ? Math.round((featuredCount / totalActive) * 100) : 0;
    const pendingImages = items
      .filter((i) => i.action === "create" || (i.action === "update" && i.updateFields.images))
      .reduce(
        (acc, i) =>
          acc +
          i.selectedImageUrls.length +
          i.selectedLocalFileKeys.length +
          i.draft.variants.reduce(
            (va, v) => va + v.image_candidates.length + (v.local_file_keys?.length ?? 0),
            0,
          ),
        0,
      );
    return {
      createCount,
      updateCount,
      skipCount,
      priceZeroCount,
      featuredCount,
      featuredPct,
      totalActive,
      pendingImages,
    };
  }, [items]);

  const systemPromptForStudio = useMemo(
    () => buildCatalogImportSystemPrompt(categories, brands),
    [categories, brands],
  );
  const jsonSchemaForStudio = useMemo(
    () => JSON.stringify(CATALOG_IMPORT_JSON_SCHEMA, null, 2),
    [],
  );

  function copyText(label: string, text: string) {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(`${label} copiado al portapapeles`),
      () => toast.error("No se pudo copiar automáticamente"),
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-black">
            <Wand2 className="h-7 w-7 text-[var(--brand-orange)]" />
            Importador IA de Catálogo
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Trae productos desde una URL de proveedor, una carpeta de tu computador o un JSON de Google AI Studio. Todo pasa por revisión previa antes de tocar Supabase.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => setAiDialogOpen(true)}
            className="gap-2 rounded-full"
          >
            <FileJson className="h-4 w-4" /> Prompt para Google AI Studio
          </Button>
          <Button asChild variant="outline" className="gap-2 rounded-full">
            <Link to="/panel/productos">Ver productos</Link>
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
        <Button
          type="button"
          size="sm"
          variant={pageTab === "import" ? "default" : "outline"}
          onClick={() => setPageTab("import")}
          className="gap-2 rounded-full font-bold"
        >
          <Wand2 className="h-4 w-4" /> Importar productos
        </Button>
        <Button
          type="button"
          size="sm"
          variant={pageTab === "audit" ? "default" : "outline"}
          onClick={() => setPageTab("audit")}
          className="gap-2 rounded-full font-bold"
        >
          <Search className="h-4 w-4" /> Auditoría y limpieza
        </Button>
      </div>

      {pageTab === "audit" && <CatalogAuditPanel />}

      {pageTab === "import" && (
        <>
      <div className="grid gap-3 md:grid-cols-2">
        <Card className="border-border bg-card">
          <CardContent className="flex items-start gap-3 p-4">
            <div className="rounded-xl bg-[var(--brand-orange)]/10 p-2 text-[var(--brand-orange)]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="text-xs leading-relaxed text-muted-foreground">
              <p className="font-bold text-foreground">Sin CLI ni IA con permisos peligrosos</p>
              <p className="mt-0.5">
                Los modelos gratuitos solo ordenan texto en JSON. Tu propio panel comprime las fotos para WhatsApp (≤280 KB), las sube a <code className="font-semibold text-foreground">product-images</code> y preserva IDs de variantes, botones y pagos existentes.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="flex items-center justify-between gap-3 p-4">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-[var(--brand-teal-deep)]/10 p-2 text-[var(--brand-teal-deep)]">
                <Bot className="h-5 w-5" />
              </div>
              <div className="text-xs">
                <p className="font-bold text-foreground">
                  {loadingBase
                    ? "Verificando proveedor de IA…"
                    : providerStatus && providerStatus.activeCount > 0
                      ? `IA conectada: ${providerStatus.primaryName}`
                      : "Sin proveedor de IA activo"}
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  {providerStatus && providerStatus.activeCount > 0
                    ? `${providerStatus.primaryModel} (${providerStatus.activeCount} habilitado${providerStatus.activeCount === 1 ? "" : "s"} para Importador)`
                    : providerStatus && (providerStatus.globalActiveCount ?? 0) > 0
                      ? "Todos desactivados para Importador. Habilita uno en Auditoría y limpieza."
                      : "Configura Gemini, Groq u OpenRouter gratis para análisis automático."}
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPageTab("audit")}
              className="shrink-0 rounded-full text-xs"
            >
              Configurar
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Paso 1: Fuente */}
      <Card className="rounded-3xl border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg font-black">1. Elige la fuente de productos</CardTitle>
          <CardDescription>
            Compatible al 100% con Cloudflare Workers: sin Playwright ni librerías pesadas.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs value={sourceTab} onValueChange={setSourceTab}>
            <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 bg-muted/60 p-1">
              <TabsTrigger value="url" className="gap-2">
                <Globe className="h-4 w-4" /> URL de proveedor
              </TabsTrigger>
              <TabsTrigger value="folder" className="gap-2">
                <FolderOpen className="h-4 w-4" /> Carpeta local
              </TabsTrigger>
              <TabsTrigger value="paste" className="gap-2">
                <FileJson className="h-4 w-4" /> Pegar texto / HTML / JSON
              </TabsTrigger>
            </TabsList>

            <TabsContent value="url" className="mt-4 space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={supplierUrl}
                  onChange={(e) => setSupplierUrl(e.target.value)}
                  placeholder="https://tienda-proveedor.com/collections/resinas o URL de producto"
                  className="flex-1"
                />
                <Button
                  type="button"
                  disabled={Boolean(busyStep) || loadingBase}
                  onClick={() => void handleReadUrl()}
                  className="shrink-0 gap-2 bg-[var(--brand-wine)] font-bold text-white hover:opacity-90"
                >
                  {busyStep ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}
                  Leer página
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Detecta automáticamente catálogos Shopify (<code className="font-mono">products.json</code>), WooCommerce Store API y páginas con JSON-LD/Open Graph. Si el sitio usa JavaScript pesado o bloquea lectores automáticos, copia el contenido y pégalo en la pestaña <strong>Pegar texto / HTML / JSON</strong>.
              </p>
              {extractedContext && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-muted/30 px-4 py-3 text-xs">
                  <span>
                    Origen leído ({extractedContext.mode.toUpperCase()}):{" "}
                    <strong>{extractedContext.imageCandidates.length}</strong> imagen(es) detectada(s) y{" "}
                    <strong>{extractedContext.rawText.length.toLocaleString("es-CO")}</strong> caracteres extraídos.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busyStep)}
                    onClick={() =>
                      void handleAnalyzeRawWithAi(
                        extractedContext.rawText,
                        extractedContext.imageCandidates,
                        extractedContext.sourceUrl,
                      )
                    }
                    className="gap-1.5 rounded-full bg-[var(--brand-orange)] font-bold text-white hover:opacity-90"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Analizar y agrupar con IA
                  </Button>
                </div>
              )}
            </TabsContent>

            <TabsContent value="folder" className="mt-4 space-y-4">
              <div
                onClick={() => folderInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && folderInputRef.current?.click()}
                className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border bg-muted/20 px-6 py-10 text-center transition hover:border-[var(--brand-orange)] hover:bg-[var(--brand-orange)]/5"
              >
                <FolderOpen className="h-9 w-9 text-[var(--brand-orange)]" />
                <p className="text-sm font-bold">Selecciona una carpeta de tu computador</p>
                <p className="max-w-lg text-xs text-muted-foreground">
                  Organiza subcarpetas por producto (ej. <code>Resina Elegoo Standard/Space Gray.jpg</code>, <code>Vanila.jpg</code>).
                </p>
                <p className="max-w-lg text-[11px] text-muted-foreground">
                  Archivos de texto soportados: <code>.txt</code>, <code>.md</code>, <code>.csv</code>, <code>.json</code> y <code>.tsv</code> (hasta 500 KB c/u). Al enriquecer con IA se conservan todas las fotos y variantes detectadas.
                </p>
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  {...({ webkitdirectory: "", directory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
                  onChange={(e) => {
                    void handleFolderSelected(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>

              {localMetaFiles.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Archivos de texto detectados: <strong>{localMetaFiles.join(", ")}</strong>
                </p>
              )}

              {localCompanionText && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-muted/30 px-4 py-3 text-xs">
                  <span>
                    ¿Quieres que la IA redacte descripciones, corrija nombres y cruce tus archivos de texto con tus categorías? Las fotos y variantes de tu carpeta se conservan automáticamente.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busyStep)}
                    onClick={() =>
                      void handleAnalyzeRawWithAi(localCompanionText, [], null, {
                        useLocalFolder: true,
                      })
                    }
                    className="gap-1.5 rounded-full bg-[var(--brand-orange)] font-bold text-white hover:opacity-90"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Enriquecer con IA
                  </Button>
                </div>
              )}
            </TabsContent>

            <TabsContent value="paste" className="mt-4 space-y-3">
              <Label htmlFor="imp-paste" className="text-xs font-bold">
                Pega texto/HTML de un proveedor o el JSON devuelto por Google AI Studio
              </Label>
              <Textarea
                id="imp-paste"
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
                rows={7}
                placeholder='Pega aquí texto del proveedor o un JSON con { "products": [...] }'
                className="font-mono text-xs"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={Boolean(busyStep) || !pastedText.trim()}
                  onClick={handleParsePastedJson}
                  variant="outline"
                  className="gap-2 font-bold"
                >
                  <FileJson className="h-4 w-4" /> Cargar JSON directo (sin IA)
                </Button>
                <Button
                  type="button"
                  disabled={Boolean(busyStep) || pastedText.trim().length < 10}
                  onClick={() => void handleAnalyzeRawWithAi(pastedText, [], null)}
                  className="gap-2 bg-[var(--brand-orange)] font-bold text-white hover:opacity-90"
                >
                  {busyStep ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  Analizar texto/HTML con IA
                </Button>
              </div>
            </TabsContent>
          </Tabs>

          {busyStep && (
            <div className="mt-4 flex items-center gap-2 rounded-xl bg-muted px-4 py-2.5 text-xs font-semibold">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--brand-orange)]" />
              {busyStep}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Paso 2: Bandeja de Revisión */}
      {items.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className="rounded-lg bg-emerald-500/10 px-2.5 py-1 text-emerald-700 dark:text-emerald-300">
                {stats.createCount} nuevos
              </span>
              <span className="rounded-lg bg-sky-500/10 px-2.5 py-1 text-sky-700 dark:text-sky-300">
                {stats.updateCount} actualizar
              </span>
              <span className="rounded-lg bg-muted px-2.5 py-1 text-muted-foreground">
                {stats.skipCount} omitidos
              </span>
              {stats.priceZeroCount > 0 && (
                <span className="rounded-lg bg-amber-500/15 px-2.5 py-1 text-amber-700 dark:text-amber-300">
                  {stats.priceZeroCount} en $0
                </span>
              )}
              <span
                className={`rounded-lg px-2.5 py-1 ${
                  stats.featuredPct > 20
                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    : "bg-muted text-foreground"
                }`}
              >
                {stats.featuredCount} destacados ({stats.featuredPct}%)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  folderDraftsRef.current = [];
                  setItems([]);
                  setLastResult(null);
                }}
              >
                Limpiar lote
              </Button>
              <Button
                type="button"
                disabled={applying || stats.totalActive === 0}
                onClick={() => setConfirmOpen(true)}
                className="gap-2 bg-[var(--brand-wine)] font-bold text-white hover:opacity-90"
              >
                {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                Aplicar {stats.totalActive} cambio{stats.totalActive === 1 ? "" : "s"}
              </Button>
            </div>
          </div>

          <QuickBuyButtonsControl
            value={batchQuickBuy}
            onChange={applyQuickBuyToBatch}
            title="Botones de compra para este lote"
            description="Aplica al instante a todos los productos de la revisión. En actualizaciones solo agrega el botón que falte."
            compact
            showPreview
          />

          {applying && (
            <div className="space-y-2 rounded-2xl border border-border bg-card p-4">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--brand-orange)]" />
                  {progressLabel}
                </span>
                <span>{progressPct}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-[var(--brand-orange)] transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {lastResult && (
            <Card className="border-emerald-500/40 bg-emerald-500/5">
              <CardContent className="space-y-2 p-4 text-sm">
                <div className="flex items-center gap-2 font-bold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-5 w-5" />
                  Importación completada: {lastResult.created} creados · {lastResult.updated} actualizados · {lastResult.imagesUploaded} imagen(es) subidas
                </div>
                {lastResult.errors.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-xs text-amber-800 dark:text-amber-300">
                    {lastResult.errors.slice(0, 12).map((e, idx) => (
                      <li key={idx}>{e}</li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          )}

          <div className="space-y-3">
            {items.map((item) => {
              const expanded = expandedIds.has(item.draft.tempId);
              const coverRemote = item.selectedImageUrls[0];
              const coverLocalKey = item.selectedLocalFileKeys[0];
              const coverSrc =
                (coverLocalKey ? localPreviews[coverLocalKey] : null) ??
                coverRemote ??
                item.matchedProduct?.image_url ??
                null;

              return (
                <Card
                  key={item.draft.tempId}
                  className={`rounded-2xl border transition ${
                    item.action === "skip" ? "opacity-60 border-dashed" : "border-border"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-3 p-4">
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted">
                      {coverSrc ? (
                        <img src={coverSrc} alt={item.draft.name} className="h-full w-full object-cover" />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-muted-foreground" />
                      )}
                    </div>

                    <div className="min-w-[200px] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-bold leading-tight">{item.draft.name}</h3>
                        {item.action === "update" && (
                          <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-bold text-sky-700 dark:text-sky-300">
                            Actualiza existente
                          </span>
                        )}
                        {item.draft.featured && (
                          <span className="rounded-md bg-[var(--brand-orange)]/15 px-2 py-0.5 text-[11px] font-bold text-[var(--brand-orange)]">
                            Destacado
                          </span>
                        )}
                        {item.draft.variants.length > 0 && (
                          <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                            {item.draft.variants.length} variante{item.draft.variants.length === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {item.matchedProduct ? (
                          <span>
                            {formatCOP(item.matchedProduct.price_cop)} →{" "}
                            <strong className="text-foreground">{formatCOP(item.draft.price_cop)}</strong>
                          </span>
                        ) : (
                          <strong className="text-foreground">{formatCOP(item.draft.price_cop)}</strong>
                        )}
                        {" · "}Stock: {item.draft.stock}
                        {" · "}Slug: <code className="font-mono text-[11px]">{item.uniqueSlug}</code>
                      </p>
                      {item.warnings.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {item.warnings.map((w, idx) => (
                            <span
                              key={idx}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                                w.severity === "warning"
                                  ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {w.severity === "warning" && <AlertTriangle className="h-3 w-3" />}
                              {w.message}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <select
                        value={item.action}
                        onChange={(e) => {
                          const next = e.target.value as ImportAction;
                          updateItem(item.draft.tempId, (it) => ({ ...it, action: next }));
                        }}
                        className="h-9 rounded-xl border border-input bg-background px-2.5 text-xs font-semibold"
                      >
                        <option value="create">Crear nuevo</option>
                        {item.matchedProduct && <option value="update">Actualizar</option>}
                        <option value="skip">Omitir</option>
                      </select>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => toggleExpand(item.draft.tempId)}
                        className="gap-1 rounded-xl text-xs"
                      >
                        {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        {expanded ? "Ocultar" : "Revisar"}
                      </Button>
                    </div>
                  </div>

                  {expanded && (
                    <CardContent className="space-y-5 border-t border-border bg-muted/15 pt-4">
                      {item.matchedProduct && item.action === "update" && (
                        <div className="space-y-2 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 text-xs">
                          <p className="font-bold text-sky-800 dark:text-sky-300">
                            Qué campos actualizar en “{item.matchedProduct.name}” (se conservan botones existentes, métodos de pago e IDs de variantes):
                          </p>
                          <div className="flex flex-wrap gap-x-4 gap-y-2">
                            {(
                              [
                                ["price", "Precio"],
                                ["stock", "Stock"],
                                ["short", "Resumen corto"],
                                ["description", "Descripción"],
                                ["specs", "Specs"],
                                ["taxonomy", "Categoría/Marca"],
                                ["images", "Imágenes"],
                                ["variants", "Variantes"],
                                ["featured", "Destacado"],
                                ["quoteOnly", "Solo cotización"],
                              ] as const
                            ).map(([key, label]) => (
                              <label key={key} className="flex cursor-pointer items-center gap-1.5 font-medium">
                                <input
                                  type="checkbox"
                                  checked={item.updateFields[key]}
                                  onChange={(e) =>
                                    updateItem(item.draft.tempId, (it) => ({
                                      ...it,
                                      updateFields: { ...it.updateFields, [key]: e.target.checked },
                                    }))
                                  }
                                />
                                {label}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid gap-3 md:grid-cols-3">
                        <div className="md:col-span-2">
                          <Label className="text-xs font-bold">Nombre</Label>
                          <Input
                            value={item.draft.name}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, name: e.target.value },
                              }))
                            }
                            className="mt-1"
                          />
                        </div>
                        <div>
                          <Label className="text-xs font-bold">Slug (máx. 80)</Label>
                          <Input
                            value={item.uniqueSlug}
                            disabled={item.action === "update"}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                uniqueSlug: e.target.value.slice(0, 80),
                              }))
                            }
                            className="mt-1 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <Label className="text-xs font-bold">Precio COP</Label>
                          <Input
                            type="number"
                            min={0}
                            value={item.draft.price_cop}
                            onChange={(e) => {
                              const nextPrice = Math.max(0, Math.round(Number(e.target.value) || 0));
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, price_cop: nextPrice },
                                warnings:
                                  nextPrice > 0
                                    ? it.warnings.filter((w) => w.code !== "price_zero")
                                    : it.warnings,
                              }));
                            }}
                            className="mt-1"
                          />
                        </div>
                        <div>
                          <Label className="text-xs font-bold">Stock</Label>
                          <Input
                            type="number"
                            min={0}
                            value={item.draft.stock}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, stock: Math.max(0, Math.round(Number(e.target.value) || 0)) },
                              }))
                            }
                            className="mt-1"
                          />
                        </div>
                        <div>
                          <Label className="text-xs font-bold">SKU / Referencia</Label>
                          <Input
                            value={item.draft.sku ?? ""}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, sku: e.target.value.trim() || null },
                              }))
                            }
                            className="mt-1 font-mono text-xs"
                          />
                        </div>

                        <div>
                          <Label className="text-xs font-bold">Categoría</Label>
                          <div className="mt-1 flex gap-1.5">
                            <select
                              value={item.categoryId ?? ""}
                              onChange={(e) =>
                                updateItem(item.draft.tempId, (it) => ({
                                  ...it,
                                  categoryId: e.target.value || null,
                                }))
                              }
                              className="h-9 flex-1 rounded-md border border-input bg-background px-2 text-xs"
                            >
                              <option value="">Sin asignar</option>
                              {categories.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {buildCategoryPathLabel(c.id, categories)}
                                </option>
                              ))}
                            </select>
                            {!item.categoryId && item.draft.category_path && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                title={`Crear categoría "${item.draft.category_path}"`}
                                onClick={() =>
                                  void handleQuickCreateTaxonomy(
                                    item.draft.tempId,
                                    "category",
                                    item.draft.category_path.split(/[>/›]/).at(-1)?.trim() || item.draft.category_path,
                                  )
                                }
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold">Marca</Label>
                          <div className="mt-1 flex gap-1.5">
                            <select
                              value={item.brandId ?? ""}
                              onChange={(e) =>
                                updateItem(item.draft.tempId, (it) => ({
                                  ...it,
                                  brandId: e.target.value || null,
                                }))
                              }
                              className="h-9 flex-1 rounded-md border border-input bg-background px-2 text-xs"
                            >
                              <option value="">Sin asignar</option>
                              {brands.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name}
                                </option>
                              ))}
                            </select>
                            {!item.brandId && item.draft.brand_name && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                title={`Crear marca "${item.draft.brand_name}"`}
                                onClick={() =>
                                  void handleQuickCreateTaxonomy(
                                    item.draft.tempId,
                                    "brand",
                                    item.draft.brand_name,
                                  )
                                }
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>

                        <div>
                          <Label className="text-xs font-bold">Etiqueta de variantes</Label>
                          <Input
                            value={item.draft.variant_label}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, variant_label: e.target.value },
                              }))
                            }
                            placeholder="Color / Peso / Presentación"
                            className="mt-1"
                          />
                        </div>
                      </div>

                      <div className="grid gap-3 md:grid-cols-2">
                        <div>
                          <Label className="text-xs font-bold">Resumen corto (tarjetas y vista rápida)</Label>
                          <Textarea
                            value={item.draft.short}
                            rows={2}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, short: e.target.value },
                              }))
                            }
                            className="mt-1 text-xs"
                          />
                        </div>
                        <div>
                          <Label className="text-xs font-bold">Tip de Kiara (opcional)</Label>
                          <Textarea
                            value={item.draft.kiara_tip}
                            rows={2}
                            onChange={(e) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, kiara_tip: e.target.value },
                              }))
                            }
                            className="mt-1 text-xs"
                          />
                        </div>
                      </div>

                      <div>
                        <Label className="text-xs font-bold">Descripción completa (HTML seguro)</Label>
                        <Textarea
                          value={item.draft.description}
                          rows={3}
                          onChange={(e) =>
                            updateItem(item.draft.tempId, (it) => ({
                              ...it,
                              draft: { ...it.draft, description: e.target.value },
                            }))
                          }
                          className="mt-1 font-mono text-xs"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-6 rounded-xl border border-border bg-background p-3 text-xs">
                        <label className="flex items-center gap-2 font-semibold">
                          <Switch
                            checked={item.active}
                            onCheckedChange={(v) =>
                              updateItem(item.draft.tempId, (it) => ({ ...it, active: v }))
                            }
                          />
                          Publicar activo
                        </label>
                        <label className="flex items-center gap-2 font-semibold">
                          <Switch
                            checked={item.draft.featured}
                            onCheckedChange={(v) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, featured: v },
                              }))
                            }
                          />
                          Destacado en Home
                        </label>
                        <label className="flex items-center gap-2 font-semibold">
                          <Switch
                            checked={item.draft.quote_only}
                            onCheckedChange={(v) =>
                              updateItem(item.draft.tempId, (it) => ({
                                ...it,
                                draft: { ...it.draft, quote_only: v },
                                quickBuy: v ? { ...it.quickBuy, cart: false } : it.quickBuy,
                              }))
                            }
                          />
                          Solo cotización / Preventa
                        </label>
                        {item.draft.featured_reason && (
                          <span className="text-muted-foreground">
                            Motivo sugerido: {item.draft.featured_reason}
                          </span>
                        )}
                      </div>

                      <QuickBuyButtonsControl
                        value={item.quickBuy}
                        quoteOnly={item.draft.quote_only}
                        compact
                        showPreview={false}
                        title="Botones de compra en este producto"
                        description="Solo agrega el botón que falte; no borra otros botones personalizados."
                        onChange={(next) =>
                          updateItem(item.draft.tempId, (it) => ({
                            ...it,
                            quickBuy: next,
                          }))
                        }
                      />

                      {/* Galería e imágenes a comprimir y subir */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Label className="text-xs font-bold">
                            Imágenes a comprimir (≤280 KB) y subir a Supabase Storage
                          </Label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-semibold hover:bg-muted">
                            <Plus className="h-3.5 w-3.5" /> Añadir foto local
                            <input
                              type="file"
                              accept="image/*"
                              multiple
                              className="hidden"
                              onChange={(e) => {
                                attachExtraLocalPhotos(item.draft.tempId, e.target.files);
                                e.target.value = "";
                              }}
                            />
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {item.selectedLocalFileKeys.map((key, idx) => (
                            <div
                              key={key}
                              className="group relative h-20 w-20 overflow-hidden rounded-xl border border-border bg-background"
                            >
                              <img src={localPreviews[key]} alt="" className="h-full w-full object-cover" />
                              <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[9px] font-bold text-white">
                                {idx === 0 ? "Portada" : "Local"}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  updateItem(item.draft.tempId, (it) => ({
                                    ...it,
                                    selectedLocalFileKeys: it.selectedLocalFileKeys.filter((k) => k !== key),
                                  }))
                                }
                                className="absolute right-1 top-1 rounded-full bg-black/70 p-0.5 text-white hover:bg-destructive"
                                aria-label="Quitar imagen local"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                          {item.selectedImageUrls.map((url, idx) => (
                            <div
                              key={url}
                              className="group relative h-20 w-20 overflow-hidden rounded-xl border border-border bg-background"
                            >
                              <img src={url} alt="" className="h-full w-full object-cover" />
                              {idx === 0 && item.selectedLocalFileKeys.length === 0 && (
                                <span className="absolute left-1 top-1 rounded bg-[var(--brand-orange)] px-1 text-[9px] font-bold text-white">
                                  Portada
                                </span>
                              )}
                              {idx > 0 && (
                                <button
                                  type="button"
                                  title="Usar como portada"
                                  onClick={() =>
                                    updateItem(item.draft.tempId, (it) => ({
                                      ...it,
                                      selectedImageUrls: [
                                        url,
                                        ...it.selectedImageUrls.filter((u) => u !== url),
                                      ],
                                    }))
                                  }
                                  className="absolute bottom-1 left-1 rounded-full bg-black/70 p-0.5 text-amber-300"
                                >
                                  <Star className="h-3 w-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  updateItem(item.draft.tempId, (it) => ({
                                    ...it,
                                    selectedImageUrls: it.selectedImageUrls.filter((u) => u !== url),
                                  }))
                                }
                                className="absolute right-1 top-1 rounded-full bg-black/70 p-0.5 text-white hover:bg-destructive"
                                aria-label="Quitar imagen remota"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                          {item.selectedImageUrls.length === 0 && item.selectedLocalFileKeys.length === 0 && (
                            <p className="text-xs text-muted-foreground">Sin imágenes seleccionadas para subir.</p>
                          )}
                        </div>
                      </div>

                      {/* Variantes */}
                      {item.draft.variants.length > 0 && (
                        <div className="space-y-2">
                          <Label className="text-xs font-bold">
                            Variantes agrupadas ({item.draft.variants.length})
                          </Label>
                          <div className="overflow-x-auto rounded-xl border border-border bg-background">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-muted/50 text-[11px] uppercase text-muted-foreground">
                                <tr>
                                  <th className="px-3 py-2">Activa</th>
                                  <th className="px-3 py-2">Nombre</th>
                                  <th className="px-3 py-2">Precio</th>
                                  <th className="px-3 py-2">Stock</th>
                                  <th className="px-3 py-2">Vinculación</th>
                                </tr>
                              </thead>
                              <tbody>
                                {item.draft.variants.map((v, vi) => {
                                  const matchInfo = item.variantMatches[vi];
                                  return (
                                    <tr key={vi} className="border-t border-border">
                                      <td className="px-3 py-2">
                                        <input
                                          type="checkbox"
                                          checked={v.is_active}
                                          onChange={(e) =>
                                            updateItem(item.draft.tempId, (it) => {
                                              const nextVars = [...it.draft.variants];
                                              nextVars[vi] = { ...nextVars[vi], is_active: e.target.checked };
                                              return { ...it, draft: { ...it.draft, variants: nextVars } };
                                            })
                                          }
                                        />
                                      </td>
                                      <td className="px-3 py-2">
                                        <Input
                                          value={v.name}
                                          onChange={(e) =>
                                            updateItem(item.draft.tempId, (it) => {
                                              const nextVars = [...it.draft.variants];
                                              nextVars[vi] = { ...nextVars[vi], name: e.target.value };
                                              return { ...it, draft: { ...it.draft, variants: nextVars } };
                                            })
                                          }
                                          className="h-8 text-xs"
                                        />
                                      </td>
                                      <td className="px-3 py-2 w-28">
                                        <Input
                                          type="number"
                                          value={v.price_cop ?? ""}
                                          placeholder="Hereda"
                                          onChange={(e) =>
                                            updateItem(item.draft.tempId, (it) => {
                                              const nextVars = [...it.draft.variants];
                                              nextVars[vi] = {
                                                ...nextVars[vi],
                                                price_cop: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value) || 0)),
                                              };
                                              return { ...it, draft: { ...it.draft, variants: nextVars } };
                                            })
                                          }
                                          className="h-8 text-xs"
                                        />
                                      </td>
                                      <td className="px-3 py-2 w-24">
                                        <Input
                                          type="number"
                                          value={v.stock ?? ""}
                                          placeholder="Hereda"
                                          onChange={(e) =>
                                            updateItem(item.draft.tempId, (it) => {
                                              const nextVars = [...it.draft.variants];
                                              nextVars[vi] = {
                                                ...nextVars[vi],
                                                stock: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value) || 0)),
                                              };
                                              return { ...it, draft: { ...it.draft, variants: nextVars } };
                                            })
                                          }
                                          className="h-8 text-xs"
                                        />
                                      </td>
                                      <td className="px-3 py-2 text-[11px] text-muted-foreground">
                                        {matchInfo?.matchedExistingId
                                          ? matchInfo.preservesCommercialConfig
                                            ? "Conserva ID + botones/pagos"
                                            : "Conserva ID existente"
                                          : "Variante nueva"}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {/* Modal con Prompt Maestro + JSON Schema real */}
      <Dialog open={aiDialogOpen} onOpenChange={setAiDialogOpen}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Prompt Maestro y JSON Schema real</DialogTitle>
            <DialogDescription>
              Ya incluye tus categorías y marcas reales de Supabase. Cópialos en Google AI Studio (Structured Outputs, temperatura 0.1) y luego pega el JSON resultante en la pestaña <strong>Pegar texto / HTML / JSON</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-bold uppercase tracking-wider">System Instructions</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText("Prompt", systemPromptForStudio)}
                  className="gap-1.5 text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> Copiar
                </Button>
              </div>
              <Textarea readOnly value={systemPromptForStudio} rows={10} className="font-mono text-xs" />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-bold uppercase tracking-wider">JSON Schema (Structured Outputs)</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText("JSON Schema", jsonSchemaForStudio)}
                  className="gap-1.5 text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> Copiar
                </Button>
              </div>
              <Textarea readOnly value={jsonSchemaForStudio} rows={10} className="font-mono text-xs" />
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        variant="default"
        title={`¿Aplicar ${stats.totalActive} cambio${stats.totalActive === 1 ? "" : "s"} en Supabase?`}
        description={`Se crearán ${stats.createCount} producto(s), se actualizarán ${stats.updateCount} existente(s) preservando botones/pagos/IDs de variantes, y se optimizarán y subirán hasta ${stats.pendingImages} imagen(es) a product-images.`}
        confirmLabel="Sí, importar ahora"
        busy={applying}
        onConfirm={() => void executeImport()}
      />
        </>
      )}
    </div>
  );
}
