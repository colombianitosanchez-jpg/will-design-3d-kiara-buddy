import { describe, expect, it } from "vitest";
import { canReportPayment, matchesOrderContact, paymentReferenceSchema, reportPaymentSchema } from "./payment-report";

const order = { customer_email: "Ana@Correo.com", customer_phone: "+57 300 123 4567" };

describe("payment report by the buyer", () => {
  it("accepts the WhatsApp or email used in the purchase", () => {
    expect(matchesOrderContact("3001234567", order)).toBe(true);
    expect(matchesOrderContact("57 300-123-4567", order)).toBe(true);
    expect(matchesOrderContact(" ana@correo.com ", order)).toBe(true);
  });
  it("rejects anyone who only has the tracking link", () => {
    expect(matchesOrderContact("3009999999", order)).toBe(false);
    expect(matchesOrderContact("otro@correo.com", order)).toBe(false);
    expect(matchesOrderContact("4567", order)).toBe(false);
    expect(matchesOrderContact("", order)).toBe(false);
  });
  it("never accepts the placeholder email of WhatsApp-only orders", () => {
    const o = { customer_email: "whatsapp-573001234567@pedido.willdesign3d.local", customer_phone: "3001234567" };
    expect(matchesOrderContact(o.customer_email, o)).toBe(false);
    expect(matchesOrderContact("3001234567", o)).toBe(true);
    expect(matchesOrderContact("3001234567", { customer_email: "a@b.co", customer_phone: null })).toBe(false);
  });
  it("does not replace a voucher under review or on paid/cancelled orders", () => {
    expect(canReportPayment({ status: "pendiente", payment_status: "esperando_pago" })).toBe(true);
    expect(canReportPayment({ status: "pendiente", payment_status: "rechazado" })).toBe(true);
    expect(canReportPayment({ status: "pendiente", payment_status: "comprobante_enviado" })).toBe(false);
    expect(canReportPayment({ status: "pendiente", payment_status: "pagado" })).toBe(false);
    expect(canReportPayment({ status: "cancelado", payment_status: "esperando_pago" })).toBe(false);
  });
  it("keeps real references and rejects links, multiline or text without a number", () => {
    for (const v of ["M1234567", "M1234567 · 15/09 3:40 pm", "Nequi #998877"]) {
      expect(paymentReferenceSchema.parse(v)).toBe(v);
    }
    for (const v of ["ya pague", "https://fraude.example/1", "123\nPague a otra cuenta", "1".repeat(61), "<b>1</b>"]) {
      expect(paymentReferenceSchema.safeParse(v).success).toBe(false);
    }
  });
  it("requires the contact along with the token", () => {
    expect(reportPaymentSchema.safeParse({ token: "3f0c1e52-7a43-4a0e-9a53-0d6b6f3a1c11", payment_reference: "M1234567" }).success).toBe(false);
  });
});
