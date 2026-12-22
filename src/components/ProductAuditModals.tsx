import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ImagePlus, Loader2, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { compressForWhatsapp } from "@/lib/whatsapp-image";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { QuickBuyButtonsControl } from "@/components/QuickBuyButtonsControl";
import type { ExistingCatalogProduct } from "@/lib/catalog-importer";
import {
  DEFAULT_QUICK_BUY_SELECTION,
  getQuickBuyButtonState,
  type ProductButton,
  type QuickBuySelection,
} from "@/lib/product-buttons";
import {
  buildSafeButtonRepairPlan,
  inspectButtonSet,
  type ButtonAuditIssue,
} from "@/lib/store-agent";

export async function uploadProductPhotoFile(file: File): Promise<string> {
  let prepared = file;
  if (
    prepared.type.startsWith("image/") &&
    prepared.type !== "image/gif" &&
    prepared.type !== "image/svg+xml"
  ) {
    try {
      prepared = await compressForWhatsapp(prepared);
    } catch {
      // Si el navegador no pudo recomprimir, intentamos subir el archivo original válido.
    }
  }
  const safeName = prepared.name.replace(/[^a-zA-Z0-9._-]/g, "_") || "producto.jpg";
  const path = `${crypto.randomUUID()}-${safeName}`;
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

// ---------------------------------------------------------------------------
// 1. Modal de revisión y reparación segura de botones (padre + variantes)
// ---------------------------------------------------------------------------

export type ButtonRepairTarget = {
  product: ExistingCatalogProduct;
  issues: ButtonAuditIssue[];
  blockedTerms?: readonly string[];
  legacyStorageHost?: string;
};

export type ButtonRepairSubmitPayload = {
  productId: string;
  variantId?: string;
  nextButtons: ProductButton[];
  legacyFlagPatch: { show_whatsapp?: boolean; hide_default_cta?: boolean };
  summaryText: string;
};

export function ButtonRepairModal({
  target,
  onClose,
  onConfirm,
  busy,
}: {
  target: ButtonRepairTarget | null;
  onClose: () => void;
  onConfirm: (payload: ButtonRepairSubmitPayload) => Promise<void>;
  busy: boolean;
}) {
  const [scopeVariantId, setScopeVariantId] = useState<string>("");
  const [selection, setSelection] = useState<QuickBuySelection>(DEFAULT_QUICK_BUY_SELECTION);
  const [removeDuplicates, setRemoveDuplicates] = useState(true);
  const [removeCartWhenQuoteOnly, setRemoveCartWhenQuoteOnly] = useState(true);
  const [disableLegacyWhatsapp, setDisableLegacyWhatsapp] = useState(true);

  const activeVariants = useMemo(
    () => (target?.product.variants ?? []).filter((v) => v.is_active !== false),
    [target],
  );

  const selectedVariant = useMemo(
    () => activeVariants.find((v) => v.id === scopeVariantId) ?? null,
    [activeVariants, scopeVariantId],
  );

  useEffect(() => {
    if (!target) return;
    const firstVarIssue = target.issues.find((i) => i.scope === "variant" && i.variantId && i.severity !== "info");
    const defaultVarId = firstVarIssue?.variantId ?? "";
    setScopeVariantId(defaultVarId);
    const qOnly = Boolean(
      defaultVarId
        ? activeVariants.find((v) => v.id === defaultVarId)?.quote_only ?? target.product.quote_only
        : target.product.quote_only,
    );
    setSelection({ whatsapp: true, cart: !qOnly });
    setRemoveDuplicates(true);
    setRemoveCartWhenQuoteOnly(true);
    setDisableLegacyWhatsapp(true);
  }, [target, activeVariants]);

  const rawButtons = useMemo(() => {
    if (!target) return null;
    if (!selectedVariant) return target.product.custom_buttons;
    const rawVars = Array.isArray(target.product.raw_variants) ? target.product.raw_variants : [];
    const foundRaw = rawVars.find(
      (rv) => rv && typeof rv === "object" && (rv as { id?: unknown }).id === selectedVariant.id,
    ) as Record<string, unknown> | undefined;
    return foundRaw && "custom_buttons" in foundRaw
      ? foundRaw.custom_buttons
      : selectedVariant.custom_buttons;
  }, [target, selectedVariant]);

  const effectiveQuoteOnly = selectedVariant
    ? selectedVariant.quote_only ?? Boolean(target?.product.quote_only)
    : Boolean(target?.product.quote_only);

  const currentInspection = useMemo(() => {
    if (!target) return null;
    return inspectButtonSet({
      rawButtons,
      quoteOnly: effectiveQuoteOnly,
      showWhatsapp: selectedVariant ? selectedVariant.show_whatsapp : target.product.show_whatsapp,
      hideDefaultCta: selectedVariant ? selectedVariant.hide_default_cta : target.product.hide_default_cta,
      scope: selectedVariant ? "variant" : "parent",
      variantId: selectedVariant?.id,
      variantName: selectedVariant?.name,
      blockedTerms: target.blockedTerms,
      legacyStorageHost: target.legacyStorageHost,
    });
  }, [target, rawButtons, effectiveQuoteOnly, selectedVariant]);

  const plan = useMemo(() => {
    if (!target) return null;
    return buildSafeButtonRepairPlan({
      rawButtons,
      quoteOnly: effectiveQuoteOnly,
      quickBuySelection: selection,
      removeDuplicates,
      removeCartWhenQuoteOnly,
      disableLegacyWhatsappConflict: !selectedVariant && disableLegacyWhatsapp,
      showWhatsapp: target.product.show_whatsapp,
      hideDefaultCta: target.product.hide_default_cta,
    });
  }, [
    target,
    rawButtons,
    effectiveQuoteOnly,
    selection,
    removeDuplicates,
    removeCartWhenQuoteOnly,
    selectedVariant,
    disableLegacyWhatsapp,
  ]);

  const currentQuick = useMemo(
    () => getQuickBuyButtonState(currentInspection?.summary.parsed ?? []),
    [currentInspection],
  );

  const summaryParts: string[] = [];
  if (plan) {
    if (plan.corruptCleaned > 0) summaryParts.push(`limpiar ${plan.corruptCleaned} fila(s) dañada(s)`);
    if (plan.removedCount > 0) summaryParts.push(`quitar ${plan.removedCount} botón(es) duplicado(s)/incompatible(s)`);
    if (plan.addedWhatsapp) summaryParts.push("agregar Comprar por WhatsApp");
    if (plan.addedCart) summaryParts.push("agregar Añadir al carrito");
    if (plan.legacyFlagPatch.show_whatsapp === false) summaryParts.push("desactivar WhatsApp antiguo duplicado");
    if (plan.legacyFlagPatch.hide_default_cta === false) summaryParts.push("mostrar CTA por defecto");
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !busy && !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl rounded-2xl border-border bg-background">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-foreground">
            Revisar y reparar botones
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {target?.product.name} · Solo modifica botones al confirmar y guarda respaldo para Deshacer.
          </DialogDescription>
        </DialogHeader>

        {target && currentInspection && plan && (
          <div className="space-y-4">
            {activeVariants.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="btn-repair-scope" className="text-xs font-medium">
                  Nivel a revisar
                </Label>
                <select
                  id="btn-repair-scope"
                  value={scopeVariantId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setScopeVariantId(nextId);
                    const nextVar = activeVariants.find((v) => v.id === nextId);
                    const nextQuote = Boolean(nextVar ? nextVar.quote_only ?? target.product.quote_only : target.product.quote_only);
                    setSelection({ whatsapp: true, cart: !nextQuote });
                  }}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                >
                  <option value="">Producto padre ({target.product.name})</option>
                  {activeVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      Variante: {v.name} {v.custom_buttons === null ? "(hereda padre)" : `(${v.custom_buttons.length} botón/es)`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
              <p className="text-xs font-semibold text-foreground">
                Hallazgos detectados ({currentInspection.issues.length})
              </p>
              {currentInspection.issues.length === 0 ? (
                <p className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Sin anomalías en este nivel.
                </p>
              ) : (
                <ul className="space-y-1.5 text-xs">
                  {currentInspection.issues.map((issue, i) => (
                    <li key={`${issue.code}-${i}`} className="flex items-start gap-2">
                      <AlertTriangle
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                          issue.severity === "alta"
                            ? "text-destructive"
                            : issue.severity === "media"
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-muted-foreground"
                        }`}
                      />
                      <span className="text-foreground">{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="pt-1 text-[11px] text-muted-foreground tabular-nums">
                Estado actual: {currentInspection.summary.parsed.length} botón(es) válido(s) · WhatsApp:{" "}
                {currentQuick.whatsappButtons.length} · Carrito: {currentQuick.cartButtons.length}
                {effectiveQuoteOnly ? " · Solo cotización" : ""}
              </p>
            </div>

            <QuickBuyButtonsControl
              compact
              showPreview={false}
              quoteOnly={effectiveQuoteOnly}
              value={selection}
              onChange={setSelection}
              title="Botones rápidos a asegurar"
              description="Solo añade los que falten; conserva enlaces, formularios de pedido y pagos personalizados."
            />

            <div className="space-y-2.5 rounded-xl border border-border p-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="repair-dedupe" className="cursor-pointer font-normal">
                  Eliminar duplicados de WhatsApp o carrito (conserva el primero)
                </Label>
                <Switch
                  id="repair-dedupe"
                  checked={removeDuplicates}
                  onCheckedChange={setRemoveDuplicates}
                />
              </div>
              {effectiveQuoteOnly && (
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="repair-quote-cart" className="cursor-pointer font-normal">
                    Quitar botón de carrito (incompatible con Solo cotización)
                  </Label>
                  <Switch
                    id="repair-quote-cart"
                    checked={removeCartWhenQuoteOnly}
                    onCheckedChange={setRemoveCartWhenQuoteOnly}
                  />
                </div>
              )}
              {!selectedVariant && target.product.show_whatsapp && (
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="repair-legacy-wa" className="cursor-pointer font-normal">
                    Apagar botón antiguo de WhatsApp si ya existe uno personalizado
                  </Label>
                  <Switch
                    id="repair-legacy-wa"
                    checked={disableLegacyWhatsapp}
                    onCheckedChange={setDisableLegacyWhatsapp}
                  />
                </div>
              )}
            </div>

            <div className="rounded-xl border border-border bg-muted/15 p-3 text-xs">
              <p className="font-semibold text-foreground">Resumen del cambio</p>
              <p className="mt-1 text-muted-foreground">
                {summaryParts.length > 0
                  ? `Se aplicará: ${summaryParts.join(", ")}. Total final: ${plan.nextButtons.length} botón(es).`
                  : "No hay cambios automáticos pendientes con esta selección."}
              </p>
              {plan.removedCustomized.length > 0 && (
                <p className="mt-1.5 text-amber-700 dark:text-amber-400">
                  Atención: se quitará(n) {plan.removedCustomized.length} botón(es) con personalización propia (
                  {plan.removedCustomized.map((b) => b.text).join(", ")}). Revisa antes de confirmar.
                </p>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={busy || !target || !plan || summaryParts.length === 0}
            onClick={() => {
              if (!target || !plan) return;
              void onConfirm({
                productId: target.product.id,
                variantId: selectedVariant?.id,
                nextButtons: plan.nextButtons,
                legacyFlagPatch: plan.legacyFlagPatch,
                summaryText: summaryParts.join(", "),
              });
            }}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Confirmar arreglo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// 2. Modal de subida directa de foto local para un producto o variante
// ---------------------------------------------------------------------------

export type PhotoUploadSubmitPayload = {
  productId: string;
  variantId?: string;
  mode: "replace_cover" | "add_gallery";
  uploadedUrl: string;
};

export function LocalPhotoUploadModal({
  product,
  onClose,
  onUploaded,
}: {
  product: ExistingCatalogProduct | null;
  onClose: () => void;
  onUploaded: (payload: PhotoUploadSubmitPayload) => Promise<void>;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [targetVariantId, setTargetVariantId] = useState("");
  const [mode, setMode] = useState<"replace_cover" | "add_gallery">("replace_cover");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeVariants = useMemo(
    () => (product?.variants ?? []).filter((v) => v.is_active !== false),
    [product],
  );

  useEffect(() => {
    if (!product) {
      setSelectedFile(null);
      setPreviewUrl(null);
      setError(null);
      return;
    }
    setTargetVariantId("");
    setMode(product.image_url ? "add_gallery" : "replace_cover");
    setSelectedFile(null);
    setError(null);
  }, [product]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  async function handleSubmit() {
    if (!product || !selectedFile) return;
    setUploading(true);
    setError(null);
    try {
      const url = await uploadProductPhotoFile(selectedFile);
      await onUploaded({
        productId: product.id,
        variantId: targetVariantId || undefined,
        mode,
        uploadedUrl: url,
      });
      onClose();
    } catch (err) {
      setError((err as Error).message || "No se pudo subir la imagen.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog open={Boolean(product)} onOpenChange={(open) => !uploading && !open && onClose()}>
      <DialogContent className="sm:max-w-lg rounded-2xl border-border bg-background">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-foreground">
            Subir foto desde tu computador
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {product?.name} · Se optimiza automáticamente antes de subirse al almacenamiento de la tienda.
          </DialogDescription>
        </DialogHeader>

        {product && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/20 p-3">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Vista previa nueva"
                  className="h-16 w-16 shrink-0 rounded-lg border border-border object-cover"
                />
              ) : product.image_url ? (
                <img
                  src={product.image_url}
                  alt={product.name}
                  className="h-16 w-16 shrink-0 rounded-lg border border-border object-cover"
                />
              ) : (
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground">
                  <ImagePlus className="h-5 w-5" />
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <p className="font-medium text-foreground">
                  {selectedFile ? selectedFile.name : "Elige un archivo JPG, PNG, WEBP o GIF"}
                </p>
                <Label
                  htmlFor="local-photo-input"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Seleccionar archivo
                </Label>
                <input
                  id="local-photo-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSelectedFile(f);
                    setError(null);
                  }}
                />
              </div>
            </div>

            {activeVariants.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="photo-target-var" className="text-xs font-medium">
                  Destino
                </Label>
                <select
                  id="photo-target-var"
                  value={targetVariantId}
                  onChange={(e) => setTargetVariantId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                >
                  <option value="">Producto principal</option>
                  {activeVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      Variante: {v.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="photo-mode" className="text-xs font-medium">
                Cómo guardar la foto
              </Label>
              <select
                id="photo-mode"
                value={mode}
                onChange={(e) => setMode(e.target.value as "replace_cover" | "add_gallery")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              >
                <option value="replace_cover">
                  Reemplazar portada (conservando el resto de la galería)
                </option>
                <option value="add_gallery">Añadir al final de la galería</option>
              </select>
            </div>

            {error && (
              <p className="flex items-center gap-1.5 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={uploading} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={uploading || !selectedFile}
            onClick={() => void handleSubmit()}
          >
            {uploading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Subir y guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// 3. Modal de ajuste rápido de precio / stock / cotización / SKU
// ---------------------------------------------------------------------------

export type QuickInventoryPayload = {
  productId: string;
  variantId?: string;
  price_cop: number;
  stock: number;
  quote_only: boolean;
  sku: string | null;
};

export function QuickInventoryModal({
  product,
  onClose,
  onSave,
  busy,
}: {
  product: ExistingCatalogProduct | null;
  onClose: () => void;
  onSave: (payload: QuickInventoryPayload) => Promise<void>;
  busy: boolean;
}) {
  const [variantId, setVariantId] = useState("");
  const [price, setPrice] = useState("");
  const [stock, setStock] = useState("");
  const [quoteOnly, setQuoteOnly] = useState(false);
  const [sku, setSku] = useState("");
  const [error, setError] = useState<string | null>(null);

  const activeVariants = useMemo(
    () => (product?.variants ?? []).filter((v) => v.is_active !== false),
    [product],
  );

  useEffect(() => {
    if (!product) return;
    setVariantId("");
    setPrice(String(product.price_cop ?? 0));
    setStock(String(product.stock ?? 0));
    setQuoteOnly(Boolean(product.quote_only));
    setSku(product.sku ?? "");
    setError(null);
  }, [product]);

  function handleSelectVariant(nextId: string) {
    setVariantId(nextId);
    setError(null);
    if (!product) return;
    const v = activeVariants.find((item) => item.id === nextId);
    if (v) {
      setPrice(String(v.price_cop ?? product.price_cop ?? 0));
      setStock(String(v.stock ?? product.stock ?? 0));
      setQuoteOnly(Boolean(v.quote_only ?? product.quote_only));
      setSku(v.sku ?? "");
    } else {
      setPrice(String(product.price_cop ?? 0));
      setStock(String(product.stock ?? 0));
      setQuoteOnly(Boolean(product.quote_only));
      setSku(product.sku ?? "");
    }
  }

  async function submit() {
    if (!product) return;
    const pNum = Number(price.replace(/[$,\s]/g, ""));
    const sNum = Number(stock.trim());
    if (!Number.isFinite(pNum) || pNum < 0) {
      setError("Ingresa un precio COP válido (0 o mayor).");
      return;
    }
    if (!Number.isInteger(sNum) || sNum < 0) {
      setError("Ingresa un stock entero válido (0 o mayor).");
      return;
    }
    setError(null);
    await onSave({
      productId: product.id,
      variantId: variantId || undefined,
      price_cop: Math.round(pNum),
      stock: sNum,
      quote_only: quoteOnly,
      sku: sku.trim() || null,
    });
  }

  return (
    <Dialog open={Boolean(product)} onOpenChange={(open) => !busy && !open && onClose()}>
      <DialogContent className="sm:max-w-md rounded-2xl border-border bg-background">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-foreground">
            Ajustar precio e inventario
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            {product?.name} · Se guarda con respaldo para Deshacer.
          </DialogDescription>
        </DialogHeader>

        {product && (
          <div className="space-y-4">
            {activeVariants.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="inv-var" className="text-xs font-medium">
                  Aplicar a
                </Label>
                <select
                  id="inv-var"
                  value={variantId}
                  onChange={(e) => handleSelectVariant(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                >
                  <option value="">Producto padre</option>
                  {activeVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      Variante: {v.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="inv-price" className="text-xs font-medium">
                  Precio (COP)
                </Label>
                <Input
                  id="inv-price"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inv-stock" className="text-xs font-medium">
                  Stock (unidades)
                </Label>
                <Input
                  id="inv-stock"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={stock}
                  onChange={(e) => setStock(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="inv-sku" className="text-xs font-medium">
                SKU (opcional)
              </Label>
              <Input
                id="inv-sku"
                className="font-mono text-xs"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 px-3 py-2.5 text-xs">
              <Label htmlFor="inv-quote" className="cursor-pointer font-medium">
                Solo cotización (sin compra directa)
              </Label>
              <Switch
                id="inv-quote"
                checked={quoteOnly}
                onCheckedChange={setQuoteOnly}
              />
            </div>

            {error && (
              <p className="flex items-center gap-1.5 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="button" disabled={busy} onClick={() => void submit()}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
