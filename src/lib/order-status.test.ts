import { describe, expect, it } from "vitest";
import { canTransitionOrderStatus } from "./order-status";

describe("order status integrity", () => {
  it("allows forward progress and cancellation before delivery", () => {
    expect(canTransitionOrderStatus("pendiente", "empacando")).toBe(true);
    expect(canTransitionOrderStatus("empacando", "enviado")).toBe(true);
    expect(canTransitionOrderStatus("enviado", "entregado")).toBe(true);
    expect(canTransitionOrderStatus("pendiente", "cancelado")).toBe(true);
  });
  it("rejects backwards and terminal transitions", () => {
    expect(canTransitionOrderStatus("enviado", "empacando")).toBe(false);
    expect(canTransitionOrderStatus("entregado", "enviado")).toBe(false);
    expect(canTransitionOrderStatus("cancelado", "pendiente")).toBe(false);
    expect(canTransitionOrderStatus("unknown", "enviado")).toBe(false);
  });
});