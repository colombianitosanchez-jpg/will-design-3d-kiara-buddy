import { describe, expect, it } from "vitest";
import {
  clearUndoSnapshot,
  diagnoseStore,
  getDefaultSiteContentSection,
  isAllowedSiteContentKey,
  loadUndoSnapshot,
  parseAgentJsonPayload,
  parseStrictHomeOrder,
  sanitizeEditedProposalValue,
  saveUndoSnapshot,
  validateAndSanitizeProposals,
  type AgentBrandRef,
  type AgentCategoryRef,
  type AgentMenuItemRef,
  type AgentServiceRef,
  type AgentSiteContentRow,
} from "./store-agent";
import type { ExistingCatalogProduct } from "./catalog-importer";

const categories: AgentCategoryRef[] = [
  { id: "cat-full", slug: "resinas", name: "Resinas", parent_id: null, is_active: true, image_url: null },
  { id: "cat-empty", slug: "tricolor", name: "Tricolor", parent_id: null, is_active: true, image_url: null },
];

const brands: AgentBrandRef[] = [
  {
    id: "br-1",
    slug: "elegoo",
    name: "Elegoo",
    is_active: true,
    logo_url: "https://pizulwniobctfiedefiu.supabase.co/storage/v1/object/sign/site-media/elegoo.png",
  },
];

const services: AgentServiceRef[] = [
  { id: "svc-1", slug: "impresion-3d", title: "Impresión 3D", lead: "Servicio rápido", is_active: true },
];

const products: ExistingCatalogProduct[] = [
  {
    id: "prod-1",
    slug: "resina-elegoo-standard",
    name: "Resina Elegoo Standard 1kg",
    price_cop: 0,
    stock: 0,
    sku: "ELG-1",
    short: "",
    description: "<p>Corta</p>",
    kiara_tip: "",
    specs: [],
    image_url: "https://pizulwniobctfiedefiu.supabase.co/storage/v1/object/sign/product-images/a.jpg",
    images: [],
    category_id: "cat-full",
    brand_id: null,
    featured: false,
    active: true,
    quote_only: false,
    variant_label: "Color",
    variants: [],
    absorbed_by: null,
  },
];

const menuItems: AgentMenuItemRef[] = [
  {
    id: "m-1",
    parent_id: null,
    label: "Tricolor",
    slug: "tricolor",
    display_order: 1,
    target_kind: "category",
    category_id: "cat-empty",
    brand_id: null,
    attribute_value_id: null,
    service_anchor: null,
    custom_url: null,
    site_page: null,
    is_active: true,
  },
];

const siteContent: AgentSiteContentRow[] = [
  { key: "about_title", value: "Iniciamos en ", section: "about" },
  { key: "portfolio_live_title", value: "Siguenos.", section: "portfolio" },
  { key: "seo_servicios_title", value: "", section: "seo" },
  { key: "about_stats", value: "[]", section: "about" },
  { key: "home_sections_order", value: '["products","hero","portfolio","services","quoter","about"]', section: "home" },
];

describe("store-agent", () => {
  it("protege estrictamente claves sensibles y de colecciones explícitas en site_content", () => {
    expect(isAllowedSiteContentKey("about_title")).toBe(true);
    expect(isAllowedSiteContentKey("about_short")).toBe(true);
    expect(isAllowedSiteContentKey("about_long")).toBe(true);
    expect(isAllowedSiteContentKey("about_mission_text")).toBe(true);
    expect(isAllowedSiteContentKey("about_vision_text")).toBe(true);
    expect(isAllowedSiteContentKey("seo_servicios_title")).toBe(true);
    expect(isAllowedSiteContentKey("home_sections_order")).toBe(true);

    // Claves fantasma que no existen en el sitio deben estar bloqueadas.
    expect(isAllowedSiteContentKey("about_body")).toBe(false);
    expect(isAllowedSiteContentKey("about_mission")).toBe(false);
    expect(isAllowedSiteContentKey("about_vision")).toBe(false);

    expect(isAllowedSiteContentKey("about_stats")).toBe(false);
    expect(isAllowedSiteContentKey("hero_stats")).toBe(false);
    expect(isAllowedSiteContentKey("about_values_items")).toBe(false);
    expect(isAllowedSiteContentKey("site_canonical_domain")).toBe(false);
    expect(isAllowedSiteContentKey("contact_email")).toBe(false);
    expect(isAllowedSiteContentKey("hero_cta_url")).toBe(false);
    expect(isAllowedSiteContentKey("site_logo_url")).toBe(false);
    expect(isAllowedSiteContentKey("custom_themes")).toBe(false);

    expect(getDefaultSiteContentSection("seo_servicios_title")).toBe("Marca y SEO");
    expect(getDefaultSiteContentSection("services_section_title")).toBe("Servicios");
    expect(getDefaultSiteContentSection("store_chip")).toBe("Tienda");
    expect(getDefaultSiteContentSection("quoter_title")).toBe("Cotizadores");
    expect(getDefaultSiteContentSection("about_short")).toBe("Inicio");
  });

  it("diagnostica huecos reales separando alertas comerciales blindadas de mejoras editables", () => {
    const report = diagnoseStore({
      products,
      categories,
      brands,
      menuItems,
      services,
      siteContent,
    });

    expect(report.totals.missingShort).toBe(1);
    expect(report.totals.missingKiaraTip).toBe(1);
    expect(report.totals.missingSpecs).toBe(1);
    expect(report.totals.missingBrand).toBe(1);
    expect(report.totals.priceZeroNotQuoteOnly).toBe(1);
    expect(report.totals.menuItemsToEmptyCategory).toBe(1);
    expect(report.totals.emptyLeafCategories).toEqual(["Tricolor"]);
    expect(report.totals.suspiciousContentKeys).toContain("about_title");
    expect(report.totals.suspiciousContentKeys).toContain("portfolio_live_title");
    expect(report.totals.emptySafeContentKeys).toContain("seo_servicios_title");
    expect(report.totals.emptySafeContentKeys).not.toContain("about_stats");
    expect(report.readOnlyAlerts.some((a) => a.id === "alert-price-zero")).toBe(true);
    expect(report.editableIssues.some((i) => i.id === "site-copy-seo")).toBe(true);
  });

  it("rechaza campos blindados, enlaces a categorías vacías y limpia URLs/menciones de proveedores", () => {
    const res = validateAndSanitizeProposals(
      [
        { kind: "product_update", product_id: "prod-1", field: "price_cop", value: 99999, reason: "inventado" },
        { kind: "product_update", product_id: "prod-1", field: "custom_buttons", value: [], reason: "no" },
        { kind: "site_content_update", key: "about_stats", value: "[{}]", reason: "no tocar" },
        { kind: "site_content_update", key: "site_canonical_domain", value: "https://otro.test", reason: "no" },
        { kind: "menu_create", label: "Ver Tricolor", target_kind: "category", category_id: "cat-empty", reason: "vacia" },
        {
          kind: "product_update",
          product_id: "prod-1",
          field: "description",
          value: "<p>Alta precisión.</p><p>https://zuluprints.co/wp-content/uploads/v.mp4</p><script>x()</script>",
          reason: "Mejorar ficha",
          confidence: "alta",
        },
        {
          kind: "product_update",
          product_id: "prod-1",
          field: "brand_id",
          value: "br-1",
          reason: "Coincide con Elegoo",
          confidence: "alta",
        },
        {
          kind: "site_content_update",
          key: "portfolio_live_title",
          value: "Síguenos",
          reason: "Ortografía",
          confidence: "alta",
        },
        {
          kind: "site_content_update",
          key: "home_sections_order",
          value: ["hero", "products", "services"],
          reason: "Reordenar",
          confidence: "media",
        },
      ],
      { products, categories, brands, menuItems, services, siteContent },
    );

    expect(res.rejectedCount).toBe(5);
    expect(res.proposals).toHaveLength(4);

    const descProp = res.proposals.find((p) => p.kind === "product_update" && p.field === "description");
    expect(descProp && descProp.kind === "product_update" ? descProp.after : "").toBe("<p>Alta precisión.</p>");

    const orderProp = res.proposals.find((p) => p.kind === "site_content_update" && p.key === "home_sections_order");
    expect(orderProp && orderProp.kind === "site_content_update" ? JSON.parse(orderProp.after) : []).toEqual([
      "hero",
      "products",
      "services",
      "portfolio",
      "quoter",
      "about",
    ]);
  });

  it("parsea JSON envuelto en markdown y gestiona snapshot local de Deshacer", () => {
    const parsed = parseAgentJsonPayload(
      '```json\n{"proposals":[{"kind":"site_content_update","key":"about_title","value":"Sobre nosotros"}]}\n```',
    );
    expect(parsed.error).toBeNull();
    expect(parsed.items).toHaveLength(1);

    const mem = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mem.set(k, v);
        },
        removeItem: (k: string) => {
          mem.delete(k);
        },
      },
    };
    try {
      saveUndoSnapshot({
        createdAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            table: "site_content",
            action: "upsert",
            key: "portfolio_live_title",
            section: "portfolio",
            existed: true,
            beforeValue: "Siguenos.",
            label: "portfolio_live_title",
          },
        ],
      });
      expect(loadUndoSnapshot()?.entries).toHaveLength(1);
      clearUndoSnapshot();
      expect(loadUndoSnapshot()).toBeNull();

      // Si localStorage falla por cuota/modo privado, devuelve false.
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
          removeItem: () => undefined,
        },
      };
      expect(
        saveUndoSnapshot({
          createdAt: "2026-12-22T00:00:00.000Z",
          entries: [],
        }),
      ).toBe(false);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it("valida estrictamente home_sections_order y bloquea productos inactivos/absorbidos", () => {
    expect(parseStrictHomeOrder("{json roto").order).toBeNull();
    expect(parseStrictHomeOrder("").order).toBeNull();
    expect(parseStrictHomeOrder("[]").order).toBeNull();
    expect(parseStrictHomeOrder('["hero","invalida"]').order).toBeNull();
    expect(parseStrictHomeOrder('["products","hero"]').order).toEqual([
      "products",
      "hero",
      "services",
      "portfolio",
      "quoter",
      "about",
    ]);

    const inactiveProd: ExistingCatalogProduct = { ...products[0], id: "prod-inactive", slug: "inactivo", active: false };
    const absorbedProd: ExistingCatalogProduct = { ...products[0], id: "prod-abs", slug: "absorbido", absorbed_by: "prod-1" };
    const res = validateAndSanitizeProposals(
      [
        { kind: "product_update", product_id: "prod-inactive", field: "short", value: "Nuevo", reason: "no" },
        { kind: "product_update", product_id: "prod-abs", field: "short", value: "Nuevo", reason: "no" },
        { kind: "site_content_update", key: "home_sections_order", value: "{mal json", reason: "roto" },
      ],
      { products: [...products, inactiveProd, absorbedProd], categories, brands, menuItems, services, siteContent },
    );
    expect(res.proposals).toHaveLength(0);
    expect(res.rejectedCount).toBe(3);
  });

  it("deduplica menu_create, normaliza /contacto#cotizador y bloquea parent_id inactivo", () => {
    const inactiveParent: AgentMenuItemRef = { ...menuItems[0], id: "m-inactive", slug: "viejo", is_active: false };
    const res = validateAndSanitizeProposals(
      [
        { kind: "menu_create", label: "Cotizador", target_kind: "page", site_page: "/contacto#cotizador", reason: "legacy" },
        { kind: "menu_create", label: "Otro cotizador", target_kind: "page", site_page: "/cotizador", reason: "dup" },
        { kind: "menu_create", label: "Resinas", target_kind: "category", category_id: "cat-full", parent_id: "m-inactive", reason: "padre inactivo" },
        { kind: "menu_create", label: "Resinas", target_kind: "category", category_id: "cat-full", reason: "ok" },
        { kind: "menu_create", label: "Resinas 2", target_kind: "category", category_id: "cat-full", reason: "cat dup" },
      ],
      { products, categories, brands, menuItems: [...menuItems, inactiveParent], services, siteContent },
    );
    expect(res.proposals).toHaveLength(2);
    expect(res.rejectedCount).toBe(3);
    const cotizador = res.proposals.find((p) => p.kind === "menu_create" && p.label === "Cotizador");
    expect(cotizador && cotizador.kind === "menu_create" ? cotizador.site_page : null).toBe("/cotizador");
  });

  it("propaga blockedTerms, avisa por variantes y contabiliza el excedente sobre 40 propuestas", () => {
    const prodWithVar: ExistingCatalogProduct = {
      ...products[0],
      id: "prod-var",
      slug: "resina-con-variantes",
      variants: [
        {
          id: "v-1",
          name: "Gris",
          is_active: true,
          inheritance_frozen: false,
        } as unknown as ExistingCatalogProduct["variants"][number],
      ],
    };

    const many = Array.from({ length: 42 }, (_, idx) => ({
      kind: "product_update",
      product_id: "prod-var",
      field: "short",
      value: `Resumen ${idx} de proveedorcustom.co`,
      reason: "test",
      confidence: "alta",
    }));

    const res = validateAndSanitizeProposals(many, {
      products: [prodWithVar],
      categories,
      brands,
      menuItems,
      services,
      siteContent,
      blockedTerms: ["proveedorcustom.co"],
    });
    expect(res.rejectedCount).toBe(2);
    expect(res.proposals[0].confidence).toBe("revisar");
    expect(res.proposals[0].needsReview).toBe(true);
    expect(res.proposals[0].warning).toContain("variante");
  });

  it("re-valida y sanea ediciones manuales en sanitizeEditedProposalValue", () => {
    const ctx = {
      activeCategoryIds: new Set(["cat-full"]),
      activeBrandIds: new Set(["br-1"]),
      blockedTerms: ["otroproveedor.com"],
    };

    const descRes = sanitizeEditedProposalValue(
      {
        id: "p1",
        kind: "product_update",
        productId: "prod-1",
        slug: "resina",
        name: "Resina",
        field: "description",
        before: "",
        after: "",
        reason: "",
        confidence: "alta",
        needsReview: false,
      },
      "<p>Texto seguro</p><script>alert(1)</script><p>https://otroproveedor.com/v.mp4</p>",
      ctx,
    );
    expect(descRes.ok).toBe(true);
    expect(descRes.ok ? descRes.value : "").toBe("<p>Texto seguro</p>");

    const badCat = sanitizeEditedProposalValue(
      {
        id: "p2",
        kind: "product_update",
        productId: "prod-1",
        slug: "resina",
        name: "Resina",
        field: "category_id",
        before: "",
        after: "cat-full",
        reason: "",
        confidence: "alta",
        needsReview: false,
      },
      "cat-inexistente",
      ctx,
    );
    expect(badCat.ok).toBe(false);

    const badOrder = sanitizeEditedProposalValue(
      {
        id: "s1",
        kind: "site_content_update",
        key: "home_sections_order",
        section: "Inicio",
        before: "",
        after: "",
        reason: "",
        confidence: "alta",
        needsReview: true,
      },
      "{mal",
      ctx,
    );
    expect(badOrder.ok).toBe(false);

    const badMenuOrder = sanitizeEditedProposalValue(
      {
        id: "m1",
        kind: "menu_update",
        menuItemId: "m-1",
        label: "Tricolor",
        field: "display_order",
        before: "1",
        after: "2",
        reason: "",
        confidence: "alta",
        needsReview: false,
      },
      "1500",
      ctx,
    );
    expect(badMenuOrder.ok).toBe(false);
  });
});
