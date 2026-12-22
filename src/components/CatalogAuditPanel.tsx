import React, { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  ImageOff,
  Loader2,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StoreAgentSection } from "@/components/StoreAgentSection";
import { parseVariants } from "@/lib/product-variants";
import {
  auditCatalogProducts,
  buildCatalogAuditSqlQuery,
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
import type {
  AgentBrandRef,
  AgentCategoryRef,
  AgentMenuItemRef,
  AgentServiceRef,
  AgentSiteContentRow,
} from "@/lib/store-agent";

type LoadedBrand = AgentBrandRef & {
  [key: string]: unknown;
};

type LoadedSiteContent = AgentSiteContentRow;

type FieldOverrideMap = Record<string, Partial<Record<AuditFieldName, string>>>;

const FIELD_LABELS: Record<AuditFieldName, string> = {
  short: "Resumen corto (short)",
  description: "Descripción HTML (description)",
  kiara_tip: "Consejo de Kiara (kiara_tip)",
  specs: "Especificaciones (specs JSON)",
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
      .map((row) => ({ label: row.label.trim(), value: row.value.trim() }))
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
): { patch: ProductTextPatch; error: string | null } {
  const patch: ProductTextPatch = {};

  for (const ch of finding.fieldChanges) {
    const manualValue = overrides?.[ch.field];
    const hasManual = manualValue !== undefined;

    if (ch.field === "specs") {
      if (hasManual) {
        const parsed = parseSpecsFromJson(manualValue);
        if (!parsed) {
          return { patch: {}, error: `JSON inválido en especificaciones de "${finding.name}".` };
        }
        if (manualValue.trim() !== ch.before.trim()) {
          patch.specs = parsed;
        }
      } else if (finding.proposedPatch.specs !== undefined) {
        patch.specs = finding.proposedPatch.specs;
      }
      continue;
    }

    if (hasManual) {
      const cleanedManual =
        ch.field === "description" ? sanitizeProductHtml(manualValue) : manualValue.trim();
      if (cleanedManual !== ch.before.trim()) {
        patch[ch.field] = cleanedManual;
      }
    } else if (finding.proposedPatch[ch.field] !== undefined) {
      patch[ch.field] = finding.proposedPatch[ch.field];
    }
  }

  return { patch, error: null };
}

export function CatalogAuditPanel() {
  const { isSuperAdmin } = useAuth();
  const queryClient = useQueryClient();

  const [termsInput, setTermsInput] = useState(DEFAULT_SUPPLIER_BLOCKLIST.join(", "));
  const [legacyHostInput, setLegacyHostInput] = useState(DEFAULT_LEGACY_STORAGE_HOST);
  const [stripAllPlainUrls, setStripAllPlainUrls] = useState(false);
  const [removeBlockedLines, setRemoveBlockedLines] = useState(false);

  const [subView, setSubView] = useState<"agent" | "cleanup">("agent");
  const [loading, setLoading] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [products, setProducts] = useState<ExistingCatalogProduct[]>([]);
  const [categories, setCategories] = useState<AgentCategoryRef[]>([]);
  const [brands, setBrands] = useState<LoadedBrand[]>([]);
  const [menuItems, setMenuItems] = useState<AgentMenuItemRef[]>([]);
  const [services, setServices] = useState<AgentServiceRef[]>([]);
  const [siteContent, setSiteContent] = useState<LoadedSiteContent[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [overrides, setOverrides] = useState<FieldOverrideMap>({});
  const [showLegacyDetails, setShowLegacyDetails] = useState(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [singleConfirmTarget, setSingleConfirmTarget] = useState<AuditProductFinding | null>(null);

  const blockedTerms = useMemo(() => parseSupplierTermsInput(termsInput), [termsInput]);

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
              "id, slug, name, price_cop, stock, sku, short, description, kiara_tip, specs, image_url, images, category_id, brand_id, featured, active, quote_only, variant_label, variants, absorbed_by",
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

      const [rawProducts, catRes, brandRes, menuRes, svcRes, contentRes] = await Promise.all([
        fetchAllProducts(),
        supabase
          .from("categories")
          .select("id, slug, name, parent_id, is_active, image_url")
          .order("sort_order"),
        supabase.from("brands").select("*").order("sort_order"),
        supabase
          .from("menu_items")
          .select(
            "id, parent_id, label, slug, display_order, target_kind, category_id, brand_id, attribute_value_id, service_anchor, custom_url, site_page, link_type, link_value, is_active",
          )
          .order("display_order"),
        supabase
          .from("site_services")
          .select("id, slug, title, lead, is_active")
          .order("sort_order"),
        supabase.from("site_content").select("key, value, section"),
      ]);

      if (catRes.error) throw catRes.error;
      if (brandRes.error) throw brandRes.error;
      if (menuRes.error) throw menuRes.error;
      if (svcRes.error) throw svcRes.error;
      if (contentRes.error) throw contentRes.error;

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
        absorbed_by: (row.absorbed_by as string | null) ?? null,
      }));

      setProducts(normalizedProducts);
      setCategories((catRes.data ?? []) as AgentCategoryRef[]);
      setBrands((brandRes.data ?? []) as LoadedBrand[]);
      setMenuItems((menuRes.data ?? []) as AgentMenuItemRef[]);
      setServices((svcRes.data ?? []) as AgentServiceRef[]);
      setSiteContent((contentRes.data ?? []) as LoadedSiteContent[]);
      setOverrides({});
      setHasScanned(true);
      toast.success(
        `Escaneo completado: ${normalizedProducts.length} productos, ${(menuRes.data ?? []).length} menús y ${(contentRes.data ?? []).length} claves de página.`,
      );
    } catch (err) {
      toast.error(`No se pudo auditar la tienda: ${(err as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  const report = useMemo(
    () =>
      auditCatalogProducts(products, {
        blockedTerms,
        legacyStorageHost: legacyHostInput.trim(),
        stripAllPlainUrls,
        removeBlockedLines,
        brands,
        siteContent,
      }),
    [products, blockedTerms, legacyHostInput, stripAllPlainUrls, removeBlockedLines, brands, siteContent],
  );

  const sqlAuditQuery = useMemo(() => buildCatalogAuditSqlQuery(blockedTerms), [blockedTerms]);

  const actionableFindings = useMemo(() => {
    return report.textAffectedProducts
      .map((finding) => {
        const { patch, error } = buildUpdatePatchForProduct(finding, overrides[finding.productId]);
        return {
          finding,
          patch,
          error,
          fieldCount: Object.keys(patch).length,
        };
      })
      .filter((entry) => entry.fieldCount > 0 || entry.error);
  }, [report.textAffectedProducts, overrides]);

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

  async function applySingleUpdate(finding: AuditProductFinding) {
    if (!isSuperAdmin) {
      toast.error("Solo un Super Admin puede aplicar cambios al catálogo.");
      return;
    }
    const { patch, error } = buildUpdatePatchForProduct(finding, overrides[finding.productId]);
    if (error) {
      toast.error(error);
      return;
    }
    if (Object.keys(patch).length === 0) {
      toast.info("No hay cambios de texto para aplicar en este producto.");
      return;
    }

    setBusyId(finding.productId);
    try {
      const { error: upErr } = await supabase
        .from("products")
        .update(patch)
        .eq("id", finding.productId);
      if (upErr) throw upErr;

      setProducts((prev) =>
        prev.map((p) => (p.id === finding.productId ? { ...p, ...patch } : p)),
      );
      setOverrides((prev) => {
        const next = { ...prev };
        delete next[finding.productId];
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      toast.success(`Texto limpio guardado en "${finding.name}".`);
    } catch (err) {
      toast.error(`Error al guardar "${finding.name}": ${(err as Error).message}`);
    } finally {
      setBusyId(null);
      setSingleConfirmTarget(null);
    }
  }

  async function applyBulkUpdates() {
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
      toast.info("No hay cambios listos para aplicar.");
      setBulkConfirmOpen(false);
      return;
    }

    setBulkBusy(true);
    let okCount = 0;
    const succeededIds = new Set<string>();
    const errors: string[] = [];
    try {
      for (const entry of queue) {
        const { error: upErr } = await supabase
          .from("products")
          .update(entry.patch)
          .eq("id", entry.finding.productId);
        if (upErr) {
          errors.push(`${entry.finding.slug}: ${upErr.message}`);
          continue;
        }
        okCount++;
        succeededIds.add(entry.finding.productId);
        setProducts((prev) =>
          prev.map((p) =>
            p.id === entry.finding.productId ? { ...p, ...entry.patch } : p,
          ),
        );
      }
      setOverrides((prev) => {
        const next = { ...prev };
        succeededIds.forEach((id) => delete next[id]);
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      if (errors.length > 0) {
        toast.warning(
          `Se limpiaron ${okCount} producto(s). ${errors.length} fallaron: ${errors[0]}`,
        );
      } else {
        toast.success(`Limpieza segura completada en ${okCount} producto(s).`);
      }
    } finally {
      setBulkBusy(false);
      setBulkConfirmOpen(false);
    }
  }

  const singleConfirmCount = singleConfirmTarget
    ? Object.keys(
        buildUpdatePatchForProduct(singleConfirmTarget, overrides[singleConfirmTarget.productId])
          .patch,
      ).length
    : 0;

  return (
    <div className="space-y-5">
      <Card className="rounded-3xl border-border">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-black">
                <ShieldCheck className="h-5 w-5 text-[var(--brand-teal-deep)]" />
                Auditoría integral, limpieza y Agente de Configuración
              </CardTitle>
              <CardDescription className="mt-1">
                Escanea productos, menús, categorías, marcas, servicios y textos de página en solo lectura. Nunca toca precios, stock, quote_only, botones, pagos, variantes ni URLs de imagen.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={copySql}
                className="gap-1.5 rounded-full text-xs"
              >
                <Copy className="h-3.5 w-3.5" /> Copiar SQL SELECT
              </Button>
              <Button
                type="button"
                disabled={loading}
                onClick={() => void runScan()}
                className="gap-2 rounded-full bg-[var(--brand-wine)] font-bold text-white hover:opacity-90"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
                {hasScanned ? "Volver a escanear tienda" : "Escanear tienda y catálogo"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="audit-terms" className="text-xs font-bold">
                Marcas o dominios de proveedores a detectar (separados por coma)
              </Label>
              <Input
                id="audit-terms"
                value={termsInput}
                onChange={(e) => setTermsInput(e.target.value)}
                placeholder="zuluprints, suluprints, otroproveedor.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="audit-legacy-host" className="text-xs font-bold">
                Host de almacenamiento antiguo a vigilar (solo informe)
              </Label>
              <Input
                id="audit-legacy-host"
                value={legacyHostInput}
                onChange={(e) => setLegacyHostInput(e.target.value)}
                placeholder="pizulwniobctfiedefiu.supabase.co"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 rounded-2xl border border-border bg-muted/30 p-3 text-xs">
            <div className="flex items-center gap-2.5">
              <Switch
                id="audit-strip-all-urls"
                checked={stripAllPlainUrls}
                onCheckedChange={setStripAllPlainUrls}
              />
              <Label htmlFor="audit-strip-all-urls" className="cursor-pointer font-medium">
                Quitar cualquier URL suelta en texto (no solo .mp4 / wp-content / bblcdn)
              </Label>
            </div>
            <div className="flex items-center gap-2.5">
              <Switch
                id="audit-remove-lines"
                checked={removeBlockedLines}
                onCheckedChange={setRemoveBlockedLines}
              />
              <Label htmlFor="audit-remove-lines" className="cursor-pointer font-medium">
                Proponer eliminar líneas &lt;li&gt;/&lt;p&gt; con menciones de proveedor (con vista previa)
              </Label>
            </div>
          </div>
        </CardContent>
      </Card>

      {hasScanned && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={subView === "agent" ? "default" : "outline"}
              onClick={() => setSubView("agent")}
              className="gap-2 rounded-full font-bold"
            >
              <Bot className="h-4 w-4" /> Diagnóstico y Agente
            </Button>
            <Button
              type="button"
              size="sm"
              variant={subView === "cleanup" ? "default" : "outline"}
              onClick={() => setSubView("cleanup")}
              className="gap-2 rounded-full font-bold"
            >
              <Sparkles className="h-4 w-4" /> Limpieza de proveedores ({report.textAffectedProducts.length})
            </Button>
          </div>

          {subView === "agent" && (
            <StoreAgentSection
              products={products}
              categories={categories}
              brands={brands}
              menuItems={menuItems}
              services={services}
              siteContent={siteContent}
              legacyStorageHost={legacyHostInput.trim()}
              blockedTerms={blockedTerms}
              onRefreshStore={runScan}
            />
          )}

          {subView === "cleanup" && (
            <>
          <div className="grid gap-3 md:grid-cols-3">
            <Card className="border-border bg-card">
              <CardContent className="p-4">
                <p className="text-xs font-medium text-muted-foreground">Productos revisados</p>
                <p className="mt-1 text-2xl font-black text-foreground">
                  {report.totalProductsScanned}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {report.textAffectedProducts.length} con menciones o URLs en texto
                </p>
              </CardContent>
            </Card>

            <Card className="border-border bg-card">
              <CardContent className="p-4">
                <p className="text-xs font-medium text-muted-foreground">URLs sueltas en textos</p>
                <p className="mt-1 text-2xl font-black text-[var(--brand-orange)]">
                  {report.totalLooseUrls}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {report.totalBrandMentions} menciones de proveedor detectadas
                </p>
              </CardContent>
            </Card>

            <Card className="border-border bg-card">
              <CardContent className="flex items-start justify-between gap-2 p-4">
                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    Storage antiguo (solo alerta)
                  </p>
                  <p className="mt-1 text-2xl font-black text-foreground">
                    {report.legacyImageProductCount} prod.
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {report.legacyCoverCount} portadas · {report.legacyGalleryCount} galería ·{" "}
                    {report.legacyBrands.length} marcas · {report.legacySiteContent.length} claves
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowLegacyDetails((v) => !v)}
                  className="shrink-0 text-xs"
                >
                  {showLegacyDetails ? "Ocultar" : "Detalle"}
                </Button>
              </CardContent>
            </Card>
          </div>

          {showLegacyDetails && (
            <Card className="rounded-3xl border-border">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm font-black">
                  <ImageOff className="h-4 w-4 text-[var(--brand-orange)]" />
                  Referencias al Storage antiguo ({report.legacyStorageHost || "no configurado"})
                </CardTitle>
                <CardDescription className="text-xs">
                  Este panel NO modifica URLs de imagen automáticamente. Usa este resumen para planificar la migración a tu bucket propio.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 text-xs md:grid-cols-2">
                <div className="rounded-2xl border border-border bg-muted/20 p-3">
                  <p className="font-bold text-foreground">
                    Marcas afectadas ({report.legacyBrands.length})
                  </p>
                  {report.legacyBrands.length === 0 ? (
                    <p className="mt-1 text-muted-foreground">Ninguna marca depende del host antiguo.</p>
                  ) : (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {report.legacyBrands.map((b) => (
                        <li key={b.id}>{b.name}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="rounded-2xl border border-border bg-muted/20 p-3">
                  <p className="font-bold text-foreground">
                    Claves en site_content ({report.legacySiteContent.length})
                  </p>
                  {report.legacySiteContent.length === 0 ? (
                    <p className="mt-1 text-muted-foreground">Ninguna clave depende del host antiguo.</p>
                  ) : (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {report.legacySiteContent.map((sc) => (
                        <li key={sc.key}>
                          <code className="font-mono text-foreground">{sc.key}</code> ({sc.occurrences})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          <Card className="rounded-3xl border-border">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2 text-lg font-black">
                    <Sparkles className="h-5 w-5 text-[var(--brand-orange)]" />
                    Hallazgos en texto ({report.textAffectedProducts.length})
                  </CardTitle>
                  <CardDescription>
                    Revisa el Antes / Después y edita manualmente cualquier frase antes de confirmar.
                  </CardDescription>
                </div>
                {isSuperAdmin && actionableFindings.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={bulkBusy || Boolean(busyId)}
                    onClick={() => setBulkConfirmOpen(true)}
                    className="gap-2 rounded-full bg-[var(--brand-teal-deep)] font-bold text-white hover:opacity-90"
                  >
                    {bulkBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                    Aplicar limpieza a {actionableFindings.filter((a) => a.fieldCount > 0).length} producto(s)
                  </Button>
                )}
              </div>
              {!isSuperAdmin && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                  <Database className="h-3.5 w-3.5" />
                  Modo solo lectura: solo una cuenta Super Admin puede guardar limpiezas en Supabase.
                </p>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {report.textAffectedProducts.length === 0 ? (
                <div className="flex items-center gap-2.5 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                  No se encontraron menciones de proveedores ni URLs sueltas con los criterios actuales.
                </div>
              ) : (
                report.textAffectedProducts.map((finding) => {
                  const isOpen = Boolean(expandedIds[finding.productId]);
                  const { patch, error: patchError } = buildUpdatePatchForProduct(
                    finding,
                    overrides[finding.productId],
                  );
                  const changedFieldCount = Object.keys(patch).length;

                  return (
                    <div
                      key={finding.productId}
                      className="rounded-2xl border border-border bg-background/60 p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-bold text-foreground">{finding.name}</p>
                            {!finding.active && (
                              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
                                Inactivo
                              </span>
                            )}
                            {finding.absorbedBy && (
                              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
                                Absorbido
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            <code className="font-mono">{finding.slug}</code>
                            {finding.matchedTerms.length > 0 && (
                              <> · Términos: <strong>{finding.matchedTerms.join(", ")}</strong></>
                            )}
                            {finding.plainUrls.length > 0 && (
                              <> · {finding.plainUrls.length} URL(s) suelta(s)</>
                            )}
                            {finding.variantTextHits > 0 && (
                              <> · {finding.variantTextHits} variante(s) con coincidencia (revisar en el editor)</>
                            )}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {isSuperAdmin && (
                            <Button
                              type="button"
                              size="sm"
                              disabled={changedFieldCount === 0 || busyId === finding.productId || bulkBusy}
                              onClick={() => setSingleConfirmTarget(finding)}
                              className="rounded-full text-xs font-bold"
                            >
                              {busyId === finding.productId ? (
                                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                              ) : null}
                              Aplicar ({changedFieldCount})
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setExpandedIds((prev) => ({
                                ...prev,
                                [finding.productId]: !isOpen,
                              }))
                            }
                            className="gap-1 rounded-full text-xs"
                          >
                            {isOpen ? (
                              <>
                                Ocultar <ChevronUp className="h-3.5 w-3.5" />
                              </>
                            ) : (
                              <>
                                Revisar <ChevronDown className="h-3.5 w-3.5" />
                              </>
                            )}
                          </Button>
                        </div>
                      </div>

                      {patchError && (
                        <p className="mt-2 flex items-center gap-1.5 text-xs text-destructive">
                          <AlertTriangle className="h-3.5 w-3.5" /> {patchError}
                        </p>
                      )}

                      {isOpen && (
                        <div className="mt-4 space-y-4 border-t border-border pt-4">
                          {finding.fieldChanges.map((ch) => {
                            const manual = overrides[finding.productId]?.[ch.field];
                            const effectiveAfter = manual !== undefined ? manual : ch.after;

                            return (
                              <div key={ch.field} className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-xs font-bold text-foreground">
                                    {FIELD_LABELS[ch.field]}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                                    {ch.removedUrls.length > 0 && (
                                      <span className="text-emerald-700 dark:text-emerald-300">
                                        -{ch.removedUrls.length} URL(s)
                                      </span>
                                    )}
                                    {ch.removedLines.length > 0 && (
                                      <span className="text-emerald-700 dark:text-emerald-300">
                                        -{ch.removedLines.length} línea(s)
                                      </span>
                                    )}
                                    {ch.remainingMentions.length > 0 && manual === undefined && (
                                      <span className="text-amber-600 dark:text-amber-400">
                                        Revisión manual: {ch.remainingMentions.join(", ")}
                                      </span>
                                    )}
                                    {manual !== undefined && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-6 px-2 text-[11px]"
                                        onClick={() => resetOverride(finding.productId, ch.field)}
                                      >
                                        Restaurar propuesta
                                      </Button>
                                    )}
                                  </div>
                                </div>

                                <div className="grid gap-3 md:grid-cols-2">
                                  <div className="space-y-1">
                                    <Label className="text-[11px] text-muted-foreground">
                                      Antes (actual en BD)
                                    </Label>
                                    <Textarea
                                      readOnly
                                      value={ch.before}
                                      rows={Math.min(8, Math.max(3, ch.before.split("\n").length))}
                                      className="bg-muted/40 font-mono text-xs"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <Label className="text-[11px] text-muted-foreground">
                                      Después (editable antes de guardar)
                                    </Label>
                                    <Textarea
                                      value={effectiveAfter}
                                      onChange={(e) =>
                                        updateOverride(finding.productId, ch.field, e.target.value)
                                      }
                                      rows={Math.min(8, Math.max(3, effectiveAfter.split("\n").length))}
                                      className="font-mono text-xs"
                                    />
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
            </>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(singleConfirmTarget)}
        onOpenChange={(open) => {
          if (!open) setSingleConfirmTarget(null);
        }}
        title="Confirmar limpieza de texto"
        description={
          singleConfirmTarget
            ? `Se actualizarán ${singleConfirmCount} campo(s) de texto en "${singleConfirmTarget.name}". No se modificarán precios, stock, imágenes, variantes ni botones.`
            : undefined
        }
        confirmLabel="Guardar cambios"
        cancelLabel="Cancelar"
        variant="default"
        busy={Boolean(busyId)}
        onConfirm={() => {
          if (singleConfirmTarget) {
            return applySingleUpdate(singleConfirmTarget);
          }
        }}
      />

      <ConfirmDialog
        open={bulkConfirmOpen}
        onOpenChange={setBulkConfirmOpen}
        title="Confirmar limpieza en lote"
        description={`Se actualizarán únicamente los campos de texto con cambios en ${actionableFindings.filter((a) => a.fieldCount > 0).length} producto(s). Precios, stock, imágenes, estado activo, variantes y botones permanecerán intactos.`}
        confirmLabel="Aplicar limpieza"
        cancelLabel="Cancelar"
        variant="default"
        busy={bulkBusy}
        onConfirm={applyBulkUpdates}
      />
    </div>
  );
}
