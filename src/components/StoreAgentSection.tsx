import React, { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CheckCircle2,
  ClipboardCheck,
  FolderOpen,
  GitBranch,
  ImagePlus,
  Loader2,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AuditAccordionRow } from "@/components/AuditAccordionRow";
import {
  ButtonRepairModal,
  LocalPhotoUploadModal,
  QuickInventoryModal,
  uploadProductPhotoFile,
  type ButtonRepairSubmitPayload,
  type ButtonRepairTarget,
  type PhotoUploadSubmitPayload,
  type QuickInventoryPayload,
} from "@/components/ProductAuditModals";
import {
  buildCategoryPathLabel,
  type ExistingCatalogProduct,
} from "@/lib/catalog-importer";
import {
  buildFolderAiBatches,
  FOLDER_AI_BATCH_SIZE,
  indexAndMatchLocalFolder,
  type FolderAnalysisIndex,
} from "@/lib/messy-folder";
import {
  buildVariantToStandaloneMove,
  flattenProductIntoVariants,
  freezeVariantInheritance,
  transferVariant,
  variantToProduct,
  type ProductRecord,
} from "@/lib/product-hierarchy";
import { parseVariants, type ProductVariant } from "@/lib/product-variants";
import { parseProductButtons } from "@/lib/product-buttons";
import {
  AGENT_COMMAND_BATCH_SIZE,
  AGENT_PRODUCT_BATCH_SIZE,
  diagnoseCatalog,
  FIELD_DISPLAY_LABELS,
  hasUpdatedAtConflict,
  isCommercialProductField,
  isProposalSafeForBulkSelect,
  sanitizeEditedProposalValue,
  upsertProposals,
  type AgentBrandRef,
  type AgentCategoryRef,
  type FolderImageProposal,
  type HierarchyMoveProposal,
  type HierarchyMoveType,
  type ProductAgentProposal,
  type ProductIssueFilter,
  type ProductUndoBeforeSnapshot,
  type UndoSnapshot,
  type UndoSnapshotEntry,
} from "@/lib/store-agent";
import { runStoreAgentTask } from "@/lib/store-agent.functions";

const PAGE_SIZE = 20;

const FILTER_LABELS: Record<ProductIssueFilter, string> = {
  all: "Todos",
  missing_text: "Textos faltantes",
  missing_image: "Sin imagen",
  legacy_storage: "Storage antiguo",
  button_issues: "Botones raros",
  inventory: "Precio / Stock",
  supplier: "Proveedor",
  with_variants: "Con variantes",
};

const MOVE_ACTION_LABELS: Record<HierarchyMoveType, string> = {
  variant_to_standalone: "Separar variante en producto independiente",
  variant_to_other_product: "Mover variante a otro producto",
  product_to_variant: "Convertir producto en variante (fusión plana)",
};

const COMMAND_EXAMPLES = [
  "Completa descripciones y consejo faltantes",
  "Sube 10% a resinas en stock",
  "Revisa productos con precio o stock en 0",
  "Asigna categoría y marca faltantes",
];

type LiveHierarchyRow = ProductRecord & {
  id: string;
  slug: string;
  absorbed_by: string | null;
  updated_at: string;
  variants: ProductVariant[];
};

function mapLiveHierarchyRow(row: Record<string, unknown>): LiveHierarchyRow {
  return {
    id: String(row.id ?? ""),
    slug: String(row.slug ?? ""),
    absorbed_by: (row.absorbed_by as string | null) ?? null,
    sort_order: Number(row.sort_order ?? 0),
    name: String(row.name ?? ""),
    price_cop: Number(row.price_cop ?? 0),
    stock: Number(row.stock ?? 0),
    sku: (row.sku as string | null) ?? null,
    short: String(row.short ?? ""),
    description: String(row.description ?? ""),
    kiara_tip: String(row.kiara_tip ?? ""),
    btn_text: String(row.btn_text ?? ""),
    custom_share_text: (row.custom_share_text as string | null) ?? null,
    show_whatsapp: Boolean(row.show_whatsapp),
    hide_default_cta: Boolean(row.hide_default_cta),
    accepts_3d_file: Boolean(row.accepts_3d_file),
    quote_only: Boolean(row.quote_only),
    custom_buttons: parseProductButtons(row.custom_buttons),
    allowed_payment_method_ids: Array.isArray(row.allowed_payment_method_ids)
      ? row.allowed_payment_method_ids.filter((id): id is string => typeof id === "string")
      : [],
    category_id: (row.category_id as string | null) ?? null,
    brand_id: (row.brand_id as string | null) ?? null,
    image_url: (row.image_url as string | null) ?? null,
    images: Array.isArray(row.images)
      ? row.images.filter((u): u is string => typeof u === "string")
      : [],
    specs: Array.isArray(row.specs)
      ? (row.specs as { label: string; value: string }[])
      : [],
    featured: Boolean(row.featured),
    active: Boolean(row.active),
    variant_label: String(row.variant_label ?? "Color"),
    variants: parseVariants(row.variants),
    updated_at: String(row.updated_at ?? ""),
  };
}

export type AuditSectionKey = "scan" | "folder" | "proposals" | "cleanup";

type StoreAgentSectionProps = {
  products: ExistingCatalogProduct[];
  categories: AgentCategoryRef[];
  brands: AgentBrandRef[];
  legacyStorageHost: string;
  blockedTerms: string[];
  onRefreshStore: () => Promise<void>;
  onSaveUndo: (snap: Omit<UndoSnapshot, "persisted">) => void;
  expandedSections: ReadonlySet<AuditSectionKey>;
  onToggleSection: (key: AuditSectionKey) => void;
  onExpandSection: (key: AuditSectionKey) => void;
  cleanupRow?: ReactNode;
  additionalConfigSection?: ReactNode;
  onOpenCleanupForProduct?: (productId: string) => void;
};

type RawVariantPatchRecord = Record<string, unknown>;

function buildMergedVariantsForPatch(
  product: ExistingCatalogProduct,
  variantId: string,
  changes: Record<string, unknown>,
): RawVariantPatchRecord[] {
  const baseRaw: RawVariantPatchRecord[] = Array.isArray(product.raw_variants)
    ? product.raw_variants.map((rv) => (rv && typeof rv === "object" ? { ...(rv as RawVariantPatchRecord) } : {}))
    : product.variants.map((v) => ({ ...v }));

  let found = false;
  const next = baseRaw.map((rv) => {
    if (String(rv.id ?? "") === variantId) {
      found = true;
      return { ...rv, ...changes };
    }
    return rv;
  });
  if (!found) {
    const parsedVar = product.variants.find((v) => v.id === variantId);
    if (parsedVar) next.push({ ...parsedVar, ...changes });
  }
  return next;
}

function formatCop(value: string | number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return String(value ?? "");
  return `$${Math.round(n).toLocaleString("es-CO")}`;
}

export function StoreAgentSection({
  products,
  categories,
  brands,
  legacyStorageHost,
  blockedTerms,
  onRefreshStore,
  onSaveUndo,
  expandedSections,
  onToggleSection,
  onExpandSection,
  cleanupRow,
  additionalConfigSection,
  onOpenCleanupForProduct,
}: StoreAgentSectionProps) {
  const { isSuperAdmin } = useAuth();
  const queryClient = useQueryClient();
  const fnRunAgent = useServerFn(runStoreAgentTask);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const botInFlightRef = useRef(false);

  // Set webkitdirectory safely without TypeScript JSX typing issues.
  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, []);

  const [activeFilter, setActiveFilter] = useState<ProductIssueFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(0);
  const [stableOrderIds, setStableOrderIds] = useState<string[] | null>(null);
  const [completedSessionIds, setCompletedSessionIds] = useState<Record<string, boolean>>({});

  const [botInstruction, setBotInstruction] = useState(
    "Completa descripción corta, mejora la descripción larga si falta o es muy breve, redacta un consejo práctico y extrae especificaciones verificables sin inventar datos ni precios.",
  );
  const [commandText, setCommandText] = useState("");
  const [commandScope, setCommandScope] = useState<"catalog" | "selected">("catalog");
  const [checkedProductIds, setCheckedProductIds] = useState<Record<string, boolean>>({});
  const [lastBotSummary, setLastBotSummary] = useState<string | null>(null);
  const [lastBotWarnings, setLastBotWarnings] = useState<string[]>([]);
  const [runningBot, setRunningBot] = useState(false);
  const [botProgress, setBotProgress] = useState<string | null>(null);
  const [rejectedInfo, setRejectedInfo] = useState<{ count: number; reasons: string[] } | null>(null);

  // Carpeta en desorden
  const [folderIndex, setFolderIndex] = useState<FolderAnalysisIndex | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [folderImagePreviews, setFolderImagePreviews] = useState<Record<string, string>>({});

  // Cola unificada de propuestas (bot + carpeta texto + carpeta imágenes)
  const [proposals, setProposals] = useState<ProductAgentProposal[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [editedAfter, setEditedAfter] = useState<Record<string, string>>({});
  const [imageModes, setImageModes] = useState<Record<string, "replace_cover" | "add_gallery">>({});

  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [applying, setApplying] = useState(false);

  // Modales por producto
  const [buttonRepairTarget, setButtonRepairTarget] = useState<ButtonRepairTarget | null>(null);
  const [savingButtons, setSavingButtons] = useState(false);
  const [photoTarget, setPhotoTarget] = useState<ExistingCatalogProduct | null>(null);
  const [inventoryTarget, setInventoryTarget] = useState<ExistingCatalogProduct | null>(null);
  const [savingInventory, setSavingInventory] = useState(false);

  // Revocar ObjectURLs cuando cambie la carpeta o al desmontar.
  useEffect(() => {
    if (!folderIndex) {
      setFolderImagePreviews((prev) => {
        Object.values(prev).forEach((u) => URL.revokeObjectURL(u));
        return {};
      });
      return;
    }
    const next: Record<string, string> = {};
    for (const img of folderIndex.images) {
      if (img.file) next[img.key] = URL.createObjectURL(img.file);
    }
    setFolderImagePreviews((prev) => {
      Object.values(prev).forEach((u) => URL.revokeObjectURL(u));
      return next;
    });
    return () => {
      Object.values(next).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [folderIndex]);

  const diagnosis = useMemo(
    () =>
      diagnoseCatalog({
        products,
        blockedTerms,
        legacyStorageHost,
      }),
    [products, blockedTerms, legacyStorageHost],
  );

  const prodById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products],
  );
  const catPathById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) {
      map.set(c.id, buildCategoryPathLabel(c.id, categories) || c.name);
    }
    return map;
  }, [categories]);
  const brandNameById = useMemo(() => new Map(brands.map((b) => [b.id, b.name])), [brands]);
  const activeCategoryIds = useMemo(
    () => new Set(categories.filter((c) => c.is_active).map((c) => c.id)),
    [categories],
  );
  const activeBrandIds = useMemo(
    () => new Set(brands.filter((b) => b.is_active).map((b) => b.id)),
    [brands],
  );
  const editCtx = useMemo(
    () => ({ activeCategoryIds, activeBrandIds, blockedTerms }),
    [activeCategoryIds, activeBrandIds, blockedTerms],
  );

  // Estabilizar el orden de la lista al cambiar de filtro/búsqueda para evitar saltos de paginación.
  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = diagnosis.rows.filter((row) => {
      if (activeFilter !== "all") {
        const matchesFilter = row.issues.includes(activeFilter);
        const keptDone = Boolean(completedSessionIds[row.product.id] && stableOrderIds?.includes(row.product.id));
        if (!matchesFilter && !keptDone) return false;
      }
      if (!q) return true;
      const inParent =
        row.product.name.toLowerCase().includes(q) ||
        row.product.slug.toLowerCase().includes(q) ||
        (row.product.sku ?? "").toLowerCase().includes(q);
      const inVariant = (row.product.variants ?? []).some(
        (v) =>
          v.name.toLowerCase().includes(q) ||
          (v.sku ?? "").toLowerCase().includes(q),
      );
      return inParent || inVariant;
    });

    if (stableOrderIds) {
      const rank = new Map(stableOrderIds.map((id, i) => [id, i]));
      base.sort((a, b) => (rank.get(a.product.id) ?? 99999) - (rank.get(b.product.id) ?? 99999));
    }
    return base;
  }, [diagnosis.rows, activeFilter, searchQuery, completedSessionIds, stableOrderIds]);

  function switchFilter(next: ProductIssueFilter) {
    setActiveFilter(next);
    setPage(0);
    setStableOrderIds(diagnosis.rows.filter((r) => next === "all" || r.issues.includes(next)).map((r) => r.product.id));
  }

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filteredRows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const checkedIdsList = useMemo(
    () => Object.keys(checkedProductIds).filter((id) => checkedProductIds[id] && prodById.has(id)),
    [checkedProductIds, prodById],
  );

  // Propuestas seleccionadas y conteos exactos (campos vs productos vs fotos vs movimientos)
  const selectedProposals = useMemo(
    () => proposals.filter((p) => selectedIds[p.id]),
    [proposals, selectedIds],
  );
  const selectedStats = useMemo(() => {
    const prodSet = new Set<string>();
    const nonMoveProds = new Set<string>();
    const moveProds = new Set<string>();
    const moveSourceCounts = new Map<string, number>();
    let fieldCount = 0;
    let imageCount = 0;
    let commercialCount = 0;
    let moveCount = 0;
    let editErrorCount = 0;
    for (const p of selectedProposals) {
      prodSet.add(p.productId);
      if (p.kind === "folder_image") {
        imageCount++;
        nonMoveProds.add(p.productId);
      } else if (p.kind === "move_action") {
        moveCount++;
        moveProds.add(p.productId);
        if (p.targetProductId) moveProds.add(p.targetProductId);
        const srcKey =
          p.action === "product_to_variant"
            ? `prod:${p.productId}`
            : `var:${p.productId}:${p.variantId ?? ""}`;
        moveSourceCounts.set(srcKey, (moveSourceCounts.get(srcKey) ?? 0) + 1);
      } else {
        fieldCount++;
        nonMoveProds.add(p.productId);
        if (isCommercialProductField(p.field)) commercialCount++;
        if (editedAfter[p.id] !== undefined) {
          const check = sanitizeEditedProposalValue(p, editedAfter[p.id], editCtx);
          if (!check.ok) editErrorCount++;
        }
      }
    }
    let mixedMoveProducts = 0;
    for (const id of moveProds) {
      if (nonMoveProds.has(id)) mixedMoveProducts++;
    }
    let moveConflicts = 0;
    for (const cnt of moveSourceCounts.values()) {
      if (cnt > 1) moveConflicts++;
    }
    return {
      products: prodSet.size,
      fields: fieldCount,
      images: imageCount,
      commercial: commercialCount,
      moves: moveCount,
      mixedMoveProducts,
      moveConflicts,
      editErrorCount,
    };
  }, [selectedProposals, editedAfter, editCtx]);

  function commitIncomingProposals(incoming: ProductAgentProposal[]) {
    if (incoming.length === 0) return { added: 0, replaced: 0 };
    const merged = upsertProposals(proposals, incoming);
    setProposals(merged.next);
    if (merged.replacedOldIds.length > 0) {
      setEditedAfter((prev) => {
        const next = { ...prev };
        for (const oldId of merged.replacedOldIds) delete next[oldId];
        return next;
      });
    }
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const oldId of merged.replacedOldIds) delete next[oldId];
      for (const p of incoming) {
        next[p.id] =
          p.kind === "move_action"
            ? false
            : p.kind === "product_update" && isCommercialProductField(p.field)
              ? false
              : p.defaultSelected;
      }
      return next;
    });
    return { added: merged.added, replaced: merged.replaced };
  }

  async function runGuardedProductUpdate(
    productId: string,
    patch: Record<string, unknown>,
    expectedUpdatedAt: string | null | undefined,
  ): Promise<
    | { ok: true; updatedAt: string | null }
    | { ok: false; conflict: boolean; message: string }
  > {
    if (!expectedUpdatedAt) {
      return {
        ok: false,
        conflict: true,
        message: "no se pudo confirmar la versión actual (updated_at vacío); vuelve a escanear antes de guardar.",
      };
    }
    const { data, error } = await supabase
      .from("products")
      .update(patch as never)
      .eq("id", productId)
      .eq("updated_at", expectedUpdatedAt)
      .select("updated_at")
      .maybeSingle();
    if (error) {
      return { ok: false, conflict: false, message: error.message };
    }
    if (!data) {
      return {
        ok: false,
        conflict: true,
        message: "cambió en otro editor mientras se guardaba; vuelve a escanear antes de aplicar.",
      };
    }
    return { ok: true, updatedAt: data.updated_at ?? null };
  }

  // -------------------------------------------------------------------------
  // Acciones de Bot de texto (1 producto o lote actual hasta 5)
  // -------------------------------------------------------------------------

  async function runBotForIds(productIds: string[]) {
    if (!isSuperAdmin) {
      toast.error("Solo un Super Admin puede ejecutar el bot.");
      return;
    }
    if (botInFlightRef.current) return;
    const targetIds = productIds.slice(0, AGENT_PRODUCT_BATCH_SIZE);
    if (!targetIds.length) {
      toast.info("No hay productos con textos faltantes en esta vista.");
      return;
    }
    botInFlightRef.current = true;
    setRunningBot(true);
    setBotProgress(`Analizando ${targetIds.length} producto(s)...`);
    setLastBotSummary(null);
    setLastBotWarnings([]);
    try {
      const res = await fnRunAgent({
        data: {
          mode: "products_batch",
          instruction: botInstruction.trim(),
          productIds: targetIds,
          blockedTerms: blockedTerms.length ? blockedTerms.slice(0, 30) : undefined,
        },
      });
      if (res.summary) setLastBotSummary(res.summary);
      if (res.warnings?.length) setLastBotWarnings(res.warnings);
      if (res.rejectedCount > 0) {
        setRejectedInfo({ count: res.rejectedCount, reasons: res.rejectedReasons });
      }
      if (res.proposals.length === 0) {
        toast.info("La IA no propuso cambios nuevos para esos productos.");
        return;
      }
      const { added, replaced } = commitIncomingProposals(res.proposals);
      onExpandSection("proposals");
      toast.success(
        `${added} propuesta(s) nueva(s)${replaced ? ` · ${replaced} reemplazada(s)` : ""} (${res.providerUsed}).`,
      );
    } catch (err) {
      toast.error(`Error del bot: ${(err as Error).message}`);
    } finally {
      botInFlightRef.current = false;
      setRunningBot(false);
      setBotProgress(null);
    }
  }

  async function runNaturalCommand() {
    if (!isSuperAdmin) {
      toast.error("Solo un Super Admin puede ejecutar comandos.");
      return;
    }
    if (botInFlightRef.current) return;
    const cleanCmd = commandText.trim();
    if (cleanCmd.length < 3) {
      toast.info("Escribe una instrucción clara antes de ejecutar el comando.");
      return;
    }
    if (commandScope === "selected" && checkedIdsList.length === 0) {
      toast.info("Marca al menos un producto en la lista o cambia el alcance a 'Todo el catálogo'.");
      return;
    }

    botInFlightRef.current = true;
    setRunningBot(true);
    setBotProgress(
      commandScope === "selected"
        ? `Procesando comando en ${Math.min(checkedIdsList.length, AGENT_COMMAND_BATCH_SIZE)} producto(s)...`
        : "Analizando catálogo y preparando vista previa...",
    );
    setLastBotSummary(null);
    setLastBotWarnings([]);
    try {
      const res = await fnRunAgent({
        data: {
          mode: "command",
          scope: commandScope,
          instruction: cleanCmd,
          productIds:
            commandScope === "selected"
              ? checkedIdsList.slice(0, AGENT_COMMAND_BATCH_SIZE)
              : undefined,
          blockedTerms: blockedTerms.length ? blockedTerms.slice(0, 30) : undefined,
        },
      });
      if (res.summary) setLastBotSummary(res.summary);
      if (res.warnings?.length) setLastBotWarnings(res.warnings);
      if (res.rejectedCount > 0) {
        setRejectedInfo({ count: res.rejectedCount, reasons: res.rejectedReasons });
      }
      const moveItems = res.moveActions ?? [];
      const incoming: ProductAgentProposal[] = [...moveItems, ...res.proposals];
      if (incoming.length === 0) {
        onExpandSection("proposals");
        toast.info(res.summary || "La IA no propuso cambios para ese comando.");
        return;
      }
      const { added, replaced } = commitIncomingProposals(incoming);
      onExpandSection("proposals");
      toast.success(
        `${added} cambio(s) nuevo(s)${replaced ? ` · ${replaced} reemplazado(s)` : ""}${moveItems.length ? ` (incl. ${moveItems.length} mov.)` : ""} (${res.providerUsed}).`,
      );
    } catch (err) {
      toast.error(`Error al ejecutar comando: ${(err as Error).message}`);
    } finally {
      botInFlightRef.current = false;
      setRunningBot(false);
      setBotProgress(null);
    }
  }

  // -------------------------------------------------------------------------
  // Carpeta en desorden: lectura, asignación manual, análisis IA por lotes
  // -------------------------------------------------------------------------

  async function handleFolderFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setFolderBusy(true);
    try {
      const index = await indexAndMatchLocalFolder(Array.from(fileList), products);
      setFolderIndex(index);
      onExpandSection("folder");
      const matchedSnip = index.snippets.filter((s) => s.assignedProductId).length;
      const matchedImg = index.images.filter((i) => i.assignedProductId).length;
      const ambig =
        index.snippets.filter((s) => s.status === "ambiguous" && !s.assignedProductId).length +
        index.images.filter((i) => i.status === "ambiguous" && !i.assignedProductId).length;
      toast.success(
        `Carpeta leída: ${matchedSnip} texto(s) y ${matchedImg} imagen(es) emparejadas${ambig ? `, ${ambig} por confirmar` : ""}.`,
      );
    } catch (err) {
      toast.error(`No se pudo leer la carpeta: ${(err as Error).message}`);
    } finally {
      setFolderBusy(false);
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  }

  function assignSnippetProduct(snippetId: string, productId: string | null) {
    setFolderIndex((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        snippets: prev.snippets.map((s) =>
          s.id === snippetId
            ? {
                ...s,
                assignedProductId: productId,
                status: productId ? "matched" : s.candidates.length ? "ambiguous" : "unmatched",
              }
            : s,
        ),
      };
    });
  }

  function assignImageProduct(imageKey: string, productId: string | null) {
    setFolderIndex((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        images: prev.images.map((img) =>
          img.key === imageKey
            ? {
                ...img,
                assignedProductId: productId,
                status: productId ? "matched" : img.candidates.length ? "ambiguous" : "unmatched",
              }
            : img,
        ),
      };
    });
  }

  async function analyzeFolderWithAi() {
    if (!isSuperAdmin || !folderIndex) {
      toast.error("Solo un Super Admin puede analizar la carpeta con IA.");
      return;
    }

    // 1. Encolar fotos locales emparejadas (sin subir todavía; solo se suben al confirmar!)
    const matchedImages = folderIndex.images.filter((img) => img.assignedProductId && img.file);
    const imgProposals: FolderImageProposal[] = matchedImages
      .map((img) => {
        const prod = prodById.get(img.assignedProductId!);
        if (!prod) return null;
        const targetVar = img.assignedVariantId
          ? prod.variants.find((v) => v.id === img.assignedVariantId)
          : undefined;
        const hasExistingCover = Boolean(targetVar ? targetVar.image_url : prod.image_url);
        return {
          id: `fimg-${img.key}`,
          kind: "folder_image",
          origin: "folder",
          productId: prod.id,
          slug: prod.slug,
          name: prod.name,
          variantId: targetVar?.id,
          variantName: targetVar?.name,
          localFileKey: img.key,
          filename: img.filename,
          mode: hasExistingCover ? "add_gallery" : "replace_cover",
          reason: `Imagen emparejada desde ${img.relativePath}`,
          confidence: img.candidates[0]?.score && img.candidates[0].score >= 95 ? "alta" : "media",
          needsReview: hasExistingCover,
          defaultSelected: !hasExistingCover,
          warning: hasExistingCover
            ? "Ya tiene portada: se sugiere añadir a la galería para no reemplazarla."
            : undefined,
        } as FolderImageProposal;
      })
      .filter(Boolean) as FolderImageProposal[];

    const existingImagePropIds = new Set(
      proposals.filter((p) => p.kind === "folder_image").map((p) => p.id),
    );
    // Acumular proposals en un buffer local para aplicar upsert coherente incluso entre varios lotes.
    let pendingTray: ProductAgentProposal[] = [...proposals];
    const replacedOldIdsAll: string[] = [];
    const appliedIncoming: ProductAgentProposal[] = [];

    if (imgProposals.length > 0) {
      const mergedImgs = upsertProposals(pendingTray, imgProposals);
      pendingTray = mergedImgs.next;
      replacedOldIdsAll.push(...mergedImgs.replacedOldIds);
      appliedIncoming.push(...imgProposals);
      setImageModes((prev) => {
        const next = { ...prev };
        for (const p of imgProposals) {
          next[p.id] = next[p.id] ?? p.mode;
        }
        return next;
      });
    }

    const applyFolderSelection = (prev: Record<string, boolean>) => {
      const next = { ...prev };
      for (const oldId of replacedOldIdsAll) {
        // Preservar selección manual previa si la misma foto ya estaba en la bandeja.
        if (!existingImagePropIds.has(oldId)) delete next[oldId];
      }
      for (const p of appliedIncoming) {
        if (p.kind === "folder_image" && existingImagePropIds.has(p.id) && p.id in prev) {
          continue;
        }
        next[p.id] =
          p.kind === "product_update" && isCommercialProductField(p.field)
            ? false
            : p.defaultSelected;
      }
      return next;
    };

    // 2. Enviar fragmentos de texto en lotes acotados (máx. 4 productos por llamada)
    const batches = buildFolderAiBatches(folderIndex.snippets, FOLDER_AI_BATCH_SIZE);
    if (batches.length === 0) {
      if (imgProposals.length > 0) {
        setProposals(pendingTray);
        if (replacedOldIdsAll.length > 0) {
          setEditedAfter((prev) => {
            const next = { ...prev };
            for (const oldId of replacedOldIdsAll) delete next[oldId];
            return next;
          });
        }
        setSelectedIds(applyFolderSelection);
        onExpandSection("proposals");
        toast.success(`${imgProposals.length} imagen(es) agregadas a la bandeja de revisión.`);
      } else {
        toast.info("No hay archivos de texto vinculados a productos existentes.");
      }
      return;
    }

    setRunningBot(true);
    let addedCount = 0;
    let replacedCount = 0;
    let totalRejected = 0;
    const allReasons: string[] = [];
    const batchErrors: string[] = [];
    const folderWarnings: string[] = [];

    try {
      for (let i = 0; i < batches.length; i++) {
        setBotProgress(`Analizando carpeta: lote ${i + 1} de ${batches.length}...`);
        try {
          const res = await fnRunAgent({
            data: {
              mode: "folder_update",
              folderItems: batches[i],
              blockedTerms: blockedTerms.length ? blockedTerms.slice(0, 30) : undefined,
            },
          });
          totalRejected += res.rejectedCount;
          allReasons.push(...res.rejectedReasons);
          if (res.warnings?.length) folderWarnings.push(...res.warnings);
          if (res.proposals.length > 0) {
            const mergedBatch = upsertProposals(pendingTray, res.proposals);
            pendingTray = mergedBatch.next;
            addedCount += mergedBatch.added;
            replacedCount += mergedBatch.replaced;
            replacedOldIdsAll.push(...mergedBatch.replacedOldIds);
            appliedIncoming.push(...res.proposals);
          }
        } catch (err) {
          batchErrors.push(`Lote ${i + 1}: ${(err as Error).message}`);
        }
      }

      if (appliedIncoming.length > 0) {
        setProposals(pendingTray);
        if (replacedOldIdsAll.length > 0) {
          setEditedAfter((prev) => {
            const next = { ...prev };
            for (const oldId of replacedOldIdsAll) delete next[oldId];
            return next;
          });
        }
        setSelectedIds(applyFolderSelection);
        onExpandSection("proposals");
      }
      if (folderWarnings.length > 0) {
        setLastBotWarnings(folderWarnings.slice(0, 12));
      }
      if (totalRejected > 0) {
        setRejectedInfo({ count: totalRejected, reasons: allReasons.slice(0, 6) });
      }
      if (batchErrors.length > 0) {
        toast.warning(
          `Se añadieron ${addedCount} propuesta(s)${replacedCount ? ` (${replacedCount} reemplazada(s))` : ""} y ${imgProposals.length} foto(s). ${batchErrors.length} lote(s) fallaron: ${batchErrors[0]}`,
        );
      } else {
        toast.success(
          `Carpeta analizada: ${addedCount} nueva(s)${replacedCount ? ` · ${replacedCount} reemplazada(s)` : ""} y ${imgProposals.length} foto(s) listas para revisión.`,
        );
      }
    } finally {
      setRunningBot(false);
      setBotProgress(null);
    }
  }

  // -------------------------------------------------------------------------
  // Aplicación unificada de propuestas (con concurrencia optimista + Undo)
  // -------------------------------------------------------------------------

  async function applySelectedProposals() {
    if (!isSuperAdmin || selectedProposals.length === 0) {
      setConfirmApplyOpen(false);
      return;
    }

    setApplying(true);
    const snapshotEntries: UndoSnapshotEntry[] = [];
    const succeededIds = new Set<string>();
    const errors: string[] = [];

    try {
      // Agrupar cambios por producto para 1 lectura de concurrencia + 1 escritura por producto.
      type ProductBatchGroup = {
        product: ExistingCatalogProduct;
        textPatch: Record<string, unknown>;
        variantChanges: Map<string, Record<string, unknown>>;
        imageOps: FolderImageProposal[];
        propIds: string[];
      };
      const groups = new Map<string, ProductBatchGroup>();

      const getGroup = (product: ExistingCatalogProduct): ProductBatchGroup => {
        let g = groups.get(product.id);
        if (!g) {
          g = { product, textPatch: {}, variantChanges: new Map(), imageOps: [], propIds: [] };
          groups.set(product.id, g);
        }
        return g;
      };

      const moveQueue: HierarchyMoveProposal[] = [];

      for (const prop of selectedProposals) {
        if (prop.kind === "move_action") {
          moveQueue.push(prop);
          continue;
        }
        const product = prodById.get(prop.productId);
        if (!product || !product.active || product.absorbed_by) {
          errors.push(`${prop.slug}: producto inactivo o no encontrado.`);
          continue;
        }
        if (prop.kind === "folder_image") {
          const g = getGroup(product);
          g.imageOps.push(prop);
          g.propIds.push(prop.id);
          continue;
        }
        const rawCandidate = editedAfter[prop.id] !== undefined ? editedAfter[prop.id] : prop.after;
        const validated = sanitizeEditedProposalValue(prop, rawCandidate, editCtx);
        if (!validated.ok) {
          errors.push(validated.error);
          continue;
        }
        const g = getGroup(product);
        if (prop.variantId) {
          const vc = g.variantChanges.get(prop.variantId) ?? {};
          vc[prop.field] = validated.value;
          g.variantChanges.set(prop.variantId, vc);
        } else {
          g.textPatch[prop.field] = validated.value;
        }
        g.propIds.push(prop.id);
      }

      const folderFileMap = new Map(
        (folderIndex?.images ?? []).map((img) => [img.key, img.file]),
      );

      let appliedProducts = 0;
      let appliedFields = 0;
      let uploadedImages = 0;

      for (const g of groups.values()) {
        const { product } = g;
        // 1. Verificar updated_at actual en Supabase antes de escribir.
        const { data: liveRow, error: checkErr } = await supabase
          .from("products")
          .select("updated_at")
          .eq("id", product.id)
          .single();
        if (checkErr) {
          errors.push(`${product.name}: no se pudo verificar estado actual.`);
          continue;
        }
        if (hasUpdatedAtConflict(product.updated_at, liveRow?.updated_at)) {
          errors.push(`${product.name}: cambió en otro editor; vuelve a escanear antes de aplicar.`);
          continue;
        }

        const patch: Record<string, unknown> = { ...g.textPatch };
        const before: ProductUndoBeforeSnapshot = {};

        for (const key of Object.keys(g.textPatch)) {
          (before as Record<string, unknown>)[key] = (product as Record<string, unknown>)[key];
        }

        // 2. Subir imágenes locales si el grupo tiene fotos marcadas (acumulando por variante).
        let nextParentCover = product.image_url;
        let nextParentGallery = Array.isArray(product.images) ? [...product.images] : [];
        let parentImageChanged = false;
        const variantChanges = new Map(
          Array.from(g.variantChanges.entries()).map(([k, v]) => [k, { ...v }]),
        );
        const variantImageState = new Map<string, { images: string[]; cover: string | null }>();
        const failedImgPropIds = new Set<string>();

        for (const imgProp of g.imageOps) {
          const file = folderFileMap.get(imgProp.localFileKey);
          if (!file) {
            errors.push(`${product.name}: archivo ${imgProp.filename} ya no está en memoria.`);
            failedImgPropIds.add(imgProp.id);
            continue;
          }
          try {
            const url = await uploadProductPhotoFile(file);
            const mode = imageModes[imgProp.id] ?? imgProp.mode;
            if (imgProp.variantId) {
              let vState = variantImageState.get(imgProp.variantId);
              if (!vState) {
                const targetVar = product.variants.find((v) => v.id === imgProp.variantId);
                vState = {
                  images: [...(targetVar?.images ?? [])],
                  cover: targetVar?.image_url ?? null,
                };
                variantImageState.set(imgProp.variantId, vState);
              }
              if (mode === "replace_cover") {
                vState.images = [url, ...vState.images.filter((u) => u !== url)];
                vState.cover = url;
              } else {
                vState.images = Array.from(new Set([...vState.images, url]));
                if (!vState.cover) vState.cover = url;
              }
              const vc = variantChanges.get(imgProp.variantId) ?? {};
              vc.images = vState.images;
              vc.image_url = vState.cover ?? vState.images[0] ?? url;
              variantChanges.set(imgProp.variantId, vc);
            } else {
              if (mode === "replace_cover") {
                nextParentGallery = [url, ...nextParentGallery.filter((u) => u !== url)];
                nextParentCover = url;
              } else {
                nextParentGallery = Array.from(new Set([...nextParentGallery, url]));
                if (!nextParentCover) nextParentCover = url;
              }
              parentImageChanged = true;
            }
            uploadedImages++;
          } catch (upErr) {
            errors.push(`${product.name} (${imgProp.filename}): ${(upErr as Error).message}`);
            failedImgPropIds.add(imgProp.id);
          }
        }

        if (parentImageChanged) {
          before.image_url = product.image_url;
          before.images = product.images;
          patch.image_url = nextParentCover;
          patch.images = nextParentGallery;
        }

        if (variantChanges.size > 0) {
          before.variants = product.raw_variants ?? product.variants;
          let updatedVars: RawVariantPatchRecord[] = Array.isArray(product.raw_variants)
            ? product.raw_variants.map((rv) => ({ ...(rv as RawVariantPatchRecord) }))
            : product.variants.map((v) => ({ ...v }));
          for (const [varId, changes] of variantChanges.entries()) {
            updatedVars = buildMergedVariantsForPatch(
              { ...product, raw_variants: updatedVars },
              varId,
              changes,
            );
          }
          patch.variants = updatedVars;
        }

        if (Object.keys(patch).length === 0) continue;

        const updateRes = await runGuardedProductUpdate(
          product.id,
          patch,
          liveRow?.updated_at ?? product.updated_at,
        );
        if (!updateRes.ok) {
          errors.push(`${product.name}: ${updateRes.message}`);
          continue;
        }

        snapshotEntries.push({
          id: product.id,
          label: product.name,
          appliedUpdatedAt: updateRes.updatedAt,
          before,
        });

        const okProps = g.propIds.filter((id) => !failedImgPropIds.has(id));
        okProps.forEach((id) => succeededIds.add(id));
        appliedProducts++;
        appliedFields +=
          Object.keys(g.textPatch).length +
          Array.from(g.variantChanges.values()).reduce((sum, obj) => sum + Object.keys(obj).length, 0);
        setCompletedSessionIds((prev) => ({ ...prev, [product.id]: true }));
      }

      if (snapshotEntries.length > 0) {
        const hasFolder = selectedProposals.some((p) => p.origin === "folder");
        const hasCommand = selectedProposals.some((p) => p.origin === "command" && p.kind !== "move_action");
        onSaveUndo({
          createdAt: new Date().toISOString(),
          source: hasFolder ? "folder" : hasCommand ? "command" : "bot",
          entries: snapshotEntries,
        });
      }

      // 3. Ejecutar movimientos de jerarquía uno por uno vía RPC atómico (NO se mezclan con UndoSnapshot).
      let appliedMoves = 0;
      const knownSlugs = products.map((p) => p.slug);
      const knownNames = products.map((p) => p.name);
      const moveSelectCols =
        "id, slug, sort_order, name, price_cop, stock, sku, short, description, kiara_tip, btn_text, custom_share_text, show_whatsapp, hide_default_cta, accepts_3d_file, quote_only, custom_buttons, allowed_payment_method_ids, category_id, brand_id, image_url, images, specs, featured, active, absorbed_by, variant_label, variants, updated_at";

      for (const mv of moveQueue) {
        try {
          const idsToFetch = mv.targetProductId ? [mv.productId, mv.targetProductId] : [mv.productId];
          const { data: liveRowsRaw, error: liveErr } = await supabase
            .from("products")
            .select(moveSelectCols)
            .in("id", idsToFetch);
          if (liveErr || !liveRowsRaw) {
            throw new Error(liveErr?.message ?? "No se pudo leer el estado actual de los productos.");
          }
          const liveRows = (liveRowsRaw as Record<string, unknown>[]).map(mapLiveHierarchyRow);
          const sourceRow = liveRows.find((r) => r.id === mv.productId);
          if (!sourceRow || !sourceRow.active || sourceRow.absorbed_by) {
            throw new Error(`El producto origen "${mv.name}" ya no está activo o ya fue absorbido.`);
          }

          if (mv.action === "variant_to_standalone") {
            const variant = sourceRow.variants.find((v) => v.id === mv.variantId);
            if (!variant) {
              throw new Error(`La variante "${mv.variantName ?? mv.variantId}" ya no existe en "${sourceRow.name}".`);
            }
            const newProd = variantToProduct(
              variant,
              sourceRow,
              knownSlugs,
              knownNames,
            );
            const { changes, insert } = buildVariantToStandaloneMove({
              products: [sourceRow],
              visibleProductIds: [sourceRow.id],
              parent: sourceRow,
              variantId: variant.id,
              newProd,
            });
            const { error: rpcErr } = await supabase.rpc("apply_product_move", {
              _changes: JSON.parse(JSON.stringify(changes)),
              _label: "Variante convertida en producto (Comando Bot)",
              _insert: JSON.parse(JSON.stringify(insert)),
            });
            if (rpcErr) throw rpcErr;
            if (typeof newProd.slug === "string" && newProd.slug) knownSlugs.push(newProd.slug);
            if (typeof newProd.name === "string" && newProd.name) knownNames.push(newProd.name);
          } else if (mv.action === "variant_to_other_product") {
            const targetRow = liveRows.find((r) => r.id === mv.targetProductId);
            if (!targetRow || !targetRow.active || targetRow.absorbed_by) {
              throw new Error(`El producto destino "${mv.targetProductName ?? mv.targetProductId}" ya no está activo o ya fue absorbido.`);
            }
            const variant = sourceRow.variants.find((v) => v.id === mv.variantId);
            if (!variant) {
              throw new Error(`La variante "${mv.variantName ?? mv.variantId}" ya no existe en "${sourceRow.name}".`);
            }
            if (targetRow.variants.some((v) => v.id === variant.id)) {
              throw new Error(`Ya existe una variante con ID ${variant.id} en "${targetRow.name}".`);
            }
            const transferred = transferVariant(
              freezeVariantInheritance(variant, sourceRow),
              targetRow,
              { makeUniqueId: false },
            );
            const changes = [
              {
                id: sourceRow.id,
                updated_at: sourceRow.updated_at,
                variants: sourceRow.variants.filter((v) => v.id !== variant.id),
              },
              {
                id: targetRow.id,
                updated_at: targetRow.updated_at,
                variants: [...targetRow.variants, transferred],
              },
            ];
            const { error: rpcErr } = await supabase.rpc("apply_product_move", {
              _changes: JSON.parse(JSON.stringify(changes)),
              _label: `Variante movida a ${targetRow.name} (Comando Bot)`,
            });
            if (rpcErr) throw rpcErr;
          } else {
            const targetRow = liveRows.find((r) => r.id === mv.targetProductId);
            if (!targetRow || !targetRow.active || targetRow.absorbed_by) {
              throw new Error(`El producto destino "${mv.targetProductName ?? mv.targetProductId}" ya no está activo o ya fue absorbido.`);
            }
            const mergedVariants = flattenProductIntoVariants(sourceRow, targetRow);
            const changes = [
              {
                id: sourceRow.id,
                updated_at: sourceRow.updated_at,
                active: false,
                absorbed_by: targetRow.id,
              },
              {
                id: targetRow.id,
                updated_at: targetRow.updated_at,
                variants: mergedVariants,
              },
            ];
            const { error: rpcErr } = await supabase.rpc("apply_product_move", {
              _changes: JSON.parse(JSON.stringify(changes)),
              _label: `Producto y variantes movidos a ${targetRow.name} (Comando Bot)`,
            });
            if (rpcErr) throw rpcErr;
          }

          succeededIds.add(mv.id);
          appliedMoves++;
        } catch (mvErr) {
          errors.push(`Movimiento "${mv.name}": ${mvErr instanceof Error ? mvErr.message : String((mvErr as { message?: string }).message ?? mvErr)}`);
        }
      }

      setProposals((prev) => prev.filter((p) => !succeededIds.has(p.id)));
      setSelectedIds((prev) => {
        const next = { ...prev };
        succeededIds.forEach((id) => delete next[id]);
        return next;
      });
      setEditedAfter((prev) => {
        const next = { ...prev };
        succeededIds.forEach((id) => delete next[id]);
        return next;
      });

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["products"] }),
        onRefreshStore(),
      ]);

      const parts: string[] = [];
      if (appliedFields > 0 || uploadedImages > 0) {
        parts.push(
          `${appliedFields} campo(s)${uploadedImages ? ` y ${uploadedImages} foto(s)` : ""} en ${appliedProducts} producto(s)`,
        );
      }
      if (appliedMoves > 0) {
        parts.push(`${appliedMoves} movimiento(s) de jerarquía`);
      }
      const summary = parts.length > 0 ? parts.join(" · ") : "Sin cambios aplicados";
      if (errors.length > 0) {
        toast.warning(`Guardado: ${summary}. ${errors.length} fallo(s): ${errors[0]}`);
      } else {
        toast.success(`Guardado: ${summary}.`);
      }
    } finally {
      setApplying(false);
      setConfirmApplyOpen(false);
    }
  }

  // -------------------------------------------------------------------------
  // Guardar acciones directas desde modales (Botones, Fotos, Inventario)
  // -------------------------------------------------------------------------

  async function handleConfirmButtonRepair(payload: ButtonRepairSubmitPayload) {
    const product = prodById.get(payload.productId);
    if (!product || !isSuperAdmin) return;
    setSavingButtons(true);
    try {
      const { data: liveRow, error: liveErr } = await supabase
        .from("products")
        .select("updated_at")
        .eq("id", product.id)
        .single();
      if (liveErr || !liveRow) {
        toast.error(`"${product.name}": no se pudo verificar la versión actual antes de guardar.`);
        return;
      }
      if (hasUpdatedAtConflict(product.updated_at, liveRow.updated_at)) {
        toast.error(`"${product.name}" cambió en otro editor. Vuelve a escanear antes de guardar.`);
        return;
      }

      const patch: Record<string, unknown> = {};
      const before: ProductUndoBeforeSnapshot = {};

      if (payload.variantId) {
        before.variants = product.raw_variants ?? product.variants;
        patch.variants = buildMergedVariantsForPatch(product, payload.variantId, {
          custom_buttons: payload.nextButtons,
        });
      } else {
        before.custom_buttons = product.custom_buttons ?? [];
        patch.custom_buttons = payload.nextButtons;
        if (payload.legacyFlagPatch.show_whatsapp !== undefined) {
          before.show_whatsapp = product.show_whatsapp;
          patch.show_whatsapp = payload.legacyFlagPatch.show_whatsapp;
        }
        if (payload.legacyFlagPatch.hide_default_cta !== undefined) {
          before.hide_default_cta = product.hide_default_cta;
          patch.hide_default_cta = payload.legacyFlagPatch.hide_default_cta;
        }
      }

      const updateRes = await runGuardedProductUpdate(
        product.id,
        patch,
        liveRow?.updated_at ?? product.updated_at,
      );
      if (!updateRes.ok) {
        toast.error(`"${product.name}": ${updateRes.message}`);
        return;
      }

      onSaveUndo({
        createdAt: new Date().toISOString(),
        source: "buttons",
        entries: [
          {
            id: product.id,
            label: product.name,
            appliedUpdatedAt: updateRes.updatedAt,
            before,
          },
        ],
      });
      setCompletedSessionIds((prev) => ({ ...prev, [product.id]: true }));
      setButtonRepairTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["products"] }),
        onRefreshStore(),
      ]);
      toast.success(`Botones actualizados en "${product.name}" (${payload.summaryText}).`);
    } catch (err) {
      toast.error(`No se pudo actualizar botones: ${(err as Error).message}`);
    } finally {
      setSavingButtons(false);
    }
  }

  async function handlePhotoUploaded(payload: PhotoUploadSubmitPayload) {
    const product = prodById.get(payload.productId);
    if (!product || !isSuperAdmin) return;
    const { data: liveRow, error: liveErr } = await supabase
      .from("products")
      .select("updated_at")
      .eq("id", product.id)
      .single();
    if (liveErr || !liveRow) {
      throw new Error(`"${product.name}": no se pudo verificar la versión actual antes de guardar.`);
    }
    if (hasUpdatedAtConflict(product.updated_at, liveRow.updated_at)) {
      throw new Error(`"${product.name}" cambió en otro editor. Vuelve a escanear antes de guardar.`);
    }

    const patch: Record<string, unknown> = {};
    const before: ProductUndoBeforeSnapshot = {};

    if (payload.variantId) {
      const targetVar = product.variants.find((v) => v.id === payload.variantId);
      const prevImgs = [...(targetVar?.images ?? [])];
      const nextImgs =
        payload.mode === "replace_cover"
          ? [payload.uploadedUrl, ...prevImgs.filter((u) => u !== payload.uploadedUrl)]
          : Array.from(new Set([...prevImgs, payload.uploadedUrl]));
      before.variants = product.raw_variants ?? product.variants;
      patch.variants = buildMergedVariantsForPatch(product, payload.variantId, {
        image_url: nextImgs[0] ?? payload.uploadedUrl,
        images: nextImgs,
      });
    } else {
      const prevGallery = Array.isArray(product.images) ? [...product.images] : [];
      const nextGallery =
        payload.mode === "replace_cover"
          ? [payload.uploadedUrl, ...prevGallery.filter((u) => u !== payload.uploadedUrl)]
          : Array.from(new Set([...prevGallery, payload.uploadedUrl]));
      before.image_url = product.image_url;
      before.images = product.images;
      patch.image_url = payload.mode === "replace_cover" ? payload.uploadedUrl : product.image_url || payload.uploadedUrl;
      patch.images = nextGallery;
    }

    const updateRes = await runGuardedProductUpdate(
      product.id,
      patch,
      liveRow?.updated_at ?? product.updated_at,
    );
    if (!updateRes.ok) {
      throw new Error(`"${product.name}": ${updateRes.message}`);
    }

    onSaveUndo({
      createdAt: new Date().toISOString(),
      source: "image",
      entries: [
        {
          id: product.id,
          label: product.name,
          appliedUpdatedAt: updateRes.updatedAt,
          before,
        },
      ],
    });
    setCompletedSessionIds((prev) => ({ ...prev, [product.id]: true }));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["products"] }),
      onRefreshStore(),
    ]);
    toast.success(`Foto guardada en "${product.name}".`);
  }

  async function handleSaveQuickInventory(payload: QuickInventoryPayload) {
    const product = prodById.get(payload.productId);
    if (!product || !isSuperAdmin) return;
    setSavingInventory(true);
    try {
      const { data: liveRow, error: liveErr } = await supabase
        .from("products")
        .select("updated_at")
        .eq("id", product.id)
        .single();
      if (liveErr || !liveRow) {
        toast.error(`"${product.name}": no se pudo verificar la versión actual antes de guardar.`);
        return;
      }
      if (hasUpdatedAtConflict(product.updated_at, liveRow.updated_at)) {
        toast.error(`"${product.name}" cambió en otro editor. Vuelve a escanear antes de guardar.`);
        return;
      }

      const patch: Record<string, unknown> = {};
      const before: ProductUndoBeforeSnapshot = {};

      if (payload.variantId) {
        before.variants = product.raw_variants ?? product.variants;
        patch.variants = buildMergedVariantsForPatch(product, payload.variantId, {
          price_cop: payload.price_cop,
          stock: payload.stock,
          quote_only: payload.quote_only,
          sku: payload.sku,
        });
      } else {
        before.price_cop = product.price_cop;
        before.stock = product.stock;
        before.quote_only = product.quote_only;
        before.sku = product.sku;
        patch.price_cop = payload.price_cop;
        patch.stock = payload.stock;
        patch.quote_only = payload.quote_only;
        patch.sku = payload.sku;
      }

      const updateRes = await runGuardedProductUpdate(
        product.id,
        patch,
        liveRow?.updated_at ?? product.updated_at,
      );
      if (!updateRes.ok) {
        toast.error(`"${product.name}": ${updateRes.message}`);
        return;
      }

      onSaveUndo({
        createdAt: new Date().toISOString(),
        source: "inline",
        entries: [
          {
            id: product.id,
            label: product.name,
            appliedUpdatedAt: updateRes.updatedAt,
            before,
          },
        ],
      });
      setCompletedSessionIds((prev) => ({ ...prev, [product.id]: true }));
      setInventoryTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["products"] }),
        onRefreshStore(),
      ]);
      toast.success(`Inventario actualizado en "${product.name}".`);
    } catch (err) {
      toast.error(`Error al actualizar inventario: ${(err as Error).message}`);
    } finally {
      setSavingInventory(false);
    }
  }

  // Counters strip items
  const filterTabs: { id: ProductIssueFilter; count: number; highlight?: boolean }[] = [
    { id: "all", count: diagnosis.totals.activeProducts },
    { id: "missing_text", count: diagnosis.totals.missingText },
    { id: "missing_image", count: diagnosis.totals.missingImage, highlight: diagnosis.totals.missingImage > 0 },
    { id: "legacy_storage", count: diagnosis.totals.legacyStorage, highlight: diagnosis.totals.legacyStorage > 0 },
    { id: "button_issues", count: diagnosis.totals.buttonIssues, highlight: diagnosis.totals.buttonIssues > 0 },
    { id: "inventory", count: diagnosis.totals.inventory },
    { id: "supplier", count: diagnosis.totals.supplier, highlight: diagnosis.totals.supplier > 0 },
    { id: "with_variants", count: diagnosis.totals.withVariants },
  ];

  const batchCandidateIds = filteredRows
    .filter((r) => r.issues.includes("missing_text"))
    .slice(0, AGENT_PRODUCT_BATCH_SIZE)
    .map((r) => r.product.id);

  const folderMatchedSnipCount = folderIndex?.snippets.filter((s) => s.assignedProductId).length ?? 0;
  const folderAmbiguousSnips = folderIndex?.snippets.filter((s) => s.status === "ambiguous" && !s.assignedProductId) ?? [];
  const folderUnmatchedSnips = folderIndex?.snippets.filter((s) => s.status === "unmatched" && !s.assignedProductId) ?? [];
  const folderMatchedImgCount = folderIndex?.images.filter((i) => i.assignedProductId).length ?? 0;
  const folderAmbiguousImgs = folderIndex?.images.filter((i) => i.status === "ambiguous" && !i.assignedProductId) ?? [];
  const folderUnmatchedImgs = folderIndex?.images.filter((i) => i.status === "unmatched" && !i.assignedProductId) ?? [];

  const realButtonTotal = diagnosis.totals.buttonIssues;
  const scanSummaryParts = [`${diagnosis.totals.activeProducts} activos`];
  if (diagnosis.totals.missingText > 0) scanSummaryParts.push(`${diagnosis.totals.missingText} sin texto`);
  if (diagnosis.totals.missingImage > 0) scanSummaryParts.push(`${diagnosis.totals.missingImage} sin foto`);
  if (realButtonTotal > 0) scanSummaryParts.push(`${realButtonTotal} botones raros`);

  const folderSummary = folderIndex
    ? `${folderMatchedSnipCount} texto(s) · ${folderMatchedImgCount} foto(s) listas`
    : "Sube archivos o fotos en desorden";

  const proposalsSummary =
    proposals.length > 0
      ? `${proposals.length} propuesta(s) lista(s)`
      : "Sin cambios pendientes";

  return (
    <div className="space-y-3">
      {/* Input de carpeta oculto a nivel raíz para que siempre funcione desde #2 */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="sr-only"
        onChange={(e) => void handleFolderFilesSelected(e.target.files)}
      />

      {/* #1 Escanear y filtrar productos */}
      <AuditAccordionRow
        id="audit-row-scan"
        badgeNumber={1}
        icon={Search}
        title="Escanear y filtrar productos"
        summary={scanSummaryParts.join(" · ")}
        highlightSummary={diagnosis.totals.missingImage > 0 || realButtonTotal > 0}
        isOpen={expandedSections.has("scan")}
        onToggle={() => onToggleSection("scan")}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {isSuperAdmin && batchCandidateIds.length > 0 && (
              <Button
                type="button"
                size="sm"
                disabled={runningBot || applying}
                onClick={() => void runBotForIds(batchCandidateIds)}
                className="gap-1.5 bg-[var(--brand-wine)] text-xs font-semibold text-white hover:opacity-90"
              >
                {runningBot ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Completar lote ({batchCandidateIds.length})
              </Button>
            )}
            {botProgress && (
              <span className="text-xs text-muted-foreground">{botProgress}</span>
            )}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {filteredRows.length} producto(s) · página {safePage + 1} de {totalPages}
          </p>
        </div>

        {/* Barra visible de Comando al Bot (lenguaje natural con vista previa obligatoria) */}
        {isSuperAdmin && (
          <div className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-[var(--brand-wine)]" />
                <Label htmlFor="bot-command-input" className="text-xs font-semibold text-foreground">
                  Comando al Bot
                </Label>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Genera vista previa Antes / Después. Nada se guarda sin tu confirmación.
              </p>
            </div>

            <Textarea
              id="bot-command-input"
              value={commandText}
              onChange={(e) => setCommandText(e.target.value)}
              rows={2}
              maxLength={1200}
              placeholder="Ej: Sube 10% a resinas en stock, completa descripciones faltantes o mueve una variante a otro producto..."
              className="bg-background text-xs"
            />

            <div className="flex flex-wrap gap-1.5">
              {COMMAND_EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setCommandText(example)}
                  className="rounded-lg border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground transition hover:border-foreground/40 hover:text-foreground"
                >
                  {example}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="Alcance del comando"
                  value={commandScope}
                  onChange={(e) => setCommandScope(e.target.value as "catalog" | "selected")}
                  className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs"
                >
                  <option value="catalog">Buscar en todo el catálogo (hasta {AGENT_COMMAND_BATCH_SIZE})</option>
                  <option value="selected">Solo seleccionados ({checkedIdsList.length})</option>
                </select>
                {checkedIdsList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCheckedProductIds({})}
                    className="text-[11px] text-muted-foreground underline hover:text-foreground"
                  >
                    Limpiar selección
                  </button>
                )}
              </div>

              <Button
                type="button"
                size="sm"
                disabled={
                  runningBot ||
                  applying ||
                  commandText.trim().length < 3 ||
                  (commandScope === "selected" && checkedIdsList.length === 0)
                }
                onClick={() => void runNaturalCommand()}
                className="gap-1.5 bg-[var(--brand-wine)] text-xs font-semibold text-white hover:opacity-90"
              >
                {runningBot ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                Ejecutar comando (vista previa)
              </Button>
            </div>
          </div>
        )}

        {/* Instrucción opcional para el bot de textos */}
        <details className="rounded-xl border border-border bg-muted/15 px-3.5 py-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            Ajustar instrucción del bot de textos
          </summary>
          <div className="mt-2.5 space-y-1.5 pb-1">
            <Textarea
              value={botInstruction}
              onChange={(e) => setBotInstruction(e.target.value)}
              rows={2}
              className="text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              En modo textos el bot nunca modifica precios, stock, cotización, botones ni imágenes.
            </p>
          </div>
        </details>

        {/* Franja de contadores clicables */}
        <div className="flex flex-wrap gap-1.5 border-b border-border pb-3">
          {filterTabs.map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => switchFilter(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                  active
                    ? "border-foreground bg-foreground text-background font-semibold"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{FILTER_LABELS[tab.id]}</span>
                <span
                  className={`tabular-nums ${
                    active
                      ? "text-background/85"
                      : tab.highlight
                        ? "font-semibold text-[var(--brand-orange)]"
                        : "text-foreground"
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {rejectedInfo && (
          <div className="flex items-start justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
            <span>
              Se descartaron <strong>{rejectedInfo.count}</strong> propuesta(s) fuera de las reglas de seguridad:{" "}
              {rejectedInfo.reasons.slice(0, 3).join(" · ")}.
            </span>
            <button type="button" onClick={() => setRejectedInfo(null)} className="shrink-0 text-xs underline">
              Cerrar
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(0);
              }}
              placeholder="Buscar por nombre, SKU o variante..."
              className="h-9 pl-8 text-xs"
            />
          </div>
        </div>

        {pageRows.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/20 p-5 text-xs text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            No hay productos que coincidan con este filtro.
          </div>
        ) : (
          <div className="divide-y divide-border border-t border-border">
            {pageRows.map((row) => {
              const p = row.product;
              const doneHere = Boolean(completedSessionIds[p.id]);
              const summaryNotes: string[] = [];
              if (row.missingShort) summaryNotes.push("sin corta");
              if (row.missingDescription) summaryNotes.push("sin larga");
              else if (row.shortDescription) summaryNotes.push("larga breve");
              if (row.missingSpecs) summaryNotes.push("sin specs");
              if (row.missingKiaraTip) summaryNotes.push("sin consejo");
              if (row.missingImage) summaryNotes.push("sin imagen");
              if (row.hasLegacyImage) summaryNotes.push("storage antiguo");
              const realBtnIssues = row.buttonIssues.filter((bi) => bi.severity !== "info").length;
              if (realBtnIssues > 0) summaryNotes.push(`${realBtnIssues} botón(es) raro(s)`);
              if (row.priceZeroNotQuoteOnly) summaryNotes.push("precio $0");
              if (row.stockZeroNotQuoteOnly) summaryNotes.push("stock 0");
              if (row.supplierHits.length > 0 || row.supplierUrlCount > 0 || row.variantSupplierHits > 0) {
                summaryNotes.push("ref. proveedor");
              }

              return (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    {isSuperAdmin && (
                      <input
                        type="checkbox"
                        aria-label={`Seleccionar ${p.name} para comando`}
                        checked={Boolean(checkedProductIds[p.id])}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setCheckedProductIds((prev) => {
                            const next = { ...prev };
                            if (checked) next[p.id] = true;
                            else delete next[p.id];
                            return next;
                          });
                        }}
                        className="mt-3.5 h-4 w-4 shrink-0 accent-[var(--brand-wine)]"
                      />
                    )}
                    {p.image_url ? (
                      <img
                        src={p.image_url}
                        alt=""
                        className={`h-11 w-11 shrink-0 rounded-lg border object-cover ${
                          row.legacyCover ? "border-amber-500/60" : "border-border"
                        }`}
                      />
                    ) : (
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground">
                        <ImagePlus className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 space-y-0.5 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate font-semibold text-foreground">{p.name}</p>
                        {doneHere && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" /> Listo
                          </span>
                        )}
                      </div>
                      <p className="text-muted-foreground tabular-nums">
                        {p.sku ? `${p.sku} · ` : ""}
                        {p.quote_only ? "Solo cotización" : `${formatCop(p.price_cop)} · Stock ${p.stock}`}
                        {p.variants.length > 0 ? ` · ${p.variants.length} variante(s)` : ""}
                      </p>
                      <p className={`text-[11px] ${summaryNotes.length > 0 ? "text-[var(--brand-orange)]" : "text-emerald-700 dark:text-emerald-400"}`}>
                        {summaryNotes.length > 0 ? summaryNotes.join(" · ") : "Sin hallazgos pendientes"}
                      </p>
                    </div>
                  </div>

                  {isSuperAdmin && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {row.issues.includes("missing_text") && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={runningBot}
                          onClick={() => void runBotForIds([p.id])}
                          className="h-7 gap-1 px-2.5 text-[11px]"
                        >
                          <Sparkles className="h-3 w-3" /> IA textos
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant={realBtnIssues > 0 ? "default" : "outline"}
                        onClick={() =>
                          setButtonRepairTarget({
                            product: p,
                            issues: row.buttonIssues,
                            blockedTerms,
                            legacyStorageHost,
                          })
                        }
                        className="h-7 gap-1 px-2.5 text-[11px]"
                      >
                        <Wrench className="h-3 w-3" /> Botones
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={row.missingImage || row.hasLegacyImage ? "default" : "outline"}
                        onClick={() => setPhotoTarget(p)}
                        className="h-7 gap-1 px-2.5 text-[11px]"
                      >
                        <ImagePlus className="h-3 w-3" /> Subir foto
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setInventoryTarget(p)}
                        className="h-7 gap-1 px-2.5 text-[11px]"
                      >
                        <SlidersHorizontal className="h-3 w-3" /> Precio/Stock
                      </Button>
                      {row.issues.includes("supplier") && onOpenCleanupForProduct && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => onOpenCleanupForProduct(p.id)}
                          className="h-7 px-2 text-[11px] text-amber-700 dark:text-amber-400"
                        >
                          Limpiar
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border pt-3 text-xs">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={safePage <= 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              Anterior
            </Button>
            <span className="text-muted-foreground tabular-nums">
              {safePage + 1} / {totalPages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              Siguiente
            </Button>
          </div>
        )}
      </AuditAccordionRow>

      {/* #2 Carpeta en desorden */}
      <AuditAccordionRow
        id="audit-row-folder"
        badgeNumber={2}
        icon={FolderOpen}
        title="Carpeta en desorden"
        summary={folderSummary}
        isOpen={expandedSections.has("folder")}
        onToggle={() => onToggleSection("folder")}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <p className="text-muted-foreground">
              Selecciona una carpeta local con CSV, TSV, JSON, TXT, MD y fotos. Se empareja por SKU, nombre o variante y la IA propone cambios antes de guardar.
            </p>
            {folderIndex && (
              <p className="font-medium text-foreground tabular-nums">
                {folderMatchedSnipCount} texto(s) y {folderMatchedImgCount} foto(s) emparejadas ·{" "}
                {folderAmbiguousSnips.length + folderAmbiguousImgs.length} por confirmar ·{" "}
                {folderUnmatchedSnips.length + folderUnmatchedImgs.length} sin coincidencia
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={folderBusy || runningBot}
              onClick={() => folderInputRef.current?.click()}
              className="gap-1.5 text-xs font-semibold"
            >
              {folderBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
              {folderIndex ? "Cambiar carpeta" : "Subir carpeta en desorden"}
            </Button>
            {folderIndex && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowUnmatched((v) => !v)}
                  className="text-xs"
                >
                  {showUnmatched ? "Ocultar sin coincidencia" : "Ver sin coincidencia"}
                </Button>
                {isSuperAdmin && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={runningBot || (folderMatchedSnipCount === 0 && folderMatchedImgCount === 0)}
                    onClick={() => void analyzeFolderWithAi()}
                    className="gap-1.5 bg-[var(--brand-teal-deep)] text-xs font-semibold text-white hover:opacity-90"
                  >
                    {runningBot ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    Analizar carpeta con IA
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setFolderIndex(null)}
                  className="text-xs text-muted-foreground"
                >
                  Limpiar carpeta
                </Button>
              </>
            )}
          </div>
        </div>

        {folderIndex && (
          <div className="space-y-3">

          {folderIndex.warnings.length > 0 && (
            <div className="space-y-1 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              {folderIndex.warnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
            </div>
          )}

          {(folderAmbiguousSnips.length > 0 || folderAmbiguousImgs.length > 0) && (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-xs font-semibold text-foreground">
                Coincidencias por confirmar ({folderAmbiguousSnips.length + folderAmbiguousImgs.length})
              </p>
              <div className="space-y-1.5">
                {folderAmbiguousSnips.slice(0, 10).map((sn) => (
                  <div key={sn.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="truncate font-mono text-muted-foreground">{sn.sourceFile}</span>
                    <select
                      value={sn.assignedProductId ?? ""}
                      onChange={(e) => assignSnippetProduct(sn.id, e.target.value || null)}
                      className="h-8 max-w-xs rounded-lg border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Asignar producto...</option>
                      {sn.candidates.map((c) => (
                        <option key={c.productId} value={c.productId}>
                          {c.name} ({c.reason})
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
                {folderAmbiguousImgs.slice(0, 10).map((img) => (
                  <div key={img.key} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 truncate font-mono text-muted-foreground">
                      {folderImagePreviews[img.key] && (
                        <img src={folderImagePreviews[img.key]} alt="" className="h-7 w-7 rounded object-cover" />
                      )}
                      {img.filename}
                    </span>
                    <select
                      value={img.assignedProductId ?? ""}
                      onChange={(e) => assignImageProduct(img.key, e.target.value || null)}
                      className="h-8 max-w-xs rounded-lg border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Asignar producto...</option>
                      {img.candidates.map((c) => (
                        <option key={c.productId} value={c.productId}>
                          {c.name} ({c.reason})
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
                {(folderAmbiguousSnips.length > 10 || folderAmbiguousImgs.length > 10) && (
                  <p className="text-[11px] text-muted-foreground">
                    Mostrando hasta 10 texto(s) y 10 imagen(es) por confirmar. Resuelve estos para ver los siguientes.
                  </p>
                )}
              </div>
            </div>
          )}

          {showUnmatched && (folderUnmatchedSnips.length > 0 || folderUnmatchedImgs.length > 0) && (
            <div className="space-y-2 border-t border-border pt-3">
              <p className="text-xs font-semibold text-foreground">
                Sin coincidencia automática ({folderUnmatchedSnips.length + folderUnmatchedImgs.length})
              </p>
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1 text-xs">
                {folderUnmatchedSnips.slice(0, 30).map((sn) => (
                  <div key={sn.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate font-mono text-muted-foreground">{sn.sourceFile}</span>
                    <select
                      value=""
                      onChange={(e) => assignSnippetProduct(sn.id, e.target.value || null)}
                      className="h-7 max-w-xs rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Elegir producto manualmente...</option>
                      {products.filter((p) => p.active && !p.absorbed_by).slice(0, 200).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                ))}
                {folderUnmatchedImgs.slice(0, 30).map((img) => (
                  <div key={img.key} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2 truncate font-mono text-muted-foreground">
                      {folderImagePreviews[img.key] && (
                        <img src={folderImagePreviews[img.key]} alt="" className="h-6 w-6 rounded object-cover" />
                      )}
                      {img.filename}
                    </span>
                    <select
                      value=""
                      onChange={(e) => assignImageProduct(img.key, e.target.value || null)}
                      className="h-7 max-w-xs rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Elegir producto manualmente...</option>
                      {products.filter((p) => p.active && !p.absorbed_by).slice(0, 200).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                ))}
                {(folderUnmatchedSnips.length > 30 ||
                  folderUnmatchedImgs.length > 30 ||
                  products.filter((p) => p.active && !p.absorbed_by).length > 200) && (
                  <p className="text-[11px] text-muted-foreground">
                    Lista acotada a 30 archivos por tipo y 200 productos activos en el selector manual.
                  </p>
                )}
              </div>
            </div>
          )}
          </div>
        )}
      </AuditAccordionRow>

      {/* #3 Bandeja de aprobación */}
      <AuditAccordionRow
        id="audit-row-proposals"
        badgeNumber={3}
        icon={ClipboardCheck}
        title="Bandeja de aprobación"
        summary={proposalsSummary}
        highlightSummary={proposals.length > 0}
        isOpen={expandedSections.has("proposals")}
        onToggle={() => onToggleSection("proposals")}
      >
        {(lastBotSummary || lastBotWarnings.length > 0) && (
          <div className="mb-3 space-y-1.5 rounded-xl border border-border bg-muted/25 px-3.5 py-2.5 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                {lastBotSummary && (
                  <p className="font-medium text-foreground">{lastBotSummary}</p>
                )}
                {lastBotWarnings.map((w, idx) => (
                  <p key={idx} className="text-amber-700 dark:text-amber-400">
                    {w}
                  </p>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setLastBotSummary(null);
                  setLastBotWarnings([]);
                }}
                className="shrink-0 text-[11px] text-muted-foreground underline hover:text-foreground"
              >
                Ocultar
              </button>
            </div>
          </div>
        )}
        {proposals.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Todavía no hay propuestas pendientes. Usa <strong className="text-foreground">Comando al Bot</strong>, <strong className="text-foreground">IA textos</strong>, <strong className="text-foreground">Completar lote</strong> o <strong className="text-foreground">Analizar carpeta con IA</strong> para revisar cambios Antes / Después aquí.
          </p>
        ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs text-muted-foreground tabular-nums">
                Seleccionado: {selectedStats.fields} campo(s)
                {selectedStats.images ? ` y ${selectedStats.images} foto(s)` : ""}
                {selectedStats.moves ? ` y ${selectedStats.moves} movimiento(s)` : ""} en {selectedStats.products} producto(s).
                {selectedStats.commercial > 0 && (
                  <span className="ml-1 font-medium text-amber-700 dark:text-amber-400">
                    Incluye {selectedStats.commercial} cambio(s) comercial(es).
                  </span>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-xs"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  let safeCount = 0;
                  for (const p of proposals) {
                    const isSafe = isProposalSafeForBulkSelect(p, {
                      currentImageMode:
                        p.kind === "folder_image" ? (imageModes[p.id] ?? p.mode) : undefined,
                    });
                    next[p.id] = isSafe;
                    if (isSafe) safeCount++;
                  }
                  setSelectedIds(next);
                  const skipped = proposals.length - safeCount;
                  toast.info(
                    skipped > 0
                      ? `${safeCount} propuesta(s) segura(s) marcada(s) (incl. specs limpias). ${skipped} quedaron sin marcar para revisión.`
                      : `${safeCount} propuesta(s) segura(s) marcada(s).`,
                  );
                }}
              >
                Marcar seguros
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-xs"
                onClick={() => {
                  setProposals([]);
                  setSelectedIds({});
                  setEditedAfter({});
                  setLastBotSummary(null);
                  setLastBotWarnings([]);
                  setRejectedInfo(null);
                }}
              >
                Limpiar bandeja
              </Button>
              {isSuperAdmin && (
                <Button
                  type="button"
                  size="sm"
                  disabled={selectedProposals.length === 0 || selectedStats.editErrorCount > 0 || applying}
                  onClick={() => setConfirmApplyOpen(true)}
                  className="gap-1.5 bg-[var(--brand-teal-deep)] text-xs font-semibold text-white hover:opacity-90"
                  title={
                    selectedStats.editErrorCount > 0
                      ? `Corrige ${selectedStats.editErrorCount} error(es) de edición antes de aplicar.`
                      : undefined
                  }
                >
                  {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {selectedStats.editErrorCount > 0
                    ? `Corrige ${selectedStats.editErrorCount} error(es)`
                    : `Aplicar selección (${selectedProposals.length})`}
                </Button>
              )}
            </div>
          </div>

          <div className="space-y-3 border-t border-border pt-3">
            {proposals.map((prop) => {
              const checked = Boolean(selectedIds[prop.id]);
              if (prop.kind === "folder_image") {
                const mode = imageModes[prop.id] ?? prop.mode;
                return (
                  <div
                    key={prop.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/60 p-3"
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setSelectedIds((prev) => ({ ...prev, [prop.id]: e.target.checked }))}
                        className="h-4 w-4 accent-[var(--brand-teal-deep)]"
                      />
                      {folderImagePreviews[prop.localFileKey] && (
                        <img
                          src={folderImagePreviews[prop.localFileKey]}
                          alt={prop.filename}
                          className="h-12 w-12 shrink-0 rounded-lg border border-border object-cover"
                        />
                      )}
                      <div className="min-w-0 text-xs">
                        <p className="font-semibold text-foreground">
                          {prop.name}
                          {prop.variantName ? ` · ${prop.variantName}` : ""}
                        </p>
                        <p className="text-muted-foreground">
                          Foto local · <span className="font-mono">{prop.filename}</span>
                        </p>
                        {prop.warning && (
                          <p className="text-amber-600 dark:text-amber-400">{prop.warning}</p>
                        )}
                      </div>
                    </label>
                    <select
                      value={mode}
                      onChange={(e) =>
                        setImageModes((prev) => ({
                          ...prev,
                          [prop.id]: e.target.value as "replace_cover" | "add_gallery",
                        }))
                      }
                      className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                    >
                      <option value="replace_cover">Reemplazar portada</option>
                      <option value="add_gallery">Añadir a galería</option>
                    </select>
                  </div>
                );
              }

              if (prop.kind === "move_action") {
                return (
                  <div
                    key={prop.id}
                    className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3"
                  >
                    <label className="flex min-w-0 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setSelectedIds((prev) => ({ ...prev, [prop.id]: e.target.checked }))}
                        className="mt-1 h-4 w-4 accent-[var(--brand-orange)]"
                      />
                      <div className="min-w-0 flex-1 space-y-1 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <GitBranch className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                          <p className="font-semibold text-foreground">
                            {MOVE_ACTION_LABELS[prop.action]}
                          </p>
                          <span className="text-[11px] text-muted-foreground">· Comando</span>
                        </div>
                        <p className="text-foreground">
                          <span className="font-medium">{prop.name}</span>
                          {prop.variantName ? ` (Variante: ${prop.variantName})` : ""}
                          {" → "}
                          <span className="font-medium">
                            {prop.targetProductName ?? "Nuevo producto independiente"}
                          </span>
                        </p>
                        <p className="text-muted-foreground">{prop.reason}</p>
                        {prop.warning && (
                          <p className="font-medium text-amber-700 dark:text-amber-400">
                            {prop.warning}
                          </p>
                        )}
                        <p className="text-[11px] text-muted-foreground">
                          Desmarcado por defecto · se ejecuta vía apply_product_move con su propio historial de Deshacer en Productos.
                        </p>
                      </div>
                    </label>
                  </div>
                );
              }

              const isCommercial = isCommercialProductField(prop.field);
              const afterValue = editedAfter[prop.id] !== undefined ? editedAfter[prop.id] : prop.after;
              const liveValidation =
                editedAfter[prop.id] !== undefined
                  ? sanitizeEditedProposalValue(prop, afterValue, editCtx)
                  : null;
              const editError = liveValidation && !liveValidation.ok ? liveValidation.error : null;
              const liveMentions =
                liveValidation && liveValidation.ok ? liveValidation.remainingBrandMentions : [];

              return (
                <div
                  key={prop.id}
                  className="space-y-2.5 rounded-xl border border-border bg-background/60 p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setSelectedIds((prev) => ({ ...prev, [prop.id]: e.target.checked }))}
                        className="mt-1 h-4 w-4 accent-[var(--brand-teal-deep)]"
                      />
                      <div className="min-w-0 space-y-0.5 text-xs">
                        <p className="font-semibold text-foreground">
                          {prop.name}
                          {prop.variantName ? ` · Variante: ${prop.variantName}` : ""}
                          <span className="font-normal text-muted-foreground">
                            {" "}· {FIELD_DISPLAY_LABELS[prop.field]}
                            {prop.origin === "folder"
                              ? " · Carpeta"
                              : prop.origin === "command"
                                ? " · Comando"
                                : prop.origin === "cleanup"
                                  ? " · Limpieza"
                                  : " · Bot"}
                            {prop.sourceFile ? ` · ${prop.sourceFile}` : ""}
                          </span>
                        </p>
                        <p className="text-muted-foreground">{prop.reason}</p>
                        {isCommercial && (
                          <p className="font-medium text-amber-700 dark:text-amber-400">
                            {prop.warning || "Cambio comercial (desmarcado por defecto): verifica antes de aprobar."}
                          </p>
                        )}
                        {prop.warning && !isCommercial && (
                          <p className="text-amber-600 dark:text-amber-400">{prop.warning}</p>
                        )}
                        {liveMentions.length > 0 && (
                          <p className="font-medium text-amber-700 dark:text-amber-400">
                            Atención: sigue apareciendo mención a proveedor ({liveMentions.join(", ")}).
                          </p>
                        )}
                        {editError && (
                          <p className="font-medium text-destructive">{editError}</p>
                        )}
                      </div>
                    </label>
                  </div>

                  {prop.field === "category_id" || prop.field === "brand_id" ? (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div className="rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground">
                        Antes: {prop.before
                          ? (prop.field === "category_id" ? catPathById.get(prop.before) : brandNameById.get(prop.before)) ?? prop.before
                          : "(sin asignar)"}
                      </div>
                      <select
                        value={afterValue}
                        onChange={(e) => setEditedAfter((prev) => ({ ...prev, [prop.id]: e.target.value }))}
                        className="h-9 rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="">(sin asignar)</option>
                        {(prop.field === "category_id"
                          ? categories.filter((c) => c.is_active)
                          : brands.filter((b) => b.is_active)
                        ).map((item) => (
                          <option key={item.id} value={item.id}>
                            {prop.field === "category_id"
                              ? catPathById.get(item.id) ?? item.name
                              : item.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : prop.field === "quote_only" ? (
                    <div className="grid gap-2.5 sm:grid-cols-2 text-xs">
                      <div className="rounded-lg border border-border bg-muted/30 px-2.5 py-2 text-muted-foreground">
                        Antes: {prop.before === "true" ? "Solo cotización" : "Compra directa"}
                      </div>
                      <select
                        value={afterValue}
                        onChange={(e) => setEditedAfter((prev) => ({ ...prev, [prop.id]: e.target.value }))}
                        className="h-9 rounded-lg border border-input bg-background px-2.5 text-xs"
                      >
                        <option value="false">Compra directa</option>
                        <option value="true">Solo cotización</option>
                      </select>
                    </div>
                  ) : (
                    <div className="grid gap-2.5 md:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Antes</Label>
                        <Textarea
                          readOnly
                          value={
                            prop.field === "price_cop" && prop.before
                              ? formatCop(prop.before)
                              : prop.before || "(vacío)"
                          }
                          rows={prop.field === "price_cop" || prop.field === "stock" || prop.field === "sku" ? 1 : 3}
                          className="bg-muted/30 font-mono text-xs tabular-nums"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Después (editable)</Label>
                        <Textarea
                          value={afterValue}
                          onChange={(e) => setEditedAfter((prev) => ({ ...prev, [prop.id]: e.target.value }))}
                          rows={prop.field === "price_cop" || prop.field === "stock" || prop.field === "sku" ? 1 : 3}
                          className="font-mono text-xs tabular-nums"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        )}
      </AuditAccordionRow>

      {/* #4 Limpieza de proveedores (inyectado desde CatalogAuditPanel para compartir estado) */}
      {cleanupRow}

      {/* CONFIGURACIÓN ADICIONAL (inyectado desde CatalogAuditPanel) */}
      {additionalConfigSection}

      {/* Confirmación de aplicación en lote */}
      <ConfirmDialog
        open={confirmApplyOpen}
        onOpenChange={setConfirmApplyOpen}
        title="Confirmar cambios seleccionados"
        description={`Se aplicarán ${selectedStats.fields} campo(s)${selectedStats.images ? `, ${selectedStats.images} foto(s)` : ""}${selectedStats.moves ? ` y ${selectedStats.moves} movimiento(s) de jerarquía` : ""} en ${selectedStats.products} producto(s).${selectedStats.commercial ? ` Incluye ${selectedStats.commercial} cambio(s) de precio, stock o modo cotización.` : ""} Se guardará respaldo previo para Deshacer${selectedStats.moves ? " (los movimientos usan el historial de jerarquía en Productos)" : ""}.${selectedStats.mixedMoveProducts > 0 ? ` Atención: ${selectedStats.mixedMoveProducts} producto(s) reciben cambios y movimiento en el mismo lote; después del movimiento, su reversión se hace desde el historial de jerarquía en Productos.` : ""}${selectedStats.moveConflicts > 0 ? ` Atención: hay ${selectedStats.moveConflicts} grupo(s) de movimientos que afectan el mismo origen; solo el primero podrá ejecutarse y los demás serán rechazados automáticamente.` : ""}`}
        confirmLabel="Aplicar cambios"
        cancelLabel="Cancelar"
        variant="default"
        busy={applying}
        onConfirm={applySelectedProposals}
      />

      {/* Modal de reparación rápida de botones */}
      <ButtonRepairModal
        target={buttonRepairTarget}
        onClose={() => setButtonRepairTarget(null)}
        onConfirm={handleConfirmButtonRepair}
        busy={savingButtons}
      />

      {/* Modal de subida directa de foto local */}
      <LocalPhotoUploadModal
        product={photoTarget}
        onClose={() => setPhotoTarget(null)}
        onUploaded={handlePhotoUploaded}
      />

      {/* Modal de ajuste rápido de precio/stock/SKU */}
      <QuickInventoryModal
        product={inventoryTarget}
        onClose={() => setInventoryTarget(null)}
        onSave={handleSaveQuickInventory}
        busy={savingInventory}
      />
    </div>
  );
}
