import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { rejectableStatuses } from "@/lib/payment-report";

async function assertTeam(context: { supabase: unknown; userId: string }) {
  const supabase = context.supabase as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (
          c: string,
          v: string,
        ) => { maybeSingle: () => Promise<{ data: { role: string; is_active: boolean } | null }> };
      };
    };
  };
  const { data } = await supabase
    .from("user_roles")
    .select("role, is_active")
    .eq("user_id", context.userId)
    .maybeSingle();
  if (!data || !data.is_active || !["empleado", "super_admin"].includes(data.role)) {
    throw new Error("No tienes permiso para gestionar pagos");
  }
  return data.role;
}

/** Confirma el pago: el pedido queda pagado y pasa automáticamente a empacando. */
export const confirmPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) => z.object({ order_id: z.string().uuid() }).parse(data))
  .handler(async ({ data, context }) => {
    const role = await assertTeam(context as never);
    // Solo el Super Admin confirma pagos manualmente: evita que un empleado apruebe pedidos propios sin cobro.
    if (role !== "super_admin") throw new Error("Solo el Super Admin puede confirmar pagos");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: order, error } = await supabaseAdmin
      .from("orders")
      .update({
        payment_status: "pagado",
        payment_confirmed_at: new Date().toISOString(),
        payment_note: null,
      })
      .eq("id", data.order_id)
      .select("id, customer_name, total_cop, payment_method_name, payment_reference")
      .single();
    if (error) throw new Error(error.message);

    try {
      const { notifyTelegramPaymentConfirmed } = await import("@/lib/telegram.server");
      await notifyTelegramPaymentConfirmed({
        orderId: order?.id ?? data.order_id,
        customerName: order?.customer_name ?? null,
        totalCop: order?.total_cop ?? null,
        paymentMethodName: order?.payment_method_name ?? null,
        reference: order?.payment_reference ?? null,
        gateway: "Confirmado en Panel",
      });
    } catch (err) {
      console.error("[Telegram] Error notificando pago confirmado:", err);
    }

    return { ok: true as const };
  });

/** Rechaza el comprobante y deja una nota visible para el cliente. */
export const rejectPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: unknown) =>
    z
      .object({
        order_id: z.string().uuid(),
        note: z.string().trim().max(500).optional().default(""),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const role = await assertTeam(context as never);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const note = data.note || "No pudimos verificar el pago. Escríbenos por WhatsApp.";
    // Un pago ya confirmado solo lo puede revertir el Super Admin: un empleado
    // rechaza comprobantes pendientes, nunca deshace un cobro aprobado.
    const statuses = rejectableStatuses(role);
    const { data: rows, error } = await supabaseAdmin
      .from("orders")
      .update({ payment_status: "rechazado", payment_note: note })
      .eq("id", data.order_id)
      .in("payment_status", statuses)
      .select("id, customer_name, total_cop, payment_method_name");
    if (error) throw new Error(error.message);
    const order = rows?.[0];
    if (!order) {
      throw new Error(
        role === "super_admin"
          ? "No encontramos ese pedido o ya estaba rechazado."
          : "Este pago ya fue confirmado o rechazado. Solo el Super Admin puede cambiarlo.",
      );
    }

    try {
      const { notifyTelegramPaymentRejected } = await import("@/lib/telegram.server");
      await notifyTelegramPaymentRejected({
        orderId: order.id,
        customerName: order.customer_name ?? null,
        totalCop: order.total_cop ?? null,
        paymentMethodName: order.payment_method_name ?? null,
        reason: note,
        source: "Rechazado en Panel",
      });
    } catch (err) {
      console.error("[Telegram] Error notificando pago rechazado:", err);
    }

    return { ok: true as const };
  });
