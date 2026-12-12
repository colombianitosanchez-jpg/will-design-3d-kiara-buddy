import { describe, expect, it, vi } from "vitest";
import { authorizeShippingGuide, shippingGuideSchema } from "./shipping-guide";

const from = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from } }));
vi.mock("@/lib/telegram.server", () => ({ notifyTelegramStatusChange: notify }));

describe("shipping guide identifiers", () => {
  it("keeps valid courier and numeric identifiers", () => {
    for (const value of ["SERVI-9988", "TCC-44", "1234567890", "1Z999AA10123456784"]) {
      expect(shippingGuideSchema.parse(value)).toBe(value);
    }
  });
  it("supports a status change without a guide", () => {
    expect(shippingGuideSchema.parse(undefined)).toBe("");
    expect(shippingGuideSchema.parse("")).toBe("");
  });
  it("employees can send only numeric identifiers, not text in business messages", () => {
    expect(authorizeShippingGuide("empleado", "1234567890")).toBe("1234567890");
    expect(authorizeShippingGuide("empleado", "")).toBe("");
    expect(() => authorizeShippingGuide("empleado", "PagueAqui123")).toThrow(/Super Admin/);
    expect(() => authorizeShippingGuide("empleado", "TCC-44")).toThrow(/Super Admin/);
    expect(authorizeShippingGuide("super_admin", "TCC-44")).toBe("TCC-44");
  });
  it("rejects message text, links, multiline and oversized inputs", () => {
    for (const value of ["Pague a otra cuenta 123", "Su pedido fue cancelado", "https://fraude.example/123", "123\nPague", "A".repeat(60) + "1"]) {
      expect(shippingGuideSchema.safeParse(value).success).toBe(false);
    }
  });
  it("rejects invalid guides before changing orders or sending messages", async () => {
    const { updateOrderStatusAndNotify } = await import("./notifications.server");
    await expect(updateOrderStatusAndNotify({ orderId: "order-id", status: "enviado", guia: "Pague a otro número 123" })).rejects.toThrow();
    expect(from).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});