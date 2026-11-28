import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_URL, normalizeSiteUrl } from "./site-url";

describe("site-url", () => {
  it("usa el dominio propio configurado, sin barra final y con https", () => {
    expect(normalizeSiteUrl("willdesign3d.com/")).toBe("https://willdesign3d.com");
    expect(normalizeSiteUrl(" https://tienda.willdesign3d.com// ")).toBe("https://tienda.willdesign3d.com");
  });
  it("sin dominio configurado cae al dominio de Lovable", () => {
    expect(normalizeSiteUrl(undefined)).toBe("");
    expect(DEFAULT_SITE_URL).toBe("https://will-design-3d.lovable.app");
  });
});
