import { describe, expect, it } from "vitest";
import { resolveCartLine } from "./cart-lines";
import { rejectableStatuses } from "./payment-report";

const product = {
  name: "Filamento PLA",
  price_cop: 90000,
  active: true,
  variants: [
    { id: "rojo", name: "Rojo", price_cop: 95000, is_active: true },
    { id: "azul", name: "Azul", price_cop: 70000, is_active: false },
  ],
};

describe("resolveCartLine", () => {
  it("charges the active variant price", () => {
    const line = resolveCartLine(product, "rojo");
    expect(line.unit_price_cop).toBe(95000);
    expect(line.product_name).toBe("Filamento PLA — Rojo");
  });
  it("rejects a deactivated variant instead of charging the parent price", () => {
    expect(() => resolveCartLine(product, "azul")).toThrow(/ya no está disponible/);
    expect(() => resolveCartLine(product, "no-existe")).toThrow(/ya no está disponible/);
  });
  it("rejects a missing or deactivated product instead of dropping the line", () => {
    expect(() => resolveCartLine(undefined, null)).toThrow();
    expect(() => resolveCartLine({ ...product, active: false }, null)).toThrow("Un producto de tu carrito ya no está disponible. Quítalo para continuar.");
  });
  it("uses the parent price when no variant is chosen", () => {
    expect(resolveCartLine(product, null).unit_price_cop).toBe(90000);
  });
});

describe("rejectableStatuses", () => {
  it("lets only the Super Admin undo a confirmed payment", () => {
    expect(rejectableStatuses("empleado")).not.toContain("pagado");
    expect(rejectableStatuses("empleado")).toEqual(["esperando_pago", "comprobante_enviado"]);
    expect(rejectableStatuses("super_admin")).toContain("pagado");
  });
});
