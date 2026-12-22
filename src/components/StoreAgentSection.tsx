import React, { useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ExistingCatalogProduct, ImportedSpec } from "@/lib/catalog-importer";
import {
  AGENT_PRODUCT_BATCH_SIZE,
  clearUndoSnapshot,
  diagnoseStore,
  getDefaultSiteContentSection,
  loadUndoSnapshot,
  sanitizeEditedProposalValue,
  saveUndoSnapshot,
  type AgentBrandRef,
  type AgentCategoryRef,
  type AgentMenuItemRef,
  type AgentServiceRef,
  type AgentSiteContentRow,
  type AllowedMenuUpdateField,
  type AllowedProductField,
  type StoreAgentProposal,
  type UndoSnapshot,
  type UndoSnapshotEntry,
} from "@/lib/store-agent";
import { runStoreAgentTask } from "@/lib/store-agent.functions";

type StoreAgentSectionProps = {
  products: ExistingCatalogProduct[];
  categories: AgentCategoryRef[];
  brands: AgentBrandRef[];
  menuItems: AgentMenuItemRef[];
  services: AgentServiceRef[];
  siteContent: AgentSiteContentRow[];
  legacyStorageHost: string;
  blockedTerms?: string[];
  onRefreshStore: () => Promise<void>;
};

const QUICK_COMMANDS: {
  label: string;
  mode: "site_and_menu" | "products_batch";
  prompt: string;
}[] = [
  {
    label: "Textos cortados y SEO",
    mode: "site_and_menu",
    prompt:
      "Corrige textos cortados o con ortografía por revisar en Nosotros, Portafolio y SEO de Servicios, y completa subtítulos vacíos de tienda y cotizador sin inventar datos de contacto.",
  },
  {
    label: "Revisar menús",
    mode: "site_and_menu",
    prompt:
      "Revisa todos los ítems del menú actual. Sugiere mejorar etiquetas o desactivar temporalmente los enlaces que apunten a categorías vacías sin borrar ningún ítem.",
  },
  {
    label: "Completar 5 productos",
    mode: "products_batch",
    prompt:
      "Completa short, mejora description si es muy corta, redacta kiara_tip práctico y extrae specs solo verificables desde la información real del producto. Asigna category_id/brand_id únicamente si faltan y coinciden con exactitud.",
  },
];

type NarrowProductPatch = {
  short?: string;
  description?: string;
  kiara_tip?: string;
  specs?: ImportedSpec[];
  category_id?: string | null;
  brand_id?: string | null;
};

type NarrowMenuPatch = {
  label?: string;
  display_order?: number;
  is_active?: boolean;
};

function proposalBadge(p: StoreAgentProposal): { label: string; target: string } {
  if (p.kind === "product_update") return { label: `Producto · ${p.field}`, target: p.name };
  if (p.kind === "site_content_update") return { label: "Página / SEO", target: p.key };
  if (p.kind === "menu_update") return { label: `Menú · ${p.field}`, target: p.label };
  return { label: "Nuevo menú", target: p.label };
}

export function StoreAgentSection({
  products,
  categories,
  brands,
  menuItems,
  services,
  siteContent,
  legacyStorageHost,
  blockedTerms,
  onRefreshStore,
}: StoreAgentSectionProps) {
  const { isSuperAdmin } = useAuth();
  const queryClient = useQueryClient();
  const fnRunAgent = useServerFn(runStoreAgentTask);

  const [agentMode, setAgentMode] = useState<"site_and_menu" | "products_batch">("site_and_menu");
  const [batchIndex, setBatchIndex] = useState(0);
  const [instruction, setInstruction] = useState(QUICK_COMMANDS[0].prompt);
  const [running, setRunning] = useState(false);
  const [providerUsed, setProviderUsed] = useState<string | null>(null);
  const [rejectedInfo, setRejectedInfo] = useState<{ count: number; reasons: string[] } | null>(null);

  const [proposals, setProposals] = useState<StoreAgentProposal[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [editedAfter, setEditedAfter] = useState<Record<string, string>>({});

  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [applying, setApplying] = useState(false);

  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(() => loadUndoSnapshot());
  const [confirmUndoOpen, setConfirmUndoOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const diagnosis = useMemo(
    () =>
      diagnoseStore({
        products,
        categories,
        brands,
        menuItems,
        services,
        siteContent,
        legacyStorageHost,
      }),
    [products, categories, brands, menuItems, services, siteContent, legacyStorageHost],
  );

  const totalBatches = Math.max(
    1,
    Math.ceil(diagnosis.productIdsNeedingText.length / AGENT_PRODUCT_BATCH_SIZE),
  );
  const safeBatchIndex = Math.min(batchIndex, totalBatches - 1);
  const currentBatchIds = useMemo(
    () =>
      diagnosis.productIdsNeedingText.slice(
        safeBatchIndex * AGENT_PRODUCT_BATCH_SIZE,
        (safeBatchIndex + 1) * AGENT_PRODUCT_BATCH_SIZE,
      ),
    [diagnosis.productIdsNeedingText, safeBatchIndex],
  );

  const catNameById = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories],
  );
  const brandNameById = useMemo(
    () => new Map(brands.map((b) => [b.id, b.name])),
    [brands],
  );
  const menuLabelById = useMemo(
    () => new Map(menuItems.map((m) => [m.id, m.label])),
    [menuItems],
  );
  const activeCategoryIds = useMemo(
    () => new Set(categories.filter((c) => c.is_active).map((c) => c.id)),
    [categories],
  );
  const activeBrandIds = useMemo(
    () => new Set(brands.filter((b) => b.is_active).map((b) => b.id)),
    [brands],
  );

  const selectedProposals = useMemo(
    () => proposals.filter((p) => selectedIds[p.id]),
    [proposals, selectedIds],
  );

  async function invokeAgent(
    mode: "site_and_menu" | "products_batch",
    promptText: string,
    productIds?: string[],
  ) {
    if (!isSuperAdmin) {
      toast.error("Solo un Super Admin puede ejecutar el Agente de Configuración.");
      return;
    }
    const cleanPrompt = promptText.trim();
    if (cleanPrompt.length < 3) {
      toast.error("Escribe una instrucción clara para el agente.");
      return;
    }

    setAgentMode(mode);
    setInstruction(cleanPrompt);
    setRunning(true);
    try {
      const res = await fnRunAgent({
        data: {
          mode,
          instruction: cleanPrompt,
          productIds: mode === "products_batch" ? productIds : undefined,
          blockedTerms: blockedTerms?.length ? blockedTerms.slice(0, 30) : undefined,
        },
      });
      setProposals(res.proposals);
      setProviderUsed(res.providerUsed);
      setRejectedInfo(
        res.rejectedCount > 0
          ? { count: res.rejectedCount, reasons: res.rejectedReasons }
          : null,
      );
      const defaultSelected: Record<string, boolean> = {};
      for (const prop of res.proposals) {
        const autoSafe =
          !prop.needsReview &&
          prop.confidence === "alta" &&
          prop.kind !== "menu_create" &&
          prop.kind !== "menu_update" &&
          !(prop.kind === "product_update" && prop.field === "specs");
        defaultSelected[prop.id] = autoSafe;
      }
      setSelectedIds(defaultSelected);
      setEditedAfter({});

      if (res.proposals.length === 0) {
        toast.info(
          res.rejectedCount > 0
            ? `La IA no dejó propuestas válidas (${res.rejectedCount} bloqueadas por seguridad).`
            : "La IA no encontró cambios necesarios para esa instrucción.",
        );
      } else {
        toast.success(
          `${res.proposals.length} propuesta(s) listas para revisión (${res.providerUsed}).`,
        );
      }
    } catch (err) {
      toast.error(`No se pudo ejecutar el agente: ${(err as Error).message}`);
    } finally {
      setRunning(false);
    }
  }

  async function applySelectedProposals() {
    if (!isSuperAdmin || selectedProposals.length === 0) {
      setConfirmApplyOpen(false);
      return;
    }

    setApplying(true);
    const snapshotEntries: UndoSnapshotEntry[] = [];
    const succeededIds = new Set<string>();
    const errors: string[] = [];
    let appliedCount = 0;

    try {
      const prodById = new Map(products.map((p) => [p.id, p]));
      const scByKey = new Map(siteContent.map((r) => [r.key, r]));
      const menuById = new Map(menuItems.map((m) => [m.id, m]));
      const editCtx = { activeCategoryIds, activeBrandIds, blockedTerms };

      // Agrupamos updates de productos por ID para una sola escritura limpia por fila.
      const productUpdates = new Map<
        string,
        { patch: NarrowProductPatch; label: string; propIds: string[] }
      >();

      for (const prop of selectedProposals) {
        const hasEdit = editedAfter[prop.id] !== undefined;
        const rawCandidate = hasEdit
          ? editedAfter[prop.id]
          : prop.kind === "menu_create"
            ? prop.label
            : prop.after;

        const validated = sanitizeEditedProposalValue(prop, rawCandidate, editCtx);
        if (!validated.ok) {
          errors.push(validated.error);
          continue;
        }

        if (prop.kind === "product_update") {
          const current = prodById.get(prop.productId);
          if (!current || !current.active || current.absorbed_by) {
            errors.push(`${prop.slug}: producto inactivo, absorbido o no encontrado`);
            continue;
          }
          const bucket = productUpdates.get(prop.productId) ?? {
            patch: {},
            label: prop.name,
            propIds: [],
          };

          if (prop.field === "specs") {
            bucket.patch.specs = validated.value as ImportedSpec[];
          } else if (prop.field === "category_id") {
            bucket.patch.category_id = validated.value as string | null;
          } else if (prop.field === "brand_id") {
            bucket.patch.brand_id = validated.value as string | null;
          } else {
            bucket.patch[prop.field] = validated.value as string;
          }
          bucket.propIds.push(prop.id);
          productUpdates.set(prop.productId, bucket);
          continue;
        }

        if (prop.kind === "site_content_update") {
          const prev = scByKey.get(prop.key);
          const section = prev?.section ?? prop.section ?? getDefaultSiteContentSection(prop.key);
          const { error: scErr } = await supabase
            .from("site_content")
            .upsert(
              {
                key: prop.key,
                value: String(validated.value),
                section,
              },
              { onConflict: "key" },
            );
          if (scErr) {
            errors.push(`site_content.${prop.key}: ${scErr.message}`);
            continue;
          }
          snapshotEntries.push({
            table: "site_content",
            action: "upsert",
            key: prop.key,
            section,
            existed: Boolean(prev),
            beforeValue: prev?.value ?? "",
            label: prop.key,
          });
          succeededIds.add(prop.id);
          appliedCount++;
          continue;
        }

        if (prop.kind === "menu_update") {
          const prev = menuById.get(prop.menuItemId);
          if (!prev) {
            errors.push(`menu.${prop.label}: ítem no encontrado`);
            continue;
          }
          const patch: NarrowMenuPatch = {};
          const before: Partial<Record<AllowedMenuUpdateField, unknown>> = {};

          if (prop.field === "label") {
            patch.label = validated.value as string;
            before.label = prev.label;
          } else if (prop.field === "display_order") {
            patch.display_order = validated.value as number;
            before.display_order = prev.display_order;
          } else {
            patch.is_active = validated.value as boolean;
            before.is_active = prev.is_active;
          }

          const { error: mErr } = await supabase
            .from("menu_items")
            .update(patch)
            .eq("id", prop.menuItemId);
          if (mErr) {
            errors.push(`menu.${prop.label}: ${mErr.message}`);
            continue;
          }
          snapshotEntries.push({
            table: "menu_items",
            action: "update",
            id: prop.menuItemId,
            label: prop.label,
            before,
          });
          succeededIds.add(prop.id);
          appliedCount++;
          continue;
        }

        if (prop.kind === "menu_create") {
          const safeLabel = validated.value as string;
          const { data: inserted, error: iErr } = await supabase
            .from("menu_items")
            .insert({
              label: safeLabel,
              slug: prop.slug,
              parent_id: prop.parent_id,
              display_order: prop.display_order,
              target_kind: prop.target_kind,
              category_id: prop.category_id,
              service_anchor: prop.service_anchor,
              site_page: prop.site_page,
              is_active: true,
              link_type: null,
              link_value: null,
            })
            .select("id")
            .single();
          if (iErr || !inserted?.id) {
            errors.push(`menu_create.${safeLabel}: ${iErr?.message ?? "sin id"}`);
            continue;
          }
          snapshotEntries.push({
            table: "menu_items",
            action: "insert",
            id: inserted.id,
            label: safeLabel,
          });
          succeededIds.add(prop.id);
          appliedCount++;
        }
      }

      // Ejecutar updates agrupados de productos guardando snapshot previo exacto.
      for (const [productId, { patch, label, propIds }] of productUpdates.entries()) {
        const current = prodById.get(productId);
        if (!current || Object.keys(patch).length === 0) continue;
        const { error: pErr } = await supabase
          .from("products")
          .update(patch)
          .eq("id", productId);
        if (pErr) {
          errors.push(`${label}: ${pErr.message}`);
          continue;
        }
        const before: Partial<Record<AllowedProductField, unknown>> = {};
        if ("short" in patch) before.short = current.short;
        if ("description" in patch) before.description = current.description;
        if ("kiara_tip" in patch) before.kiara_tip = current.kiara_tip;
        if ("specs" in patch) before.specs = current.specs;
        if ("category_id" in patch) before.category_id = current.category_id;
        if ("brand_id" in patch) before.brand_id = current.brand_id;
        snapshotEntries.push({
          table: "products",
          action: "update",
          id: productId,
          label,
          before,
        });
        propIds.forEach((id) => succeededIds.add(id));
        appliedCount++;
      }

      let snapshotSaved = true;
      if (snapshotEntries.length > 0) {
        const snap: UndoSnapshot = {
          createdAt: new Date().toISOString(),
          entries: snapshotEntries,
        };
        snapshotSaved = saveUndoSnapshot(snap);
        setUndoSnapshot(snap);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["products"] }),
        queryClient.invalidateQueries({ queryKey: ["menu_items"] }),
        queryClient.invalidateQueries({ queryKey: ["site_content"] }),
        onRefreshStore(),
      ]);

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

      if (errors.length > 0) {
        toast.warning(
          `Se aplicaron ${appliedCount} cambio(s). ${errors.length} quedaron pendientes: ${errors[0]}`,
        );
      } else if (!snapshotSaved) {
        toast.warning(
          `Se aplicaron ${appliedCount} cambio(s), pero el navegador bloqueó guardar el respaldo local para Deshacer.`,
        );
      } else {
        toast.success(`Se aplicaron ${appliedCount} cambio(s) con respaldo para Deshacer.`);
      }
    } finally {
      setApplying(false);
      setConfirmApplyOpen(false);
    }
  }

  async function runUndo() {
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
        if (entry.table === "products") {
          const patch: NarrowProductPatch = {};
          if ("short" in entry.before) patch.short = String(entry.before.short ?? "");
          if ("description" in entry.before) patch.description = String(entry.before.description ?? "");
          if ("kiara_tip" in entry.before) patch.kiara_tip = String(entry.before.kiara_tip ?? "");
          if ("specs" in entry.before) patch.specs = (entry.before.specs ?? []) as ImportedSpec[];
          if ("category_id" in entry.before) patch.category_id = (entry.before.category_id as string | null) ?? null;
          if ("brand_id" in entry.before) patch.brand_id = (entry.before.brand_id as string | null) ?? null;
          const { error } = await supabase.from("products").update(patch).eq("id", entry.id);
          if (error) {
            errors.push(`${entry.label}: ${error.message}`);
            failedEntries.push(entry);
          } else restored++;
        } else if (entry.table === "site_content") {
          if (entry.existed) {
            const { error } = await supabase
              .from("site_content")
              .upsert(
                { key: entry.key, value: entry.beforeValue, section: entry.section },
                { onConflict: "key" },
              );
            if (error) {
              errors.push(`${entry.key}: ${error.message}`);
              failedEntries.push(entry);
            } else restored++;
          } else {
            const { error } = await supabase.from("site_content").delete().eq("key", entry.key);
            if (error) {
              errors.push(`${entry.key}: ${error.message}`);
              failedEntries.push(entry);
            } else restored++;
          }
        } else if (entry.table === "menu_items" && entry.action === "update") {
          const patch: NarrowMenuPatch = {};
          if ("label" in entry.before) patch.label = String(entry.before.label ?? "");
          if ("display_order" in entry.before) patch.display_order = Number(entry.before.display_order ?? 0);
          if ("is_active" in entry.before) patch.is_active = Boolean(entry.before.is_active);
          const { error } = await supabase.from("menu_items").update(patch).eq("id", entry.id);
          if (error) {
            errors.push(`${entry.label}: ${error.message}`);
            failedEntries.push(entry);
          } else restored++;
        } else if (entry.table === "menu_items" && entry.action === "insert") {
          // Proteger contra ON DELETE CASCADE de menu_items_parent_id_fkey si ya tiene submenús.
          const { data: children, error: childErr } = await supabase
            .from("menu_items")
            .select("id")
            .eq("parent_id", entry.id)
            .limit(1);
          if (childErr) {
            errors.push(`${entry.label}: no se pudo verificar submenús (${childErr.message})`);
            failedEntries.push(entry);
            continue;
          }
          if (children && children.length > 0) {
            errors.push(`${entry.label}: tiene submenús asociados; elimínalos o muévelos en /panel/menu antes de revertir.`);
            failedEntries.push(entry);
            continue;
          }
          const { error } = await supabase.from("menu_items").delete().eq("id", entry.id);
          if (error) {
            errors.push(`${entry.label}: ${error.message}`);
            failedEntries.push(entry);
          } else restored++;
        }
      }

      if (failedEntries.length > 0) {
        const remaining: UndoSnapshot = {
          createdAt: undoSnapshot.createdAt,
          entries: failedEntries.reverse(),
        };
        saveUndoSnapshot(remaining);
        setUndoSnapshot(remaining);
      } else {
        clearUndoSnapshot();
        setUndoSnapshot(null);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["products"] }),
        queryClient.invalidateQueries({ queryKey: ["menu_items"] }),
        queryClient.invalidateQueries({ queryKey: ["site_content"] }),
        onRefreshStore(),
      ]);

      if (errors.length > 0) {
        toast.warning(
          `Se revirtieron ${restored} cambio(s). ${errors.length} quedaron en el respaldo: ${errors[0]}`,
        );
      } else {
        toast.success(`Último lote revertido correctamente (${restored} registro(s)).`);
      }
    } finally {
      setUndoing(false);
      setConfirmUndoOpen(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Semáforo general */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-border bg-card">
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">Salud general</p>
            <p
              className={`mt-1 text-2xl font-black ${
                diagnosis.score >= 80
                  ? "text-emerald-600 dark:text-emerald-400"
                  : diagnosis.score >= 55
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-destructive"
              }`}
            >
              {diagnosis.score}/100
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {diagnosis.editableIssues.length} área(s) mejorables · {diagnosis.readOnlyAlerts.length} alerta(s)
            </p>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">Productos incompletos</p>
            <p className="mt-1 text-2xl font-black text-foreground">
              {diagnosis.productIdsNeedingText.length}
              <span className="text-sm font-medium text-muted-foreground">
                {" "}
                / {diagnosis.totals.activeProducts}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {diagnosis.totals.missingShort} sin short · {diagnosis.totals.missingSpecs} sin specs
            </p>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">Menús y categorías</p>
            <p className="mt-1 text-2xl font-black text-foreground">
              {diagnosis.totals.menuItems}
              <span className="text-sm font-medium text-muted-foreground"> ítems</span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {diagnosis.totals.brokenMenuItems} rotos · {diagnosis.totals.menuItemsToEmptyCategory} vacíos
            </p>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardContent className="p-4">
            <p className="text-xs font-medium text-muted-foreground">Textos de página / SEO</p>
            <p className="mt-1 text-2xl font-black text-foreground">
              {diagnosis.totals.emptySafeContentKeys.length +
                diagnosis.totals.suspiciousContentKeys.length}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {diagnosis.totals.suspiciousContentKeys.length} por corregir ·{" "}
              {diagnosis.totals.emptySafeContentKeys.length} vacíos
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Hallazgos accionables vs alertas blindadas */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="rounded-3xl border-border">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base font-black">
              <Sparkles className="h-4 w-4 text-[var(--brand-orange)]" />
              Corregible por el agente ({diagnosis.editableIssues.length})
            </CardTitle>
            <CardDescription className="text-xs">
              Solo propone cambios en textos seguros, SEO, menús y taxonomía vacía. Nada se guarda sin tu confirmación.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {diagnosis.editableIssues.length === 0 ? (
              <p className="flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" /> Todo en orden en las áreas editables por el agente.
              </p>
            ) : (
              diagnosis.editableIssues.map((issue) => (
                <div
                  key={issue.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-muted/20 p-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          issue.severity === "alta"
                            ? "bg-destructive/15 text-destructive"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {issue.severity}
                      </span>
                      <p className="text-sm font-bold text-foreground">{issue.title}</p>
                    </div>
                    <p className="text-xs text-muted-foreground">{issue.detail}</p>
                  </div>
                  {isSuperAdmin && issue.suggestedAction && issue.suggestedPrompt && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={running}
                      onClick={() =>
                        void invokeAgent(
                          issue.suggestedAction!,
                          issue.suggestedPrompt!,
                          issue.targetIds,
                        )
                      }
                      className="shrink-0 gap-1.5 rounded-full text-xs font-bold"
                    >
                      <Wand2 className="h-3.5 w-3.5" /> Proponer
                    </Button>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="rounded-3xl border-border">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base font-black">
              <Lock className="h-4 w-4 text-muted-foreground" />
              Solo alerta — blindado ({diagnosis.readOnlyAlerts.length})
            </CardTitle>
            <CardDescription className="text-xs">
              Por seguridad, el agente nunca modifica precios, stock, quote_only, botones, pagos, variantes ni imágenes.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {diagnosis.readOnlyAlerts.length === 0 ? (
              <p className="flex items-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" /> Sin alertas comerciales ni de almacenamiento.
              </p>
            ) : (
              diagnosis.readOnlyAlerts.map((alert) => (
                <div
                  key={alert.id}
                  className="rounded-2xl border border-border bg-muted/15 p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <p className="text-sm font-bold text-foreground">{alert.title}</p>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{alert.detail}</p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Consola de instrucciones al agente */}
      <Card className="rounded-3xl border-border">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-black">
                <Bot className="h-5 w-5 text-[var(--brand-teal-deep)]" />
                Instrucción al Agente de Configuración
              </CardTitle>
              <CardDescription className="mt-1">
                Pídele qué revisar o mejorar en tu página. Cada propuesta pasa por filtros anti-proveedores y lista blanca estricta antes de mostrarse.
              </CardDescription>
            </div>
            {isSuperAdmin && undoSnapshot && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={undoing}
                onClick={() => setConfirmUndoOpen(true)}
                className="gap-1.5 rounded-full text-xs font-bold"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Deshacer último lote ({undoSnapshot.entries.length})
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant={agentMode === "site_and_menu" ? "default" : "outline"}
              onClick={() => setAgentMode("site_and_menu")}
              className="rounded-full text-xs font-bold"
            >
              Página y menús
            </Button>
            <Button
              type="button"
              size="sm"
              variant={agentMode === "products_batch" ? "default" : "outline"}
              onClick={() => setAgentMode("products_batch")}
              className="rounded-full text-xs font-bold"
            >
              Lote de productos (máx. {AGENT_PRODUCT_BATCH_SIZE})
            </Button>
          </div>

          <div className="flex flex-wrap gap-2">
            {QUICK_COMMANDS.map((cmd) => (
              <Button
                key={cmd.label}
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setAgentMode(cmd.mode);
                  setInstruction(cmd.prompt);
                }}
                className="h-7 rounded-full border border-border px-3 text-xs"
              >
                {cmd.label}
              </Button>
            ))}
          </div>

          <div className="space-y-2">
            <Label htmlFor="agent-instruction" className="text-xs font-bold">
              ¿Qué quieres analizar o ajustar?
            </Label>
            <Textarea
              id="agent-instruction"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              rows={3}
              placeholder="Ej: Corrige los textos cortados de Nosotros y SEO de Servicios, o completa el short de 5 productos."
              className="text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheck className="h-4 w-4 text-[var(--brand-teal-deep)]" />
                {providerUsed
                  ? `Última ejecución con: ${providerUsed}`
                  : "Usa tus proveedores configurados en Panel → Kiara IA."}
              </p>
              {agentMode === "products_batch" && diagnosis.productIdsNeedingText.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>
                    Lote {safeBatchIndex + 1} de {totalBatches} ({currentBatchIds.length} producto(s))
                  </span>
                  {totalBatches > 1 && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={safeBatchIndex <= 0 || running}
                        onClick={() => setBatchIndex((i) => Math.max(0, i - 1))}
                        className="h-6 px-2 text-xs"
                      >
                        Anterior
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={safeBatchIndex >= totalBatches - 1 || running}
                        onClick={() => setBatchIndex((i) => Math.min(totalBatches - 1, i + 1))}
                        className="h-6 px-2 text-xs"
                      >
                        Siguiente lote
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
            <Button
              type="button"
              disabled={!isSuperAdmin || running}
              onClick={() =>
                void invokeAgent(
                  agentMode,
                  instruction,
                  agentMode === "products_batch" ? currentBatchIds : undefined,
                )
              }
              className="gap-2 rounded-full bg-[var(--brand-wine)] font-bold text-white hover:opacity-90"
            >
              {running ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              Generar propuestas
            </Button>
          </div>

          {rejectedInfo && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-800 dark:text-amber-200">
              Se descartaron automáticamente <strong>{rejectedInfo.count}</strong> propuesta(s) fuera de las reglas de seguridad: {rejectedInfo.reasons.slice(0, 3).join(" · ")}.
            </div>
          )}
        </CardContent>
      </Card>

      {/* Lista de propuestas con Antes / Después */}
      {proposals.length > 0 && (
        <Card className="rounded-3xl border-border">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="text-lg font-black">
                  Propuestas pendientes de aprobación ({proposals.length})
                </CardTitle>
                <CardDescription>
                  Marca solo las que apruebes. Puedes editar el texto &ldquo;Después&rdquo; antes de guardar.
                </CardDescription>
              </div>
              {isSuperAdmin && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const allSelected = selectedProposals.length === proposals.length;
                      const next: Record<string, boolean> = {};
                      if (!allSelected) {
                        for (const p of proposals) next[p.id] = true;
                      }
                      setSelectedIds(next);
                    }}
                    className="rounded-full text-xs"
                  >
                    {selectedProposals.length === proposals.length
                      ? "Desmarcar todo"
                      : "Marcar todo"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={selectedProposals.length === 0 || applying}
                    onClick={() => setConfirmApplyOpen(true)}
                    className="gap-2 rounded-full bg-[var(--brand-teal-deep)] font-bold text-white hover:opacity-90"
                  >
                    {applying && <Loader2 className="h-4 w-4 animate-spin" />}
                    Aplicar seleccionadas ({selectedProposals.length})
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {proposals.map((prop) => {
              const badge = proposalBadge(prop);
              const checked = Boolean(selectedIds[prop.id]);
              const isMenuCreate = prop.kind === "menu_create";
              const taxonomyLabel = (field: "category_id" | "brand_id", id: string) => {
                if (!id) return "(sin asignar)";
                const name = field === "category_id" ? catNameById.get(id) : brandNameById.get(id);
                return name ? `${name} (${id.slice(0, 8)}…)` : id;
              };
              const afterDisplay =
                editedAfter[prop.id] !== undefined
                  ? editedAfter[prop.id]
                  : isMenuCreate
                    ? prop.label
                    : prop.after;
              const menuTargetLabel = isMenuCreate
                ? prop.target_kind === "category"
                  ? `Categoría: ${catNameById.get(prop.category_id ?? "") ?? prop.category_id ?? "—"}`
                  : prop.target_kind === "service"
                    ? `Servicio: ${prop.service_anchor ?? "—"}`
                    : `Página: ${prop.site_page ?? "—"}`
                : "";

              return (
                <div
                  key={prop.id}
                  className="space-y-3 rounded-2xl border border-border bg-background/60 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) => ({ ...prev, [prop.id]: e.target.checked }))
                        }
                        className="mt-1 h-4 w-4 accent-[var(--brand-teal-deep)]"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold uppercase text-foreground">
                            {badge.label}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                              prop.confidence === "alta"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : prop.confidence === "media"
                                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : "bg-destructive/15 text-destructive"
                            }`}
                          >
                            Confianza {prop.confidence}
                          </span>
                          <p className="font-bold text-foreground">{badge.target}</p>
                        </div>
                        <p className="text-xs text-muted-foreground">{prop.reason}</p>
                        {prop.warning && (
                          <p className="text-xs text-amber-600 dark:text-amber-400">
                            {prop.warning}
                          </p>
                        )}
                      </div>
                    </label>
                  </div>

                  {isMenuCreate ? (
                    <div className="grid gap-3 rounded-xl border border-border bg-muted/20 p-3 text-xs md:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          Etiqueta (editable)
                        </Label>
                        <Textarea
                          value={afterDisplay}
                          onChange={(e) =>
                            setEditedAfter((prev) => ({ ...prev, [prop.id]: e.target.value }))
                          }
                          rows={1}
                          className="text-xs"
                        />
                      </div>
                      <div className="space-y-1 text-muted-foreground">
                        <p>
                          <strong className="text-foreground">Destino:</strong> {menuTargetLabel}
                        </p>
                        <p>
                          <strong className="text-foreground">Slug:</strong>{" "}
                          <code className="font-mono">{prop.slug}</code> ·{" "}
                          <strong className="text-foreground">Orden:</strong> {prop.display_order}
                        </p>
                        <p>
                          <strong className="text-foreground">Padre:</strong>{" "}
                          {prop.parent_id ? menuLabelById.get(prop.parent_id) ?? prop.parent_id : "Raíz"}
                        </p>
                      </div>
                    </div>
                  ) : prop.kind === "product_update" &&
                    (prop.field === "category_id" || prop.field === "brand_id") ? (
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Antes (actual)</Label>
                        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                          {taxonomyLabel(prop.field, prop.before)}
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          Después (seleccionable)
                        </Label>
                        <select
                          value={afterDisplay}
                          onChange={(e) =>
                            setEditedAfter((prev) => ({ ...prev, [prop.id]: e.target.value }))
                          }
                          className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
                        >
                          <option value="">(sin asignar)</option>
                          {(prop.field === "category_id"
                            ? categories.filter((c) => c.is_active)
                            : brands.filter((b) => b.is_active)
                          ).map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Antes (actual)</Label>
                        <Textarea
                          readOnly
                          value={prop.before || "(vacío)"}
                          rows={Math.min(6, Math.max(2, prop.before.split("\n").length))}
                          className="bg-muted/40 font-mono text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          Después (editable)
                        </Label>
                        <Textarea
                          value={afterDisplay}
                          onChange={(e) =>
                            setEditedAfter((prev) => ({ ...prev, [prop.id]: e.target.value }))
                          }
                          rows={Math.min(6, Math.max(2, afterDisplay.split("\n").length))}
                          className="font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={confirmApplyOpen}
        onOpenChange={setConfirmApplyOpen}
        title="Confirmar cambios del agente"
        description={`Se aplicarán ${selectedProposals.length} propuesta(s) aprobadas. Se guardará un respaldo local previo para poder revertir con "Deshacer último lote". Nunca se modifican precios, stock, pagos, botones ni imágenes.`}
        confirmLabel="Aplicar ahora"
        cancelLabel="Cancelar"
        variant="default"
        busy={applying}
        onConfirm={() => void applySelectedProposals()}
      />

      <ConfirmDialog
        open={confirmUndoOpen}
        onOpenChange={setConfirmUndoOpen}
        title="Deshacer último lote"
        description={
          undoSnapshot
            ? `Se restaurarán ${undoSnapshot.entries.length} registro(s) al valor exacto que tenían antes del último lote aplicado.`
            : undefined
        }
        confirmLabel="Sí, revertir"
        cancelLabel="Cancelar"
        variant="destructive"
        busy={undoing}
        onConfirm={() => void runUndo()}
      />
    </div>
  );
}
