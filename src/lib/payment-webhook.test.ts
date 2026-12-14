import { createHmac } from "crypto";
import { describe, expect, it, vi } from "vitest";
import { processPaymentWebhook } from "./payment-webhook.server";

function sign(raw: string, secret: string) {
  return createHmac("sha256", secret).update(raw).digest("hex");
}

function createFakeSupabase(order: {
  id: string;
  customer_name: string | null;
  total_cop: number;
  payment_method_name: string | null;
  payment_status: string | null;
  payment_reference?: string | null;
} | null) {
  const updates: Array<{ patch: Record<string, unknown>; id: string }> = [];
  const supabaseAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: order, error: null }),
        }),
      }),
      update: (patch: Record<string, unknown>) => ({
        eq: async (_col: string, id: string) => {
          updates.push({ patch, id });
          return { error: null };
        },
      }),
    }),
  };
  return { supabaseAdmin, updates };
}

describe("payment-webhook", () => {
  const secret = "whsec_test_123456";
  const orderId = "11111111-1111-4111-8111-111111111111";

  it("rechaza firmas inválidas y secretos faltantes", async () => {
    const { supabaseAdmin } = createFakeSupabase(null);
    const notifyTelegram = vi.fn();

    const unconfigured = await processPaymentWebhook({
      rawBody: "{}",
      signature: "abc",
      secret: "",
      supabaseAdmin,
      notifyTelegram,
    });
    expect(unconfigured.status).toBe(503);

    const invalidSig = await processPaymentWebhook({
      rawBody: JSON.stringify({ order_id: orderId, status: "paid", amount_cop: 50000 }),
      signature: "deadbeef",
      secret,
      supabaseAdmin,
      notifyTelegram,
    });
    expect(invalidSig.status).toBe(401);
  });

  it("nunca degrada ni muta una orden que ya está pagada", async () => {
    const { supabaseAdmin, updates } = createFakeSupabase({
      id: orderId,
      customer_name: "Ana",
      total_cop: 80000,
      payment_method_name: "Pasarela",
      payment_status: "pagado",
    });
    const notifyTelegram = vi.fn();

    const rawBody = JSON.stringify({
      order_id: orderId,
      status: "rejected",
      reference: "TX-1",
    });
    const res = await processPaymentWebhook({
      rawBody,
      signature: sign(rawBody, secret),
      secret,
      supabaseAdmin,
      notifyTelegram,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, already_paid: true, order_id: orderId });
    expect(updates).toHaveLength(0);
    expect(notifyTelegram).not.toHaveBeenCalled();
  });

  it("exige monto reportado >= total_cop antes de marcar como pagado", async () => {
    const { supabaseAdmin, updates } = createFakeSupabase({
      id: orderId,
      customer_name: "Carlos",
      total_cop: 100000,
      payment_method_name: "Pasarela",
      payment_status: "pendiente",
    });
    const notifyTelegram = vi.fn();

    const missingAmountBody = JSON.stringify({
      order_id: orderId,
      status: "paid",
      reference: "TX-MISSING-AMT",
    });
    const resMissing = await processPaymentWebhook({
      rawBody: missingAmountBody,
      signature: sign(missingAmountBody, secret),
      secret,
      supabaseAdmin,
      notifyTelegram,
    });
    expect(resMissing.status).toBe(200);
    expect(resMissing.body).toEqual({ ok: true, amount_mismatch: true, order_id: orderId });
    expect(updates[0].patch.payment_status).toBe("comprobante_enviado");
    expect(notifyTelegram).not.toHaveBeenCalled();

    const underpaidBody = JSON.stringify({
      order_id: orderId,
      status: "paid",
      reference: "TX-UNDER",
      amount_cop: 50000,
    });
    const resUnder = await processPaymentWebhook({
      rawBody: underpaidBody,
      signature: sign(underpaidBody, secret),
      secret,
      supabaseAdmin,
      notifyTelegram,
    });
    expect(resUnder.status).toBe(200);
    expect(resUnder.body).toEqual({ ok: true, amount_mismatch: true, order_id: orderId });
    expect(updates[1].patch.payment_status).toBe("comprobante_enviado");
    expect(notifyTelegram).not.toHaveBeenCalled();
  });

  it("marca pagado y notifica a Telegram cuando el monto cubre total_cop", async () => {
    const { supabaseAdmin, updates } = createFakeSupabase({
      id: orderId,
      customer_name: "Laura",
      total_cop: 120000,
      payment_method_name: "Pasarela",
      payment_status: "pendiente",
    });
    const notifyTelegram = vi.fn(async () => undefined);

    const rawBody = JSON.stringify({
      order_id: orderId,
      status: "paid",
      reference: "TX-OK-120",
      amount_in_cents: 12000000,
    });
    const res = await processPaymentWebhook({
      rawBody,
      signature: sign(rawBody, secret),
      secret,
      supabaseAdmin,
      notifyTelegram,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, order_id: orderId });
    expect(updates[0].patch.payment_status).toBe("pagado");
    expect(updates[0].patch.payment_reference).toBe("TX-OK-120");
    expect(notifyTelegram).toHaveBeenCalledTimes(1);
  });

  it("evita reprocesar y re-notificar un rechazo duplicado con la misma referencia (anti-replay)", async () => {
    const { supabaseAdmin, updates } = createFakeSupabase({
      id: orderId,
      customer_name: "Mario",
      total_cop: 75000,
      payment_method_name: "Pasarela",
      payment_status: "rechazado",
      payment_reference: "TX-REJ-1",
    });
    const notifyTelegram = vi.fn(async () => undefined);
    const notifyRejected = vi.fn(async () => undefined);

    const rawBody = JSON.stringify({
      order_id: orderId,
      status: "rejected",
      reference: "TX-REJ-1",
    });
    const res = await processPaymentWebhook({
      rawBody,
      signature: sign(rawBody, secret),
      secret,
      supabaseAdmin,
      notifyTelegram,
      notifyRejected,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, already_processed: true, order_id: orderId });
    expect(updates).toHaveLength(0);
    expect(notifyRejected).not.toHaveBeenCalled();
  });
});
