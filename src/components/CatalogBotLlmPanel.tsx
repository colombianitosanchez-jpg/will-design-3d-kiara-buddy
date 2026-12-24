import { useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import {
  Activity,
  CheckCircle2,
  GripVertical,
  Loader2,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DEFAULT_CATALOG_BOT_LLM_PREFS,
  orderProvidersForCatalogBot,
  sortProvidersForCatalogBotDisplay,
  type CatalogBotLlmPrefs,
} from "@/lib/catalog-bot-llm";
import {
  deleteLlmProvider,
  getCatalogBotLlmConfig,
  saveCatalogBotLlmPrefs,
  saveLlmProvider,
  setLlmProviderActive,
  testLlmProvider,
  type LlmProviderRow,
} from "@/lib/llm-providers.functions";

type ProviderTestState = {
  testing?: boolean;
  ok?: boolean;
  ms?: number;
  message?: string;
};

type ProviderFormState = {
  id: string | null;
  name: string;
  base_url: string;
  model: string;
  api_key: string;
  temperature: string;
  max_tokens: string;
  is_active: boolean;
  priority: number;
};

function isClientSafeHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" || u.username || u.password) return false;
    if (u.port && u.port !== "443") return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!h.includes(".") || h.includes(":")) return false;
    if (/^\d+(\.\d+){3}$/.test(h)) return false;
    if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

function buildSummary(allProviders: LlmProviderRow[], prefs: CatalogBotLlmPrefs): string {
  const globalActive = allProviders.filter((p) => p.is_active);
  const sortedGlobalActive = sortProvidersForCatalogBotDisplay(globalActive, prefs);
  const effective = orderProvidersForCatalogBot(sortedGlobalActive, prefs);
  if (globalActive.length === 0) return "Sin proveedores activos";
  if (effective.length === 0) {
    return `0 habilitados para Importador (${globalActive.length} activo${globalActive.length === 1 ? "" : "s"} en Kiara)`;
  }
  const prefix = prefs.useKiaraOrder ? "Igual que Kiara" : "Propio";
  return `${prefix}: ${effective[0].name} · ${effective.length} habilitado${effective.length === 1 ? "" : "s"}`;
}

function SortableProviderRow({
  provider,
  importerRank,
  showImporterToggle,
  importerEnabled,
  draggable,
  busy,
  testState,
  onToggleImporterEnabled,
  onToggleActive,
  onTest,
  onEdit,
  onDelete,
}: {
  provider: LlmProviderRow;
  importerRank: number | null;
  showImporterToggle: boolean;
  importerEnabled: boolean;
  draggable: boolean;
  busy: boolean;
  testState?: ProviderTestState;
  onToggleImporterEnabled: (next: boolean) => void;
  onToggleActive: (next: boolean) => void;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: provider.id,
    disabled: !draggable,
  });

  const isEffectivelyEnabled = provider.is_active && importerEnabled;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`rounded-2xl border bg-background/70 p-3 transition ${
        isDragging
          ? "z-20 border-primary bg-primary/10 shadow-xl ring-2 ring-primary"
          : isEffectivelyEnabled
            ? "border-border hover:border-border/80"
            : "border-border/60 opacity-70"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          {...attributes}
          {...listeners}
          disabled={!draggable || busy}
          aria-label={`Arrastrar ${provider.name}`}
          title={
            draggable
              ? "Arrastrar para cambiar prioridad exclusiva del Importador y Bot"
              : "Desactiva 'Usar la misma configuración que Kiara' para reordenar"
          }
          className={`h-8 w-8 shrink-0 touch-none rounded-xl text-muted-foreground ${
            draggable ? "cursor-grab hover:bg-muted hover:text-foreground active:cursor-grabbing" : "cursor-default opacity-40"
          }`}
        >
          <GripVertical className="h-4 w-4 text-primary" />
        </Button>

        <span
          className={`inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-lg px-1 text-xs font-black ${
            importerRank !== null
              ? "bg-primary/10 text-primary"
              : "bg-muted text-muted-foreground"
          }`}
        >
          {importerRank !== null ? `#${importerRank}` : "—"}
        </span>

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-bold text-foreground">{provider.name}</span>
            {!provider.has_key && (
              <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                Sin API key
              </span>
            )}
            {!provider.is_active && (
              <span className="text-[11px] font-medium text-muted-foreground">
                Inactivo globalmente
              </span>
            )}
            {showImporterToggle && provider.is_active && !importerEnabled && (
              <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                Solo Kiara
              </span>
            )}
          </div>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {provider.model}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/20 px-2 py-1">
            <span className="text-[10px] font-semibold text-muted-foreground">
              Estado global (Kiara + Importador)
            </span>
            <Switch
              checked={provider.is_active}
              disabled={busy}
              onCheckedChange={onToggleActive}
              aria-label={`Estado global de ${provider.name} (Kiara + Importador)`}
            />
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || Boolean(testState?.testing)}
            onClick={onTest}
            className="h-7 gap-1 px-2.5 text-[11px]"
          >
            {testState?.testing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Activity className="h-3 w-3" />
            )}
            Probar
          </Button>

          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={busy}
            onClick={onEdit}
            aria-label={`Editar ${provider.name}`}
            className="h-7 w-7"
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy}
            onClick={onDelete}
            aria-label={`Eliminar ${provider.name}`}
            className="h-7 w-7 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {showImporterToggle && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 pl-11">
          <Label
            htmlFor={`importer-use-${provider.id}`}
            className="cursor-pointer text-[11px] font-semibold text-foreground"
          >
            Usar en Importador y Bot
            <span className="ml-1.5 font-normal text-muted-foreground">
              (no cambia el estado de Kiara)
            </span>
          </Label>
          <Switch
            id={`importer-use-${provider.id}`}
            checked={importerEnabled}
            disabled={busy}
            onCheckedChange={onToggleImporterEnabled}
            aria-label={`Usar ${provider.name} en Importador y Bot`}
          />
        </div>
      )}

      {testState && !testState.testing && testState.message && (
        <p
          className={`mt-2 pl-11 text-[11px] ${
            testState.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"
          }`}
        >
          {testState.ok ? (
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3 shrink-0" />
              {testState.message} ({testState.ms} ms)
            </span>
          ) : (
            testState.message
          )}
        </p>
      )}
    </li>
  );
}

export function CatalogBotLlmPanel({
  onSummaryChange,
}: {
  onSummaryChange?: (summary: string) => void;
}) {
  const { isSuperAdmin } = useAuth();
  const fnGetConfig = useServerFn(getCatalogBotLlmConfig);
  const fnSavePrefs = useServerFn(saveCatalogBotLlmPrefs);
  const fnSaveProvider = useServerFn(saveLlmProvider);
  const fnDeleteProvider = useServerFn(deleteLlmProvider);
  const fnSetActive = useServerFn(setLlmProviderActive);
  const fnTestProvider = useServerFn(testLlmProvider);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [prefs, setPrefs] = useState<CatalogBotLlmPrefs>(DEFAULT_CATALOG_BOT_LLM_PREFS);
  const [kiaraProviders, setKiaraProviders] = useState<LlmProviderRow[]>([]);
  const [orderedProviders, setOrderedProviders] = useState<LlmProviderRow[]>([]);

  const [testResults, setTestResults] = useState<Record<string, ProviderTestState>>({});
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ProviderFormState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LlmProviderRow | null>(null);

  const summaryCbRef = useRef(onSummaryChange);
  summaryCbRef.current = onSummaryChange;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const loadConfig = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fnGetConfig();
      const displayList = sortProvidersForCatalogBotDisplay(res.kiaraProviders, res.prefs);
      setPrefs(res.prefs);
      setKiaraProviders(res.kiaraProviders);
      setOrderedProviders(displayList);
      summaryCbRef.current?.(buildSummary(res.kiaraProviders, res.prefs));
    } catch (err) {
      setLoadError((err as Error).message || "No se pudo cargar la configuración de IA.");
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, fnGetConfig]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  function openNewForm() {
    const nextPriority = kiaraProviders.length > 0 ? Math.max(...kiaraProviders.map((p) => p.priority)) + 1 : 1;
    setForm({
      id: null,
      name: "",
      base_url: "",
      model: "",
      api_key: "",
      temperature: "0.2",
      max_tokens: "",
      is_active: true,
      priority: Math.min(99, nextPriority),
    });
    setFormOpen(true);
  }

  function openEditForm(p: LlmProviderRow) {
    setForm({
      id: p.id,
      name: p.name,
      base_url: p.base_url,
      model: p.model,
      api_key: "",
      temperature: String(p.temperature ?? 0.2),
      max_tokens: p.max_tokens ? String(p.max_tokens) : "",
      is_active: p.is_active,
      priority: p.priority,
    });
    setFormOpen(true);
  }

  async function persistPrefs(
    nextPrefs: CatalogBotLlmPrefs,
    rollbackPrefs: CatalogBotLlmPrefs,
    rollbackList: LlmProviderRow[],
    successMsg?: string,
  ) {
    setSaving(true);
    try {
      const res = await fnSavePrefs({ data: nextPrefs });
      const nextList = sortProvidersForCatalogBotDisplay(kiaraProviders, res.prefs);
      setPrefs(res.prefs);
      setOrderedProviders(nextList);
      summaryCbRef.current?.(buildSummary(kiaraProviders, res.prefs));
      toast.success(
        successMsg ??
          (res.prefs.useKiaraOrder
            ? "El Importador y Bot ahora usan la misma configuración que Kiara."
            : "Configuración exclusiva del Importador guardada (Kiara no se modificó)."),
      );
    } catch (err) {
      setPrefs(rollbackPrefs);
      setOrderedProviders(rollbackList);
      toast.error(`No se pudo guardar la configuración del bot: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  function handleToggleUseKiaraOrder(checked: boolean) {
    const prevPrefs = prefs;
    const prevList = orderedProviders;
    const nextPrefs: CatalogBotLlmPrefs = checked
      ? {
          useKiaraOrder: true,
          providerOrder: prefs.providerOrder,
          excludedProviderIds: prefs.excludedProviderIds,
        }
      : {
          useKiaraOrder: false,
          providerOrder: orderedProviders.map((p) => p.id),
          excludedProviderIds: prefs.excludedProviderIds,
        };
    const nextList = sortProvidersForCatalogBotDisplay(kiaraProviders, nextPrefs);
    setPrefs(nextPrefs);
    setOrderedProviders(nextList);
    void persistPrefs(nextPrefs, prevPrefs, prevList);
  }

  function handleToggleImporterEnabled(provider: LlmProviderRow, enabled: boolean) {
    const prevPrefs = prefs;
    const prevList = orderedProviders;
    const excludedSet = new Set(prefs.excludedProviderIds);
    if (enabled) excludedSet.delete(provider.id);
    else excludedSet.add(provider.id);

    const nextPrefs: CatalogBotLlmPrefs = {
      useKiaraOrder: false,
      providerOrder: prefs.providerOrder.length > 0 ? prefs.providerOrder : orderedProviders.map((p) => p.id),
      excludedProviderIds: Array.from(excludedSet),
    };
    const nextList = sortProvidersForCatalogBotDisplay(kiaraProviders, nextPrefs);
    setPrefs(nextPrefs);
    setOrderedProviders(nextList);
    void persistPrefs(
      nextPrefs,
      prevPrefs,
      prevList,
      enabled
        ? `${provider.name} habilitado para Importador y Bot.`
        : `${provider.name} desactivado solo para Importador y Bot (Kiara no se modificó).`,
    );
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const oldIndex = orderedProviders.findIndex((p) => p.id === active.id);
    const newIndex = orderedProviders.findIndex((p) => p.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;

    const prevPrefs = prefs;
    const prevList = orderedProviders;
    const moved = arrayMove(orderedProviders, oldIndex, newIndex);
    const nextPrefs: CatalogBotLlmPrefs = {
      useKiaraOrder: false,
      providerOrder: moved.map((p) => p.id),
      excludedProviderIds: prefs.excludedProviderIds,
    };
    setOrderedProviders(moved);
    setPrefs(nextPrefs);
    // Nunca llamamos reorderLlmProviders para no alterar la prioridad global de Kiara.
    void persistPrefs(nextPrefs, prevPrefs, prevList);
  }

  async function handleToggleActive(provider: LlmProviderRow, nextActive: boolean) {
    setSaving(true);
    try {
      await fnSetActive({ data: { id: provider.id, is_active: nextActive } });
      const nextKiara = kiaraProviders.map((p) => (p.id === provider.id ? { ...p, is_active: nextActive } : p));
      const nextOrdered = sortProvidersForCatalogBotDisplay(nextKiara, prefs);
      setKiaraProviders(nextKiara);
      setOrderedProviders(nextOrdered);
      summaryCbRef.current?.(buildSummary(nextKiara, prefs));
      toast.success(
        nextActive
          ? `${provider.name} activado globalmente (Kiara + Importador).`
          : `${provider.name} desactivado globalmente (Kiara + Importador).`,
      );
    } catch (err) {
      toast.error(`No se pudo actualizar estado: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(provider: LlmProviderRow) {
    setTestResults((prev) => ({ ...prev, [provider.id]: { testing: true } }));
    try {
      const res = await fnTestProvider({ data: { id: provider.id } });
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: { testing: false, ok: res.ok, ms: res.ms, message: res.message },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: { testing: false, ok: false, message: (err as Error).message || "Error al probar" },
      }));
    }
  }

  async function handleSubmitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (form.name.trim().length < 2) {
      toast.error("El nombre debe tener al menos 2 caracteres.");
      return;
    }
    if (!isClientSafeHttpsUrl(form.base_url)) {
      toast.error("La URL base debe usar HTTPS y un dominio público válido.");
      return;
    }
    if (!form.model.trim()) {
      toast.error("Indica el identificador del modelo.");
      return;
    }
    const parsedTemp = Number(form.temperature);
    const safeTemp = Number.isFinite(parsedTemp) ? Math.min(2, Math.max(0, parsedTemp)) : 0.2;
    const rawMaxTokens = form.max_tokens.trim();
    let parsedMaxTokens: number | null = null;
    if (rawMaxTokens) {
      const n = Number(rawMaxTokens);
      if (!Number.isInteger(n) || n < 1 || n > 128000) {
        toast.error("Max tokens debe ser un entero entre 1 y 128000.");
        return;
      }
      parsedMaxTokens = n;
    }

    setSaving(true);
    try {
      await fnSaveProvider({
        data: {
          id: form.id,
          name: form.name.trim(),
          base_url: form.base_url.trim(),
          model: form.model.trim(),
          api_key: form.api_key.trim() || undefined,
          temperature: safeTemp,
          max_tokens: parsedMaxTokens,
          is_active: form.is_active,
          priority: form.priority,
        },
      });
      setFormOpen(false);
      setForm(null);
      await loadConfig();
      toast.success(form.id ? "Proveedor actualizado." : "Proveedor agregado.");
    } catch (err) {
      toast.error(`Error al guardar proveedor: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const targetId = deleteTarget.id;
    setSaving(true);
    try {
      await fnDeleteProvider({ data: { id: targetId } });
      if (prefs.providerOrder.includes(targetId) || prefs.excludedProviderIds.includes(targetId)) {
        const cleanedOrder = prefs.providerOrder.filter((id) => id !== targetId);
        const cleanedExcluded = prefs.excludedProviderIds.filter((id) => id !== targetId);
        await fnSavePrefs({
          data: {
            useKiaraOrder: prefs.useKiaraOrder,
            providerOrder: cleanedOrder,
            excludedProviderIds: cleanedExcluded,
          },
        }).catch(() => undefined);
      }
      setDeleteTarget(null);
      await loadConfig();
      toast.success("Proveedor eliminado.");
    } catch (err) {
      toast.error(`No se pudo eliminar: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  if (!isSuperAdmin) {
    return (
      <p className="flex items-center gap-2 text-xs text-amber-600 dark:text-amber-400">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        Solo un Super Admin puede ver o cambiar el proveedor de IA del bot.
      </p>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Cargando proveedores de IA...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-destructive">
        <span>{loadError}</span>
        <Button type="button" size="sm" variant="outline" onClick={() => void loadConfig()}>
          Reintentar
        </Button>
      </div>
    );
  }

  const globalActiveProviders = orderedProviders.filter((p) => p.is_active);
  const effectiveImporterProviders = orderProvidersForCatalogBot(globalActiveProviders, prefs);
  const importerRankMap = new Map<string, number>();
  effectiveImporterProviders.forEach((p, idx) => importerRankMap.set(p.id, idx + 1));
  const primaryImporter = effectiveImporterProviders[0] ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor="bot-use-kiara-order" className="cursor-pointer text-xs font-bold text-foreground">
            Usar la misma configuración que Kiara
          </Label>
          <p className="text-[11px] text-muted-foreground">
            Desactívalo para elegir qué proveedores usa el Importador y en qué orden, sin afectar el chat público de Kiara.
          </p>
        </div>
        <Switch
          id="bot-use-kiara-order"
          checked={prefs.useKiaraOrder}
          disabled={saving || orderedProviders.length === 0}
          onCheckedChange={handleToggleUseKiaraOrder}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/60 px-3.5 py-2.5 text-xs">
        <div className="space-y-0.5">
          <p className="font-bold text-foreground">
            {primaryImporter
              ? `Primario del Importador: ${primaryImporter.name} (${primaryImporter.model})`
              : "Ningún proveedor habilitado para el Importador y Bot"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {prefs.useKiaraOrder
              ? `${effectiveImporterProviders.length} habilitado(s) siguiendo a Kiara.`
              : `${effectiveImporterProviders.length} de ${globalActiveProviders.length} proveedor(es) globalmente activos habilitados exclusivamente para el Importador.`}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={openNewForm} className="gap-1.5 text-xs">
          <Plus className="h-3.5 w-3.5" />
          Agregar proveedor
        </Button>
      </div>

      {!prefs.useKiaraOrder && globalActiveProviders.length > 0 && effectiveImporterProviders.length === 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Todos los proveedores activos están desactivados para el Importador y Bot. Activa al menos uno con{" "}
            <strong>&quot;Usar en Importador y Bot&quot;</strong> o vuelve a activar{" "}
            <strong>&quot;Usar la misma configuración que Kiara&quot;</strong>.
          </p>
        </div>
      )}

      {orderedProviders.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
          No hay proveedores configurados todavía. Agrega uno para activar el Bot de Productos e Importador IA.
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={orderedProviders.map((p) => p.id)} strategy={verticalListSortingStrategy}>
            <ul className="space-y-2.5">
              {orderedProviders.map((prov) => {
                const importerEnabled = prefs.useKiaraOrder
                  ? true
                  : !prefs.excludedProviderIds.includes(prov.id);
                return (
                  <SortableProviderRow
                    key={prov.id}
                    provider={prov}
                    importerRank={importerRankMap.get(prov.id) ?? null}
                    showImporterToggle={!prefs.useKiaraOrder}
                    importerEnabled={importerEnabled}
                    draggable={!prefs.useKiaraOrder}
                    busy={saving}
                    testState={testResults[prov.id]}
                    onToggleImporterEnabled={(next) => handleToggleImporterEnabled(prov, next)}
                    onToggleActive={(next) => void handleToggleActive(prov, next)}
                    onTest={() => void handleTest(prov)}
                    onEdit={() => openEditForm(prov)}
                    onDelete={() => setDeleteTarget(prov)}
                  />
                );
              })}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      <p className="text-[11px] text-muted-foreground">
        Las claves API se guardan en un almacén compartido para no duplicarlas y nunca se devuelven al navegador. Solo el interruptor &quot;Usar en Importador y Bot&quot; y el orden de arrastre son exclusivos del Importador.
      </p>

      {formOpen && form && (
        <form onSubmit={(e) => void handleSubmitForm(e)} className="space-y-3 rounded-2xl border border-primary/30 bg-muted/15 p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-foreground">
              {form.id ? "Editar proveedor" : "Nuevo proveedor"}
            </h4>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Cerrar formulario"
              className="h-7 w-7"
              onClick={() => {
                setFormOpen(false);
                setForm(null);
              }}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="bot-llm-name" className="text-xs">Nombre</Label>
              <Input
                id="bot-llm-name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Ej. Gemini Bot o Groq Rápido"
                className="h-8 text-xs"
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-llm-model" className="text-xs">Modelo</Label>
              <Input
                id="bot-llm-model"
                value={form.model}
                onChange={(e) => setForm({ ...form, model: e.target.value })}
                placeholder="Ej. gemini-2.5-flash"
                className="h-8 font-mono text-xs"
                required
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="bot-llm-url" className="text-xs">URL base (HTTPS compatible con OpenAI)</Label>
              <Input
                id="bot-llm-url"
                value={form.base_url}
                onChange={(e) => setForm({ ...form, base_url: e.target.value })}
                placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
                className="h-8 font-mono text-xs"
                required
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="bot-llm-key" className="text-xs">
                API Key {form.id ? "(déjala vacía para conservar la actual)" : ""}
              </Label>
              <Input
                id="bot-llm-key"
                type="password"
                autoComplete="new-password"
                value={form.api_key}
                onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                placeholder={form.id ? "•••••••• (guardada en servidor)" : "Pega tu clave API"}
                className="h-8 font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-llm-temp" className="text-xs">Temperatura (0 - 2)</Label>
              <Input
                id="bot-llm-temp"
                type="number"
                step="0.05"
                min="0"
                max="2"
                value={form.temperature}
                onChange={(e) => setForm({ ...form, temperature: e.target.value })}
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bot-llm-maxtokens" className="text-xs">Max tokens (opcional)</Label>
              <Input
                id="bot-llm-maxtokens"
                type="number"
                min="1"
                max="128000"
                value={form.max_tokens}
                onChange={(e) => setForm({ ...form, max_tokens: e.target.value })}
                placeholder="Automático"
                className="h-8 text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setFormOpen(false);
                setForm(null);
              }}
              className="text-xs"
            >
              Cancelar
            </Button>
            <Button type="submit" size="sm" disabled={saving} className="gap-1.5 text-xs font-semibold">
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {form.id ? "Guardar cambios" : "Guardar proveedor"}
            </Button>
          </div>
        </form>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Eliminar proveedor de IA"
        description={
          deleteTarget
            ? `Se eliminará "${deleteTarget.name}" de los proveedores compartidos de Kiara y del bot.`
            : undefined
        }
        confirmLabel="Eliminar"
        cancelLabel="Cancelar"
        variant="destructive"
        busy={saving}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
