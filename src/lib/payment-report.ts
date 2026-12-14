import { z } from "zod";
import { normalizeWhatsAppDigits } from "@/lib/notification-templates";

/** Correos de relleno creados cuando el cliente solo dejó WhatsApp; no prueban identidad. */
const PLACEHOLDER_EMAIL_SUFFIX = "@pedido.willdesign3d.local";

export const paymentReferenceSchema = z
  .string()
  .trim()
  .min(3, "Escribe el número de comprobante.")
  .max(60, "La referencia es demasiado larga.")
  .regex(/^[\p{L}\p{N} .,:·#/_-]+$/u, "Usa solo letras, números y signos simples.")
  .refine((v) => /\d/.test(v), "La referencia debe incluir el número del comprobante.")
  .refine((v) => !v.includes("//"), "La referencia no puede ser un enlace.");

export const reportPaymentSchema = z.object({
  token: z.string().uuid(),
  payment_reference: paymentReferenceSchema,
  contact: z.string().trim().min(5, "Escribe el WhatsApp o correo que usaste en la compra.").max(160),
});

export type OrderContact = { customer_email: string | null; customer_phone: string | null };

/** El comprador se identifica con el WhatsApp o el correo que dejó al comprar. */
export function matchesOrderContact(input: string, order: OrderContact): boolean {
  const value = input.trim().toLowerCase();
  if (!value) return false;

  const email = (order.customer_email ?? "").trim().toLowerCase();
  if (value.includes("@")) {
    return Boolean(email) && !email.endsWith(PLACEHOLDER_EMAIL_SUFFIX) && value === email;
  }

  const given = normalizeWhatsAppDigits(value);
  const stored = normalizeWhatsAppDigits(order.customer_phone);
  if (!given || !stored) return false;
  if (given === stored) return true;
  return given.length >= 10 && stored.length >= 10 && given.slice(-10) === stored.slice(-10);
}

/** Estados desde los que el cliente puede reportar: nunca reemplaza un comprobante en revisión. */
export const REPORTABLE_PAYMENT_STATUSES = ["esperando_pago", "rechazado"] as const;

export function canReportPayment(order: { status: string; payment_status: string }): boolean {
  if (order.status === "cancelado") return false;
  return (REPORTABLE_PAYMENT_STATUSES as readonly string[]).includes(order.payment_status);
}

/**
 * Estados de pago que cada rol puede pasar a «rechazado» desde el panel.
 * Un pago ya confirmado solo lo revierte el Super Admin.
 */
export function rejectableStatuses(
  role: string,
): Array<"esperando_pago" | "comprobante_enviado" | "pagado"> {
  return role === "super_admin"
    ? ["esperando_pago", "comprobante_enviado", "pagado"]
    : ["esperando_pago", "comprobante_enviado"];
}
