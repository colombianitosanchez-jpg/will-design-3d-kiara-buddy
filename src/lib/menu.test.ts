import { describe, expect, it } from "vitest";
import {
  SITE_PAGES,
  buildTree,
  menuHref,
  mergeServiceAnchors,
  selectFooterMenuLinks,
  type MenuItemRow,
} from "./menu";

function makeMenuRow(overrides: Partial<MenuItemRow> = {}): MenuItemRow {
  return {
    id: overrides.id ?? "item-1",
    parent_id: overrides.parent_id ?? null,
    label: overrides.label ?? "Enlace",
    slug: overrides.slug ?? "enlace",
    display_order: overrides.display_order ?? 1,
    target_kind: overrides.target_kind ?? "page",
    category_id: overrides.category_id ?? null,
    brand_id: overrides.brand_id ?? null,
    attribute_value_id: overrides.attribute_value_id ?? null,
    service_anchor: overrides.service_anchor ?? null,
    custom_url: overrides.custom_url ?? null,
    site_page: overrides.site_page ?? null,
    ...overrides,
  };
}

describe("menu helpers", () => {
  it("apunta Cotizador de proyectos a /cotizador y corrige filas heredadas con /contacto#cotizador", () => {
    const cotizadorPage = SITE_PAGES.find((p) => p.label.toLowerCase().includes("cotizador"));
    expect(cotizadorPage?.value).toBe("/cotizador");
    expect(SITE_PAGES.some((p) => p.value === "/contacto#cotizador")).toBe(false);

    expect(
      menuHref(makeMenuRow({ target_kind: "page", site_page: "/contacto#cotizador" })),
    ).toBe("/cotizador");
    expect(
      menuHref(makeMenuRow({ target_kind: "url", custom_url: "/contacto#cotizador" })),
    ).toBe("/cotizador");
    expect(
      menuHref(makeMenuRow({ target_kind: null, link_type: "personalizado", link_value: "/contacto#cotizador" })),
    ).toBe("/cotizador");
  });

  it("fusiona servicios activos de DB con anclajes base sin duplicar slugs", () => {
    const merged = mergeServiceAnchors([
      { slug: "impresion-3d", title: "Impresión 3D Industrial", is_active: true },
      { slug: "corte-laser", title: "Corte Láser", is_active: true },
      { slug: "oculto", title: "Servicio Oculto", is_active: false },
    ]);

    expect(merged.find((s) => s.value === "impresion-3d")?.label).toBe("Impresión 3D Industrial");
    expect(merged.filter((s) => s.value === "impresion-3d")).toHaveLength(1);
    expect(merged.some((s) => s.value === "corte-laser" && s.label === "Corte Láser")).toBe(true);
    expect(merged.some((s) => s.value === "oculto")).toBe(false);
    expect(merged.some((s) => s.value === "modelado-3d")).toBe(true);
  });

  it("sincroniza ítems de /panel/menu para el footer sin duplicar rutas de Servicios o Tienda", () => {
    const tree = buildTree([
      makeMenuRow({
        id: "cat-1",
        label: "Filamentos",
        slug: "filamentos",
        display_order: 1,
        target_kind: "category",
        category: { slug: "filamentos", name: "Filamentos" },
      }),
      makeMenuRow({
        id: "page-1",
        label: "Cotizador 3D",
        slug: "cotizador",
        display_order: 2,
        target_kind: "page",
        site_page: "/cotizador",
      }),
      makeMenuRow({
        id: "ext-1",
        label: "Portafolio",
        slug: "portafolio",
        display_order: 3,
        target_kind: "url",
        custom_url: "https://ejemplo.com/portafolio",
      }),
    ]);

    const footerLinks = selectFooterMenuLinks(tree, ["/tienda?categoria=filamentos"]);
    expect(footerLinks).toEqual([
      { id: "page-1", label: "Cotizador 3D", href: "/cotizador", external: false },
      {
        id: "ext-1",
        label: "Portafolio",
        href: "https://ejemplo.com/portafolio",
        external: true,
      },
    ]);
  });
});
