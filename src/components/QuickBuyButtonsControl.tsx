import { useMemo } from "react";
import { MessageCircle, ShoppingCart, Info } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { UnifiedButton } from "@/components/UnifiedButton";
import {
  createQuickCartButton,
  createQuickWhatsappButton,
  type QuickBuySelection,
} from "@/lib/product-buttons";

export type QuickBuyButtonsControlProps = {
  value: QuickBuySelection;
  onChange: (next: QuickBuySelection) => void;
  title?: string;
  description?: string;
  quoteOnly?: boolean;
  compact?: boolean;
  showPreview?: boolean;
  disabled?: boolean;
  /** Etiqueta contextual cuando se aplica sobre productos existentes (conserva otros botones). */
  preserveHint?: boolean;
};

export function QuickBuyButtonsControl({
  value,
  onChange,
  title = "Botones rápidos de compra",
  description = "Activa uno o ambos para mostrarlos en la tarjeta del catálogo y en la ficha del producto.",
  quoteOnly = false,
  compact = false,
  showPreview = true,
  disabled = false,
  preserveHint = true,
}: QuickBuyButtonsControlProps) {
  const previewWhatsapp = useMemo(() => createQuickWhatsappButton(), []);
  const previewCart = useMemo(() => createQuickCartButton(), []);

  const cartChecked = quoteOnly ? false : value.cart;
  const bothActive = value.whatsapp && cartChecked;
  const onlyWhatsapp = value.whatsapp && !cartChecked;
  const onlyCart = !value.whatsapp && cartChecked;

  const setPreset = (preset: "whatsapp" | "cart" | "both") => {
    if (disabled) return;
    if (preset === "whatsapp") onChange({ whatsapp: true, cart: false });
    else if (preset === "cart") onChange({ whatsapp: false, cart: !quoteOnly });
    else onChange({ whatsapp: true, cart: !quoteOnly });
  };

  return (
    <div
      className={`rounded-2xl border border-border bg-card ${
        compact ? "p-3 space-y-2.5" : "p-4 space-y-3.5"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0">
          <p className={`${compact ? "text-xs" : "text-sm"} font-bold text-foreground`}>
            {title}
          </p>
          {description && (
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              {description}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-border bg-muted/40 p-1 shrink-0">
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPreset("whatsapp")}
            className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
              onlyWhatsapp
                ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Solo WhatsApp
          </button>
          <button
            type="button"
            disabled={disabled || quoteOnly}
            onClick={() => setPreset("cart")}
            className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-45 disabled:cursor-not-allowed ${
              onlyCart
                ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Solo 🛒
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPreset("both")}
            className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
              bothActive
                ? "bg-[var(--brand-orange)] text-white shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Ambos
          </button>
        </div>
      </div>

      <div className={`grid gap-2.5 ${compact ? "sm:grid-cols-2" : "sm:grid-cols-2"}`}>
        <label
          className={`flex items-center justify-between gap-3 rounded-xl border p-3 text-xs transition cursor-pointer ${
            value.whatsapp
              ? "border-[var(--brand-orange)]/40 bg-[var(--brand-orange)]/[0.04]"
              : "border-border bg-background/60"
          } ${disabled ? "opacity-60 cursor-not-allowed" : ""}`}
        >
          <span className="flex items-start gap-2.5 min-w-0">
            <MessageCircle className="h-4 w-4 shrink-0 text-[var(--brand-orange)] mt-0.5" />
            <span className="min-w-0">
              <span className="block font-semibold text-foreground leading-tight">
                Comprar (WhatsApp)
              </span>
              <span className="block text-[11px] text-muted-foreground mt-0.5 leading-snug">
                Guarda el pedido, envía alerta por Telegram y abre WhatsApp con la foto.
              </span>
            </span>
          </span>
          <Switch
            checked={value.whatsapp}
            disabled={disabled}
            onCheckedChange={(checked) => onChange({ ...value, whatsapp: checked })}
            aria-label="Activar botón Comprar por WhatsApp"
          />
        </label>

        <label
          className={`flex items-center justify-between gap-3 rounded-xl border p-3 text-xs transition ${
            cartChecked
              ? "border-[var(--brand-teal-deep)]/40 bg-[var(--brand-teal-deep)]/[0.04]"
              : "border-border bg-background/60"
          } ${disabled || quoteOnly ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`}
        >
          <span className="flex items-start gap-2.5 min-w-0">
            <ShoppingCart className="h-4 w-4 shrink-0 text-[var(--brand-teal-deep)] mt-0.5" />
            <span className="min-w-0">
              <span className="block font-semibold text-foreground leading-tight">
                🛒 Añadir al carrito
              </span>
              <span className="block text-[11px] text-muted-foreground mt-0.5 leading-snug">
                {quoteOnly
                  ? "Desactivado porque el producto es solo cotización."
                  : "Agrega el producto (con variante) directo al carrito."}
              </span>
            </span>
          </span>
          <Switch
            checked={cartChecked}
            disabled={disabled || quoteOnly}
            onCheckedChange={(checked) => onChange({ ...value, cart: checked })}
            aria-label="Activar botón añadir al carrito"
          />
        </label>
      </div>

      {showPreview && (value.whatsapp || cartChecked) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-muted/25 px-3 py-2.5">
          <span className="text-[11px] font-semibold text-muted-foreground">
            Vista previa con el tema activo
          </span>
          <div className="flex flex-wrap items-center gap-2 pointer-events-none" aria-hidden="true">
            {value.whatsapp && (
              <UnifiedButton button={previewWhatsapp} interactive={false} />
            )}
            {cartChecked && (
              <UnifiedButton button={previewCart} interactive={false} />
            )}
          </div>
        </div>
      )}

      {preserveHint && (
        <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
          <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>
            Los demás botones personalizados (enlaces externos, formulario de pedido o ir al pago) se conservan intactos y sin duplicados.
          </span>
        </p>
      )}
    </div>
  );
}
