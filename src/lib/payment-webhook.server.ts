import { createHmac } from "node:crypto";
import { z } from "zod";
import { safeSecretEqual } from "@/lib/secret-compare.server";

export const paymentWebhookPayloadSchema = z.object({
  order_id: z.string().uuid(),
  status: z.enum(["paid", "rejected"]),
  reference: z.string().trim().max(200).optional(),
  amount_cop: z.number().finite().nonnegative().optional(),
  amount_in_cents: z.number().finite().nonnegative().optional(),
});

export function verifyPaymentWebhookSignature(
  rawBody: string,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeSecretEqual(expected, signature.trim().toLowerCase());
}

type OrderWebhookRow = {
  id: string;
  customer_name: string | null;
  total_cop: number;
  payment_method_name: string | null;
  payment_status: string | null;
  payment_reference?: string | null;
};

type SupabaseAdminLike = {
  from: (table: "orders") => {
    select: (columns: string) => {
      eq: (col: string, val: string) => {
        maybeSingle: () => Promise<{ data: OrderWebhookRow | null; error: { message: string } | null }>;
      };
    };
    update: (patch: Record<string, unknown>) => {
      eq: (col: string, val: string) => Promise<{ error: { message: string } | null }>;
    };
  };
};

type NotifyTelegramFn = (args: {
  orderId: string;
  customerName: string | null;
  totalCop: number | null;
  paymentMethodName: string | null;
  reference: string | null;
  gateway: string;
}) => Promise<unknown>;

export async function processPaymentWebhook({
  rawBody,
  signature,
  secret,
  supabaseAdmin,
  notifyTelegram,
  notifyRejected,
}: {
  rawBody: string;
  signature: string | null;
  secret: string | undefined;
  supabaseAdmin: SupabaseAdminLike;
  notifyTelegram: NotifyTelegramFn;
  notifyRejected?: (args: {
    orderId: string;
    customerName: string | null;
    totalCop: number | null;
    paymentMethodName: string | null;
    reason: string;
    source: string;
  }) => Promise<unknown>;
}): Promise<{ status: number; body: string | Record<string, unknown> }> {
  if (!secret) return { status: 503, body: "Not configured" };

  if (!verifyPaymentWebhookSignature(rawBody, signature, secret)) {
    return { status: 401, body: "Invalid signature" };
  }

  let parsed: z.infer<typeof paymentWebhookPayloadSchema>;
  try {
    parsed = paymentWebhookPayloadSchema.parse(JSON.parse(rawBody));
  } catch {
    return { status: 400, body: "Invalid payload" };
  }

  const { data: order, error: fetchError } = await supabaseAdmin
    .from("orders")
    .select("id, customer_name, total_cop, payment_method_name, payment_status, payment_reference")
    .eq("id", parsed.order_id)
    .maybeSingle();

  if (fetchError) return { status: 500, body: "Order lookup failed" };
  if (!order) return { status: 404, body: { ok: false, error: "Order not found" } };

  // Nunca degradar ni sobrescribir una orden ya marcada como pagada.
  if (order.payment_status === "pagado") {
    return { status: 200, body: { ok: true, already_paid: true, order_id: order.id } };
  }

  if (parsed.status === "paid") {
    const reportedCop =
      typeof parsed.amount_cop === "number"
        ? parsed.amount_cop
        : typeof parsed.amount_in_cents === "number"
          ? parsed.amount_in_cents / 100
          : null;
    const expectedCop = Number(order.total_cop ?? 0);

    if (reportedCop === null || !Number.isFinite(reportedCop) || reportedCop < expectedCop) {
      if (
        parsed.reference &&
        order.payment_reference === parsed.reference &&
        order.payment_status === "comprobante_enviado"
      ) {
        return {
          status: 200,
          body: { ok: true, already_processed: true, amount_mismatch: true, order_id: order.id },
        };
      }
      const note =
        reportedCop === null
          ? `Webhook reportó pago sin monto confirmado para un pedido de ${expectedCop} COP. Revisar manualmente.`
          : `Webhook reportó ${reportedCop} COP pero el pedido es de ${expectedCop} COP. Revisar manualmente.`;
      const { error: mismatchError } = await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "comprobante_enviado",
          payment_reference: parsed.reference ?? null,
          payment_note: note,
        })
        .eq("id", order.id);
      if (mismatchError) return { status: 500, body: "Update failed" };
      return { status: 200, body: { ok: true, amount_mismatch: true, order_id: order.id } };
    }

    const { error: paidError } = await supabaseAdmin
      .from("orders")
      .update({
        payment_status: "pagado",
        payment_confirmed_at: new Date().toISOString(),
        payment_reference: parsed.reference ?? null,
        payment_note: null,
      })
      .eq("id", order.id);
    if (paidError) return { status: 500, body: "Update failed" };

    try {
      await notifyTelegram({
        orderId: order.id,
        customerName: order.customer_name ?? null,
        totalCop: order.total_cop ?? null,
        paymentMethodName: order.payment_method_name ?? null,
        reference: parsed.reference ?? null,
        gateway: "Webhook Pasarela",
      });
    } catch (err) {
      console.error("[Telegram] Error notificando webhook pago:", err);
    }

    return { status: 200, body: { ok: true, order_id: order.id } };
  }

  if (
    parsed.reference &&
    order.payment_reference === parsed.reference &&
    order.payment_status === "rechazado"
  ) {
    return { status: 200, body: { ok: true, already_processed: true, order_id: order.id } };
  }

  const { error: rejectedError } = await supabaseAdmin
    .from("orders")
    .update({
      payment_status: "rechazado",
      ...(parsed.reference ? { payment_reference: parsed.reference } : {}),
      payment_note: "La pasarela rechazó el pago.",
    })
    .eq("id", order.id);
  if (rejectedError) return { status: 500, body: "Update failed" };

  if (notifyRejected) {
    try {
      await notifyRejected({
        orderId: order.id,
        customerName: order.customer_name ?? null,
        totalCop: order.total_cop ?? null,
        paymentMethodName: order.payment_method_name ?? null,
        reason: "La pasarela rechazó el pago.",
        source: "Webhook Pasarela",
      });
    } catch (err) {
      console.error("[Telegram] Error notificando rechazo de pasarela:", err);
    }
  }

  return { status: 200, body: { ok: true, order_id: order.id } };
}
