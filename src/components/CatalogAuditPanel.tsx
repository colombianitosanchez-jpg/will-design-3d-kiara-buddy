import React, { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  FolderOpen,
  Loader2,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AuditAccordionRow } from "@/components/AuditAccordionRow";
import { CatalogBotLlmPanel } from "@/components/CatalogBotLlmPanel";
import { StoreAgentSection, type AuditSectionKey } from "@/components/StoreAgentSection";
import { parseVariants } from "@/lib/product-variants";
import {
  auditCatalogProducts,
  buildCatalogAuditSqlQuery,
  cleanSupplierSpecs,
  cleanSupplierTextAndUrls,
  DEFAULT_LEGACY_STORAGE_HOST,
  DEFAULT_SUPPLIER_BLOCKLIST,
  parseSupplierTermsInput,
  type AuditFieldName,
  type AuditProductFinding,
} from "@/lib/catalog-audit";
import {
  sanitizeProductHtml,
  type ExistingCatalogProduct,
  type ImportedSpec,
} from "@/lib/catalog-importer";
import {
  clearUndoSnapshot,
  hasUpdatedAtConflict,
  loadUndoSnapshot,
  sanitizePlainText,
  saveUndoSnapshot,
  type AgentBrandRef,
  type AgentCategoryRef,
  type ProductUndoBeforeSnapshot,
  type UndoSnapshot,
  type UndoSnapshotEntry,
} from "@/lib/store-agent";

type FieldOverrideMap = Record<string, Partial<Record<AuditFieldName, string>>>;

const FIELD_LABELS: Record<AuditFieldName, string> = {
  short: "Descripción corta",
  description: "Descripción larga",
  kiara_tip: "Consejo de Kiara",
  specs: "Especificaciones (JSON)",
};

function parseSpecsFromJson(raw: string): ImportedSpec[] | null {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter(
        (row): row is { label: string; value: string } =>
          Boolean(row) &&
          typeof row === "object" &&
          typeof (row as { label?: unknown }).label === "string" &&
          typeof (row as { value?: unknown }).value === "string",
      )
      .map((row) => ({
        label: sanitizePlainText(row.label),
        value: sanitizePlainText(row.value),
      }))
      .filter((row) => row.label || row.value);
  } catch {
    return null;
  }
}

type ProductTextPatch = {
  short?: string;
  description?: string;
  kiara_tip?: string;
  specs?: ImportedSpec[];
};

function buildUpdatePatchForProduct(
  finding: AuditProductFinding,
  overrides: Partial<Record<AuditFieldName, string>> | undefined,
  blockedTerms: string[],
): { patch: ProductTextPatch; error: string | null; remainingMentions: string[] } {
  const patch: ProductTextPatch = {};
  const mentions = new Set<string>();
  const cleanOpts = { blockedTerms, stripAllPlainUrls: false } as const;

  for (const ch of finding.fieldChanges) {
    const manualValue = overrides?.[ch.field];
    const hasManual = manualValue !== undefined;

    if (ch.field === "specs") {
      if (hasManual) {
        const parsed = parseSpecsFromJson(manualValue);
        if (!parsed) {
          return {
            patch: {},
            error: `JSON inválido en especificaciones de "${finding.name}".`,
            remainingMentions: [],
          };
        }
        const cleaned = cleanSupplierSpecs(parsed, cleanOpts);
        cleaned.remainingBrandMentions.forEach((m) => mentions.add(m));
        if (JSON.stringify(cleaned.specs, null, 2) !== ch.before.trim()) {
          patch.specs = cleaned.specs;
        }
      } else if (finding.proposedPatch.specs !== undefined) {
        patch.specs = finding.proposedPatch.specs;
        ch.remainingMentions.forEach((m) => mentions.add(m));
      }
      continue;
    }

    if (hasManual) {
      const sanitized =
        ch.field === "description"
          ? sanitizeProductHtml(manualValue)
          : sanitizePlainText(manualValue);
      const res = cleanSupplierTextAndUrls(sanitized, cleanOpts);
      res.remainingBrandMentions.forEach((m) => mentions.add(m));
      if (res.cleaned !== ch.before.trim()) {
        patch[ch.field] = res.cleaned;
      }
    } else if (finding.proposedPatch[ch.field] !== undefined) {
      patch[ch.field] = finding.proposedPatch[ch.field];
      ch.remainingMentions.forEach((m) => mentions.add(m));
    }
  }

  return { patch, error: null, remainingMentions: Array.from(mentions) };
}

export function CatalogAuditPanel() {
  const { isSuperAdmin } = useAuth();
  const queryClient = useQueryClient();

  const [termsInput, setTermsInput] = useState(DEFAULT_SUPPLIER_BLOCKLIST.join(", "));
  const [legacyHostInput, setLegacyHostInput] = useState(DEFAULT_LEGACY_STORAGE_HOST);
  const [stripAllPlainUrls, setStripAllPlainUrls] = useState(false);
  const [removeBlockedLines, setRemoveBlockedLines] = useState(false);

  const [expandedSections, setExpandedSections] = useState<Set<AuditSectionKey>>(
    () => new Set<AuditSectionKey>(["scan"]),
  );
  const [llmRowOpen, setLlmRowOpen] = useState(false);
  const [termsRowOpen, setTermsRowOpen] = useState(false);
  const [llmSummary, setLlmSummary] = useState("Orden propio o igual que Kiara");

  const [loading, setLoading] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [products, setProducts] = useState<ExistingCatalogProduct[]>([]);
  const [categories, setCategories] = useState<AgentCategoryRef[]>([]);
  const [brands, setBrands] = useState<AgentBrandRef[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [overrides, setOverrides] = useState<FieldOverrideMap>({});

  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [singleConfirmTarget, setSingleConfirmTarget] = useState<AuditProductFinding | null>(null);

  // Deshacer unificado compartido entre el bot, carpeta, botones, fotos, inventario y limpieza
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(() => loadUndoSnapshot());
  const [confirmUndoOpen, setConfirmUndoOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const toggleSection = useCallback((key: AuditSectionKey) => {
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const expandSection = useCallback((key: AuditSectionKey) => {
    setExpandedSections((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const blockedTerms = useMemo(() => parseSupplierTermsInput(termsInput), [termsInput]);

  const handleSaveUndo = useCallback((snap: Omit<UndoSnapshot, "persisted">) => {
    const saved = saveUndoSnapshot(snap);
    setUndoSnapshot(saved);
    if (!saved.persisted) {
      toast.warning(
        "No se pudo guardar el respaldo en el navegador (cuota o modo privado). Deshacer funcionará solo mientras no recargues la página.",
      );
    }
  }, []);

  const handleClearUndo = useCallback(() => {
    clearUndoSnapshot();
    setUndoSnapshot(null);
  }, []);

  const runScan = useCallback(async () => {
    setLoading(true);
    try {
      const fetchAllProducts = async () => {
        const PAGE_SIZE = 1000;
        const rows: Record<string, unknown>[] = [];
        for (let page = 0; page < 10; page++) {
          const from = page * PAGE_SIZE;
          const res = await supabase
            .from("products")
            .select(
              "id, slug, name, price_cop, stock, sku, short, description, kiara_tip, specs, image_url, images, category_id, brand_id, featured, active, quote_only, variant_label, variants, absorbed_by, custom_buttons, allowed_payment_method_ids, show_whatsapp, hide_default_cta, updated_at",
            )
            .order("slug")
            .range(from, from + PAGE_SIZE - 1);
          if (res.error) throw res.error;
          if (!res.data?.length) break;
          rows.push(...(res.data as unknown as Record<string, unknown>[]));
          if (res.data.length < PAGE_SIZE) break;
        }
        return rows;
      };

      const [rawProducts, catRes, brandRes] = await Promise.all([
        fetchAllProducts(),
        supabase
          .from("categories")
          .select("id, slug, name, parent_id, is_active, image_url")
          .order("sort_order"),
        supabase
          .from("brands")
          .select("id, slug, name, is_active, logo_url")
          .order("sort_order"),
      ]);

      if (catRes.error) throw catRes.error;
      if (brandRes.error) throw brandRes.error;

      const normalizedProducts: ExistingCatalogProduct[] = rawProducts.map((row) => ({
        id: String(row.id),
        slug: String(row.slug),
        name: String(row.name),
        price_cop: Number(row.price_cop ?? 0),
        stock: Number(row.stock ?? 0),
        sku: (row.sku as string | null) ?? null,
        short: String(row.short ?? ""),
        description: String(row.description ?? ""),
        kiara_tip: String(row.kiara_tip ?? ""),
        specs: Array.isArray(row.specs) ? (row.specs as ImportedSpec[]) : [],
        image_url: (row.image_url as string | null) ?? null,
        images: Array.isArray(row.images) ? (row.images as string[]) : [],
        category_id: (row.category_id as string | null) ?? null,
        brand_id: (row.brand_id as string | null) ?? null,
        featured: Boolean(row.featured),
        active: Boolean(row.active),
        quote_only: Boolean(row.quote_only),
        variant_label: String(row.variant_label ?? "Color"),
        variants: parseVariants(row.variants),
        raw_variants: row.variants,
        absorbed_by: (row.absorbed_by as string | null) ?? null,
        custom_buttons: row.custom_buttons,
        allowed_payment_method_ids: row.allowed_payment_method_ids,
        show_whatsapp: Boolean(row.show_whatsapp),
        hide_default_cta: Boolean(row.hide_default_cta),
        updated_at: (row.updated_at as string | null) ?? null,
      }));

      setProducts(normalizedProducts);
      setCategories((catRes.data ?? []) as AgentCategoryRef[]);
      setBrands((brandRes.data ?? []) as AgentBrandRef[]);
      setOverrides({});
      setHasScanned(true);
      toast.success(`Escaneo completado: ${normalizedProducts.length} productos revisados.`);
    } catch (err) {
      toast.error(`No se pudo escanear el catálogo: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  const runUndo = useCallback(async () => {
    if (!isSuperAdmin || !undoSnapshot) {
      setConfirmUndoOpen(false);
      return;
    }
    setUndoing(true);
    let restored = 0;
    const errors: string[] = [];
    const failedEntries: UndoSnapshotEntry[] = [];

    try {
      for (const entry of [...undoSnapshot.entries].reverse()) {
        const { data: liveRow, error: liveErr } = await supabase
          .from("products")
          .select("updated_at")
          .eq("id", entry.id)
          .single();
        if (liveErr) {
          errors.push(`${entry.label}: no se pudo verificar estado actual.`);
          failedEntries.push(entry);
          continue;
        }
        if (hasUpdatedAtConflict(entry.appliedUpdatedAt, liveRow?.updated_at)) {
          errors.push(`${entry.label}: fue editado manualmente después del lote; se omitió para no pisar tus cambios.`);
          failedEntries.push(entry);
          continue;
        }

        const { error: upErr } = await supabase
          .from("products")
          .update(entry.before as never)
          .eq("id", entry.id);
        if (upErr) {
          errors.push(`${entry.label}: ${upErr.message}`);
          failedEntries.push(entry);
        } else {
          restored++;
        }
      }

      if (failedEntries.length > 0) {
        const saved = saveUndoSnapshot({
          createdAt: undoSnapshot.createdAt,
          source: undoSnapshot.source,
          entries: failedEntries.reverse(),
        });
        setUndoSnapshot(saved);
      } else {
        clearUndoSnapshot();
        setUndoSnapshot(null);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["products"] }),
        runScan(),
      ]);

      if (errors.length > 0) {
        toast.warning(`Se revirtieron ${restored} producto(s). ${errors.length} omitido(s)/fallaron: ${errors[0]}`);
      } else {
        toast.success(`Último lote revertido correctamente (${restored} producto(s)).`);
      }
    } finally {
      setUndoing(false);
      setConfirmUndoOpen(false);
    }
  }, [isSuperAdmin, undoSnapshot, queryClient, runScan]);

  const report = useMemo(
    () =>
      auditCatalogProducts(products, {
        blockedTerms,
        legacyStorageHost: legacyHostInput.trim(),
        stripAllPlainUrls,
        removeBlockedLines,
      }),
    [products, blockedTerms, legacyHostInput, stripAllPlainUrls, removeBlockedLines],
  );

  const sqlAuditQuery = useMemo(() => buildCatalogAuditSqlQuery(blockedTerms), [blockedTerms]);

  const actionableFindings = useMemo(() => {
    return report.textAffectedProducts
      .map((finding) => {
        const res = buildUpdatePatchForProduct(finding, overrides[finding.productId], blockedTerms);
        return {
          finding,
          ...res,
          fieldCount: Object.keys(res.patch).length,
        };
      })
      .filter((entry) => entry.fieldCount > 0 || entry.error);
  }, [report.textAffectedProducts, overrides, blockedTerms]);

  function copySql() {
    void navigator.clipboard.writeText(sqlAuditQuery).then(
      () => toast.success("Consulta SQL SELECT de auditoría copiada."),
      () => toast.error("No se pudo copiar la consulta."),
    );
  }

  function updateOverride(productId: string, field: AuditFieldName, value: string) {
    setOverrides((prev) => ({
      ...prev,
      [productId]: {
        ...(prev[productId] ?? {}),
        [field]: value,
      },
    }));
  }

  function resetOverride(productId: string, field: AuditFieldName) {
    setOverrides((prev) => {
      const nextProd = { ...(prev[productId] ?? {}) };
      delete nextProd[field];
      return { ...prev, [productId]: nextProd };
    });
  }

  async function applySingleCleanup(finding: AuditProductFinding) {
    if (!isSuperAdmin) {
      toast.error("Solo un Super Admin puede guardar limpiezas.");
      return;
    }
    const { patch, error } = buildUpdatePatchForProduct(finding, overrides[finding.productId], blockedTerms);
    if (error) {
      toast.error(error);
      return;
    }
    if (Object.keys(patch).length === 0) {
      toast.info("No hay cambios de texto para aplicar en este producto.");
      return;
    }

    const current = products.find((p) => p.id === finding.productId);
    setBusyId(finding.productId);
    try {
      const { data: liveRow } = await supabase
        .from("products")
        .select("updated_at")
        .eq("id", finding.productId)
        .single();
      if (hasUpdatedAtConflict(current?.updated_at, liveRow?.updated_at)) {
        toast.error(`"${finding.name}" cambió en otro editor. Vuelve a escanear.`);
        return;
      }

      const { data: updated, error: upErr } = await supabase
        .from("products")
        .update(patch)
        .eq("id", finding.productId)
        .select("updated_at")
        .single();
      if (upErr) throw upErr;

      if (current) {
        const before: ProductUndoBeforeSnapshot = {};
        if ("short" in patch) before.short = current.short;
        if ("description" in patch) before.description = current.description;
        if ("kiara_tip" in patch) before.kiara_tip = current.kiara_tip;
        if ("specs" in patch) before.specs = current.specs;
        handleSaveUndo({
          createdAt: new Date().toISOString(),
          source: "cleanup",
          entries: [
            {
              id: current.id,
              label: current.name,
              appliedUpdatedAt: updated?.updated_at ?? null,
              before,
            },
          ],
        });
      }

      setProducts((prev) =>
        prev.map((p) =>
          p.id === finding.productId
            ? { ...p, ...patch, updated_at: updated?.updated_at ?? p.updated_at }
            : p,
        ),
      );
      setOverrides((prev) => {
        const next = { ...prev };
        delete next[finding.productId];
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      toast.success(`Limpieza guardada en "${finding.name}" con respaldo para Deshacer.`);
    } catch (err) {
      toast.error(`Error al guardar "${finding.name}": ${(err as Error).message}`);
    } finally {
      setBusyId(null);
      setSingleConfirmTarget(null);
    }
  }

  async function applyBulkCleanups() {
    if (!isSuperAdmin) {
      toast.error("Solo un Super Admin puede aplicar limpiezas en lote.");
      return;
    }
    const invalid = actionableFindings.find((a) => a.error);
    if (invalid?.error) {
      toast.error(invalid.error);
      setBulkConfirmOpen(false);
      return;
    }
    const queue = actionableFindings.filter((a) => a.fieldCount > 0);
    if (!queue.length) {
      setBulkConfirmOpen(false);
      return;
    }

    setBulkBusy(true);
    let okCount = 0;
    const succeededIds = new Set<string>();
    const snapshotEntries: UndoSnapshotEntry[] = [];
    const errors: string[] = [];

    try {
      for (const entry of queue) {
        const current = products.find((p) => p.id === entry.finding.productId);
        const { data: liveRow } = await supabase
          .from("products")
          .select("updated_at")
          .eq("id", entry.finding.productId)
          .single();
        if (hasUpdatedAtConflict(current?.updated_at, liveRow?.updated_at)) {
          errors.push(`${entry.finding.name}: cambió en otro editor`);
          continue;
        }
        const { data: updated, error: upErr } = await supabase
          .from("products")
          .update(entry.patch)
          .eq("id", entry.finding.productId)
          .select("updated_at")
          .single();
        if (upErr) {
          errors.push(`${entry.finding.slug}: ${upErr.message}`);
          continue;
        }
        okCount++;
        succeededIds.add(entry.finding.productId);
        if (current) {
          const before: ProductUndoBeforeSnapshot = {};
          if ("short" in entry.patch) before.short = current.short;
          if ("description" in entry.patch) before.description = current.description;
          if ("kiara_tip" in entry.patch) before.kiara_tip = current.kiara_tip;
          if ("specs" in entry.patch) before.specs = current.specs;
          snapshotEntries.push({
            id: current.id,
            label: current.name,
            appliedUpdatedAt: updated?.updated_at ?? null,
            before,
          });
        }
        setProducts((prev) =>
          prev.map((p) =>
            p.id === entry.finding.productId
              ? { ...p, ...entry.patch, updated_at: updated?.updated_at ?? p.updated_at }
              : p,
          ),
        );
      }

      if (snapshotEntries.length > 0) {
        handleSaveUndo({
          createdAt: new Date().toISOString(),
          source: "cleanup",
          entries: snapshotEntries,
        });
      }
      setOverrides((prev) => {
        const next = { ...prev };
        succeededIds.forEach((id) => delete next[id]);
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      if (errors.length > 0) {
        toast.warning(`Se limpiaron ${okCount} producto(s). ${errors.length} omitido(s)/fallaron: ${errors[0]}`);
      } else {
        toast.success(`Limpieza segura completada en ${okCount} producto(s) con respaldo para Deshacer.`);
      }
    } finally {
      setBulkBusy(false);
      setBulkConfirmOpen(false);
    }
  }

  const singleConfirmCount = singleConfirmTarget
    ? Object.keys(
        buildUpdatePatchForProduct(singleConfirmTarget, overrides[singleConfirmTarget.productId], blockedTerms)
          .patch,
      ).length
    : 0;

  const actionableCleanupCount = actionableFindings.filter((a) => a.fieldCount > 0).length;
  const cleanupSummary = hasScanned
    ? report.textAffectedProducts.length > 0
      ? `${report.textAffectedProducts.length} producto(s) afectado(s)`
      : "0 menciones"
    : "Disponible tras escanear";

  const termsSummary = `${blockedTerms.length} término(s) · ${legacyHostInput.trim() || "sin host"}`;

  const additionalConfigSection = (
    <div className="space-y-3 pt-4">
      <h3 className="px-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        Configuración adicional
      </h3>

      <AuditAccordionRow
        id="audit-row-bot-llm"
        icon={Bot}
        title="Proveedor de IA del bot"
        summary={isSuperAdmin ? llmSummary : "Solo Super Admin"}
        isOpen={llmRowOpen}
        onToggle={() => setLlmRowOpen((v) => !v)}
      >
        <CatalogBotLlmPanel onSummaryChange={setLlmSummary} />
      </AuditAccordionRow>

      <AuditAccordionRow
        id="audit-row-terms"
        icon={SlidersHorizontal}
        title="Proveedores bloqueados y host antiguo"
        summary={termsSummary}
        isOpen={termsRowOpen}
        onToggle={() => setTermsRowOpen((v) => !v)}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="audit-terms" className="text-xs font-medium">
              Marcas o dominios de proveedores (separados por coma)
            </Label>
            <Input
              id="audit-terms"
              value={termsInput}
              onChange={(e) => setTermsInput(e.target.value)}
              placeholder="zuluprints, suluprints"
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="audit-legacy-host" className="text-xs font-medium">
              Host de storage antiguo a detectar
            </Label>
            <Input
              id="audit-legacy-host"
              value={legacyHostInput}
              onChange={(e) => setLegacyHostInput(e.target.value)}
              placeholder="pizulwniobctfiedefiu.supabase.co"
              className="h-8 font-mono text-xs"
            />
          </div>
        </div>
      </AuditAccordionRow>
    </div>
  );

  const cleanupRow = (
    <AuditAccordionRow
      id="audit-row-cleanup"
      badgeNumber={4}
      icon={Sparkles}
      title="Limpieza de proveedores"
      summary={cleanupSummary}
      highlightSummary={hasScanned && report.textAffectedProducts.length > 0}
      isOpen={expandedSections.has("cleanup")}
      onToggle={() => toggleSection("cleanup")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/15 p-3 text-xs">
        <div className="flex flex-wrap items-center gap-5">
          <div className="flex items-center gap-2">
            <Switch
              id="audit-strip-all-urls"
              checked={stripAllPlainUrls}
              onCheckedChange={setStripAllPlainUrls}
            />
            <Label htmlFor="audit-strip-all-urls" className="cursor-pointer font-normal">
              Quitar cualquier URL suelta en texto
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="audit-remove-lines"
              checked={removeBlockedLines}
              onCheckedChange={setRemoveBlockedLines}
            />
            <Label htmlFor="audit-remove-lines" className="cursor-pointer font-normal">
              Proponer quitar líneas con menciones de proveedor
            </Label>
          </div>
        </div>
        {isSuperAdmin && actionableCleanupCount > 0 && (
          <Button
            type="button"
            size="sm"
            disabled={bulkBusy || Boolean(busyId)}
            onClick={() => setBulkConfirmOpen(true)}
            className="gap-1.5 bg-[var(--brand-teal-deep)] text-xs font-semibold text-white hover:opacity-90"
          >
            {bulkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            Limpiar {actionableCleanupCount} producto(s)
          </Button>
        )}
      </div>

      {!isSuperAdmin && (
        <p className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
          <Database className="h-3.5 w-3.5" />
          Solo lectura: se requiere Super Admin para guardar limpiezas.
        </p>
      )}

      {report.textAffectedProducts.length === 0 ? (
        <p className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          No hay menciones de proveedores ni URLs sueltas en textos.
        </p>
      ) : (
        <div className="divide-y divide-border rounded-xl border border-border px-4">
          {report.textAffectedProducts.map((finding) => {
            const isOpen = Boolean(expandedIds[finding.productId]);
            const { patch, error: patchError, remainingMentions } = buildUpdatePatchForProduct(
              finding,
              overrides[finding.productId],
              blockedTerms,
            );
            const changedCount = Object.keys(patch).length;

            return (
              <div key={finding.productId} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                    <p className="font-semibold text-foreground">
                      {finding.name}
                      {!finding.active ? " (Inactivo)" : ""}
                      {finding.absorbedBy ? " (Absorbido)" : ""}
                    </p>
                    <p className="text-muted-foreground tabular-nums">
                      <span className="font-mono">{finding.slug}</span>
                      {finding.matchedTerms.length > 0 ? ` · ${finding.matchedTerms.join(", ")}` : ""}
                      {finding.plainUrls.length > 0 ? ` · ${finding.plainUrls.length} URL(s)` : ""}
                      {finding.variantTextHits > 0 ? ` · ${finding.variantTextHits} variante(s) con coincidencia` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isSuperAdmin && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={changedCount === 0 || busyId === finding.productId || bulkBusy}
                        onClick={() => setSingleConfirmTarget(finding)}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        Aplicar ({changedCount})
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setExpandedIds((prev) => ({ ...prev, [finding.productId]: !isOpen }))
                      }
                      className="h-7 gap-1 px-2.5 text-[11px]"
                    >
                      {isOpen ? <>Ocultar <ChevronUp className="h-3 w-3" /></> : <>Revisar <ChevronDown className="h-3 w-3" /></>}
                    </Button>
                  </div>
                </div>

                {patchError && (
                  <p className="mt-1.5 flex items-center gap-1 text-xs text-destructive">
                    <AlertTriangle className="h-3.5 w-3.5" /> {patchError}
                  </p>
                )}
                {remainingMentions.length > 0 && (
                  <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                    Revisión manual sugerida (mención restante): {remainingMentions.join(", ")}
                  </p>
                )}

                {isOpen && (
                  <div className="mt-3 space-y-3 border-t border-border pt-3">
                    {finding.fieldChanges.map((ch) => {
                      const manual = overrides[finding.productId]?.[ch.field];
                      const effectiveAfter = manual !== undefined ? manual : ch.after;
                      return (
                        <div key={ch.field} className="space-y-1.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{FIELD_LABELS[ch.field]}</span>
                            {manual !== undefined && (
                              <button
                                type="button"
                                className="text-[11px] text-muted-foreground underline"
                                onClick={() => resetOverride(finding.productId, ch.field)}
                              >
                                Restaurar propuesta
                              </button>
                            )}
                          </div>
                          <div className="grid gap-2.5 md:grid-cols-2">
                            <Textarea
                              readOnly
                              value={ch.before}
                              rows={Math.min(7, Math.max(3, ch.before.split("\n").length))}
                              className="bg-muted/30 font-mono text-xs"
                            />
                            <Textarea
                              value={effectiveAfter}
                              onChange={(e) => updateOverride(finding.productId, ch.field, e.target.value)}
                              rows={Math.min(7, Math.max(3, effectiveAfter.split("\n").length))}
                              className="font-mono text-xs"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </AuditAccordionRow>
  );

  return (
    <div className="space-y-4">
      {/* Cabecera estilo "Contenido del Sitio" */}
      <div className="rounded-2xl border border-border bg-card p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2.5 text-xl font-black tracking-tight text-foreground sm:text-2xl">
              <ShieldCheck className="h-6 w-6 shrink-0 text-primary" />
              Auditoría y Bot de Productos
            </h2>
            <p className="text-sm text-muted-foreground">
              Haz clic en cualquier sección para desplegar sus controles o configura la IA del bot abajo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isSuperAdmin && undoSnapshot && (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={undoing}
                  onClick={() => setConfirmUndoOpen(true)}
                  className="gap-1.5 text-xs font-medium"
                  title={undoSnapshot.persisted ? "Restaurar último lote" : "Respaldo disponible solo en esta sesión"}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Deshacer ({undoSnapshot.entries.length})
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Descartar respaldo"
                  className="h-8 w-8 text-muted-foreground"
                  onClick={handleClearUndo}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={copySql}
              className="gap-1.5 text-xs"
            >
              <Copy className="h-3.5 w-3.5" /> SQL SELECT
            </Button>
            <Button
              type="button"
              disabled={loading}
              onClick={() => void runScan()}
              className="gap-1.5 bg-[var(--brand-wine)] text-xs font-semibold text-white hover:opacity-90"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              {hasScanned ? "Volver a escanear" : "Escanear productos"}
            </Button>
          </div>
        </div>
        {isSuperAdmin && undoSnapshot && !undoSnapshot.persisted && (
          <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">
            Respaldo para Deshacer disponible solo mientras no recargues esta pestaña.
          </p>
        )}
      </div>

      {hasScanned ? (
        <StoreAgentSection
          products={products}
          categories={categories}
          brands={brands}
          legacyStorageHost={legacyHostInput.trim()}
          blockedTerms={blockedTerms}
          onRefreshStore={runScan}
          onSaveUndo={handleSaveUndo}
          expandedSections={expandedSections}
          onToggleSection={toggleSection}
          onExpandSection={expandSection}
          cleanupRow={cleanupRow}
          additionalConfigSection={additionalConfigSection}
          onOpenCleanupForProduct={(productId) => {
            expandSection("cleanup");
            setExpandedIds((prev) => ({ ...prev, [productId]: true }));
            window.setTimeout(() => {
              document.getElementById("audit-row-cleanup")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }, 80);
          }}
        />
      ) : (
        <div className="space-y-3">
          <AuditAccordionRow
            badgeNumber={1}
            icon={Search}
            title="Escanear y filtrar productos"
            summary='Pulsa "Escanear productos"'
            isOpen={expandedSections.has("scan")}
            onToggle={() => toggleSection("scan")}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <p className="text-muted-foreground">
                Escanea tu catálogo para detectar textos faltantes, fotos ausentes o en storage antiguo, botones raros, inventario en cero y menciones de proveedores.
              </p>
              <Button
                type="button"
                size="sm"
                disabled={loading}
                onClick={() => void runScan()}
                className="gap-1.5 bg-[var(--brand-wine)] text-xs font-semibold text-white hover:opacity-90"
              >
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                Escanear productos
              </Button>
            </div>
          </AuditAccordionRow>

          <AuditAccordionRow
            badgeNumber={2}
            icon={FolderOpen}
            title="Carpeta en desorden"
            summary="Disponible tras escanear"
            isOpen={expandedSections.has("folder")}
            onToggle={() => toggleSection("folder")}
          >
            <p className="text-xs text-muted-foreground">
              Escanea primero tus productos para que podamos emparejar archivos locales (CSV, TSV, JSON, TXT, MD y fotos) por SKU, nombre o variante.
            </p>
          </AuditAccordionRow>

          <AuditAccordionRow
            badgeNumber={3}
            icon={ClipboardCheck}
            title="Bandeja de aprobación"
            summary="Sin cambios pendientes"
            isOpen={expandedSections.has("proposals")}
            onToggle={() => toggleSection("proposals")}
          >
            <p className="text-xs text-muted-foreground">
              Aquí aparecerá la revisión Antes / Después de cualquier propuesta antes de escribir en Supabase.
            </p>
          </AuditAccordionRow>

          <AuditAccordionRow
            badgeNumber={4}
            icon={Sparkles}
            title="Limpieza de proveedores"
            summary="Disponible tras escanear"
            isOpen={expandedSections.has("cleanup")}
            onToggle={() => toggleSection("cleanup")}
          >
            <p className="text-xs text-muted-foreground">
              Escanea tus productos para revisar menciones de marcas/dominios externos o URLs sueltas en descripciones y especificaciones.
            </p>
          </AuditAccordionRow>

          {additionalConfigSection}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(singleConfirmTarget)}
        onOpenChange={(open) => !open && setSingleConfirmTarget(null)}
        title="Confirmar limpieza de texto"
        description={
          singleConfirmTarget
            ? `Se actualizarán ${singleConfirmCount} campo(s) en "${singleConfirmTarget.name}" con respaldo para Deshacer.`
            : undefined
        }
        confirmLabel="Guardar cambios"
        cancelLabel="Cancelar"
        variant="default"
        busy={Boolean(busyId)}
        onConfirm={() => {
          if (singleConfirmTarget) return applySingleCleanup(singleConfirmTarget);
        }}
      />

      <ConfirmDialog
        open={bulkConfirmOpen}
        onOpenChange={setBulkConfirmOpen}
        title="Confirmar limpieza en lote"
        description={`Se limpiarán los textos con cambios en ${actionableFindings.filter((a) => a.fieldCount > 0).length} producto(s). Se guardará respaldo previo para Deshacer.`}
        confirmLabel="Aplicar limpieza"
        cancelLabel="Cancelar"
        variant="default"
        busy={bulkBusy}
        onConfirm={applyBulkCleanups}
      />

      <ConfirmDialog
        open={confirmUndoOpen}
        onOpenChange={setConfirmUndoOpen}
        title="Deshacer último lote"
        description={
          undoSnapshot
            ? `Se restaurarán ${undoSnapshot.entries.length} producto(s) al estado exacto previo. Si alguno fue editado manualmente después, se omitirá para no sobrescribir tus cambios.`
            : undefined
        }
        confirmLabel="Revertir"
        cancelLabel="Cancelar"
        variant="default"
        busy={undoing}
        onConfirm={runUndo}
      />
    </div>
  );
}
