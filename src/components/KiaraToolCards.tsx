import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, ExternalLink, Loader2, MessageCircle, Receipt, ShoppingCart } from "lucide-react";
import { Link } from "@tanstack/react-router";
import type { KiaraOrderData, KiaraProductsData, KiaraServiceQuoteData } from "@/lib/kiara-chat";
import { confirmQuoteOrder } from "@/lib/kiara-orders.functions";
import { formatOrderCode, normalizeWhatsAppDigits } from "@/lib/notification-templates";
import { formatReadableOrderError } from "@/lib/order-validation";
import { getContactInfo, waLink } from "@/lib/catalog";
import { useSiteContent } from "@/hooks/use-site-content";
import { openExternalUrl } from "@/lib/whatsapp";

const cop = (n: number) =>
  (Number(n) || 0).toLocaleString("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  });

/** Tarjeta interactiva de cotización generada por Kiara, con paso a pedido. */
export function KiaraQuoteCard({ quote }: { quote: KiaraServiceQuoteData }) {
  const confirm = useServerFn(confirmQuoteOrder);
  const { content } = useSiteContent();
  const brandWhatsapp = getContactInfo(content).whatsapp;
  const [openForm, setOpenForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<{
    orderId: string;
    publicToken?: string;
    orderCode: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    customer_name: "",
    customer_email: "",
    customer_phone: "",
    shipping_address: "",
    shipping_city: "",
  });

  const resumen = (quote.answers ?? []).map((a) => `${a.label}: ${a.value}`).join(" · ");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!normalizeWhatsAppDigits(form.customer_phone)) {
      setError("Ingresa un número de WhatsApp válido (mínimo 7 dígitos).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await confirm({
        data: {
          ...form,
          notes: `${quote.project_name} · ${resumen}`.slice(0, 800),
          service_slug: quote.service_slug,
          answers: quote.answers ?? [],
          quantity: quote.quantity,
        },
      });
      setCreatedOrder({
        orderId: res.order_id,
        publicToken: res.public_token,
        orderCode: res.order_code || formatOrderCode(res.order_id),
      });
    } catch (e) {
      setError(formatReadableOrderError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 w-full rounded-2xl border border-border bg-background p-3 shadow-sm">
      <div className="flex items-center gap-2">
        <Receipt className="h-4 w-4 text-[var(--brand-orange)]" />
        <p className="text-sm font-bold">{quote.project_name}</p>
      </div>
      {resumen && <p className="mt-0.5 text-[11px] text-muted-foreground">{resumen}</p>}

      <div className="mt-2 space-y-1 border-t border-dashed border-border pt-2 text-[11px]">
        {(quote.lines ?? []).map((l, i) => (
          <div key={`${l.label}-${i}`} className="flex justify-between gap-2 text-muted-foreground">
            <span>
              {l.label}
              {l.detail ? ` · ${l.detail}` : ""}
            </span>
            <span className="whitespace-nowrap">{cop(l.amount)}</span>
          </div>
        ))}
        {quote.quantity > 1 && (
          <div className="flex justify-between text-muted-foreground">
            <span>Cantidad</span>
            <span>
              {quote.quantity} × {cop(quote.unit_price_cop)}
            </span>
          </div>
        )}
        <div className="flex justify-between border-t border-border pt-1 text-sm font-black text-foreground">
          <span>Total estimado</span>
          <span>{cop(quote.total_cop)}</span>
        </div>
      </div>


      {quote.requires_approval ? (
        <div className="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-900">
          <p className="font-bold">⚠️ Requiere revisión previa del taller</p>
          <p>
            Nuestro equipo debe revisar los detalles antes de confirmar el precio final y habilitar el pago.
          </p>
          {brandWhatsapp && (
            <a
              href={waLink(
                brandWhatsapp,
                `Hola Will Design 3D, cotización con Kiara para ${quote.project_name}${resumen ? ` (${resumen})` : ""} — estimado ${cop(quote.total_cop)}. Quisiera revisión del taller.`,
              )}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(ev) => {
                const href = waLink(
                  brandWhatsapp,
                  `Hola Will Design 3D, cotización con Kiara para ${quote.project_name}${resumen ? ` (${resumen})` : ""} — estimado ${cop(quote.total_cop)}. Quisiera revisión del taller.`,
                );
                if (typeof window !== "undefined" && window.self !== window.top) {
                  ev.preventDefault();
                  openExternalUrl(href);
                }
              }}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[#25D366] px-3 py-2 text-xs font-bold text-white transition hover:brightness-95"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              Solicitar revisión por WhatsApp
            </a>
          )}
        </div>
      ) : createdOrder ? (
        <div className="mt-3 space-y-2 rounded-xl border border-[var(--brand-teal)]/40 bg-muted/40 p-2.5">
          <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--brand-teal-deep)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            ¡Pedido {createdOrder.orderCode} registrado!
          </p>
          <div className="flex flex-wrap gap-1.5">
            {createdOrder.publicToken && (
              <Link
                to="/pedido/$token"
                params={{ token: createdOrder.publicToken }}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-full bg-[var(--brand-orange)] px-3 py-1.5 text-[11px] font-bold text-white transition hover:opacity-90"
              >
                <ExternalLink className="h-3 w-3" />
                Ver seguimiento y pagar
              </Link>
            )}
            {brandWhatsapp && (
              <a
                href={waLink(
                  brandWhatsapp,
                  `Hola Will Design 3D, acabo de confirmar el pedido ${createdOrder.orderCode} (${quote.project_name}) por ${cop(quote.total_cop)} con Kiara. Quiero coordinar el pago y la producción.`,
                )}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(ev) => {
                  const href = waLink(
                    brandWhatsapp,
                    `Hola Will Design 3D, acabo de confirmar el pedido ${createdOrder.orderCode} (${quote.project_name}) por ${cop(quote.total_cop)} con Kiara. Quiero coordinar el pago y la producción.`,
                  );
                  if (typeof window !== "undefined" && window.self !== window.top) {
                    ev.preventDefault();
                    openExternalUrl(href);
                  }
                }}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-full bg-[#25D366] px-3 py-1.5 text-[11px] font-bold text-white transition hover:brightness-95"
              >
                <MessageCircle className="h-3 w-3" />
                Coordinar por WhatsApp
              </a>
            )}
          </div>
        </div>
      ) : openForm ? (
        <form onSubmit={submit} className="mt-3 space-y-2">
          {(
            [
              ["customer_name", "Nombre completo", "text", true],
              ["customer_email", "Correo", "email", true],
              ["customer_phone", "WhatsApp (ej: 300 123 4567)", "tel", true],
              ["shipping_address", "Dirección de envío", "text", true],
              ["shipping_city", "Ciudad", "text", false],
            ] as const
          ).map(([key, label, type, req]) => (
            <input
              key={key}
              type={type}
              required={req}
              placeholder={label}
              value={form[key]}
              onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-ring"
            />
          ))}
          {error && <p className="text-[11px] font-semibold text-red-600">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--brand-wine)] px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Enviar pedido
          </button>
        </form>
      ) : (
        <button
          onClick={() => setOpenForm(true)}
          className="mt-3 w-full rounded-full bg-[var(--brand-orange)] px-4 py-2 text-xs font-bold text-white hover:opacity-90"
        >
          Confirmar pedido
        </button>
      )}
    </div>
  );
}

/** Confirmación de pedido creado directamente por Kiara. */
export function KiaraOrderCard({ order }: { order: KiaraOrderData }) {
  const { content } = useSiteContent();
  const brandWhatsapp = getContactInfo(content).whatsapp;
  const orderCode = order.order_code || formatOrderCode(order.order_id);
  const waMessage = `Hola Will Design 3D, acabo de registrar mi pedido ${orderCode} por ${cop(order.total_cop)} desde el chat con Kiara. Quiero coordinar el pago y envío.`;
  const waHref = brandWhatsapp ? waLink(brandWhatsapp, waMessage) : "";

  return (
    <div className="mt-2 w-full rounded-2xl border border-[var(--brand-teal)] bg-background p-3 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--brand-teal-deep)]">
          <CheckCircle2 className="h-4 w-4" /> Pedido registrado
        </p>
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-[10px] font-bold">
          {orderCode}
        </span>
      </div>
      <ul className="mt-2 space-y-1 text-[11px] text-muted-foreground">
        {order.items.map((it, i) => (
          <li key={i} className="flex justify-between gap-2">
            <span>
              {it.quantity}× {it.product_name}
            </span>
            <span>{cop(it.unit_price_cop * it.quantity)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-1 flex justify-between border-t border-border pt-1 text-sm font-black">
        <span>Total</span>
        <span>{cop(order.total_cop)}</span>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {order.public_token && (
          <Link
            to="/pedido/$token"
            params={{ token: order.public_token }}
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-full bg-[var(--brand-orange)] px-3 py-1.5 text-[11px] font-bold text-white transition hover:opacity-90"
          >
            <ExternalLink className="h-3 w-3" />
            Ver seguimiento y pagar
          </Link>
        )}
        {waHref && (
          <a
            href={waHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(ev) => {
              if (typeof window !== "undefined" && window.self !== window.top) {
                ev.preventDefault();
                openExternalUrl(waHref);
              }
            }}
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-full bg-[#25D366] px-3 py-1.5 text-[11px] font-bold text-white transition hover:brightness-95"
          >
            <MessageCircle className="h-3 w-3" />
            Coordinar por WhatsApp
          </a>
        )}
      </div>
    </div>
  );
}

/** Productos reales del catálogo con enlace directo de compra. */
export function KiaraProductsCard({ products }: { products: KiaraProductsData }) {
  return (
    <div className="mt-2 w-full space-y-2">
      {products.items.map((p) => (
        <div
          key={p.slug}
          className="flex gap-2 rounded-2xl border border-border bg-background p-2 shadow-sm"
        >
          {p.image_url && (
            <img
              src={p.image_url}
              alt={p.name}
              loading="lazy"
              className="h-16 w-16 shrink-0 rounded-xl object-cover"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-bold">{p.name}</p>
            <p className="text-[10px] text-muted-foreground">
              {[p.brand, p.category].filter(Boolean).join(" · ")}
              {p.in_stock ? " · disponible" : " · bajo pedido"}
            </p>
            {p.variants_summary && (
              <p className="truncate text-[10px] text-muted-foreground">
                Opciones: {p.variants_summary}
              </p>
            )}
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="text-sm font-black text-[var(--brand-wine)]">
                {cop(p.price_cop)}
              </span>
              <Link
                to="/tienda/$slug"
                params={{ slug: p.slug }}
                className="flex items-center gap-1 rounded-full bg-[var(--brand-orange)] px-3 py-1.5 text-[11px] font-bold text-white hover:opacity-90"
              >
                <ShoppingCart className="h-3 w-3" /> Comprar
              </Link>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
