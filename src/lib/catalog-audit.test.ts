import { describe, expect, it } from "vitest";
import {
  applySupplierHygieneToDraft,
  auditCatalogProducts,
  buildCatalogAuditSqlQuery,
  cleanSupplierSpecs,
  cleanSupplierTextAndUrls,
  DEFAULT_LEGACY_STORAGE_HOST,
  extractSourceBrandTokens,
  parseSupplierTermsInput,
} from "./catalog-audit";
import type { ExistingCatalogProduct } from "./catalog-importer";

const baseProduct: ExistingCatalogProduct = {
  id: "p-1",
  slug: "escaner-3d-creality-otter-lite",
  name: "Escaner 3D Creality Otter Lite",
  price_cop: 2900000,
  stock: 2,
  sku: "CR-OTTER",
  short: "Precisión 0.05 mm",
  description: [
    "<p>Escaner 3D Creality Otter Lite</p>",
    "<p>              </p>",
    "https://zuluprints.co/wp-content/uploads/2025/10/Otter_video.mp4",
    "https://zuluprints.co/wp-content/uploads/2025/10/Otter_video2.mp4",
    "<p>&nbsp;</p>",
    "<h3>Parámetros</h3>",
  ].join("\n"),
  kiara_tip: "",
  specs: [],
  image_url: `https://${DEFAULT_LEGACY_STORAGE_HOST}/storage/v1/object/sign/product-images/otter.jpg`,
  images: [`https://${DEFAULT_LEGACY_STORAGE_HOST}/storage/v1/object/sign/product-images/otter-2.jpg`],
  category_id: null,
  brand_id: null,
  featured: false,
  active: true,
  quote_only: false,
  variant_label: "Color",
  variants: [],
  absorbed_by: null,
};

describe("catalog-audit", () => {
  it("extrae dominio y marca raíz desde sourceUrl sin falsos positivos genéricos", () => {
    expect(extractSourceBrandTokens("https://www.zuluprints.co/producto/bambu-h2s")).toEqual([
      "zuluprints.co",
      "zuluprints",
    ]);
    expect(extractSourceBrandTokens("https://srjaskuupcgqmgouvzms.supabase.co/storage/v1/a.jpg")).toEqual([]);
    expect(parseSupplierTermsInput("ZuluPrints, suluprints;\n https://www.ejemplo.co/ruta ")).toEqual([
      "zuluprints",
      "suluprints",
      "ejemplo.co",
    ]);
  });

  it("elimina URLs .mp4 de zuluprints y bblcdn dejando intacto el contenido técnico", () => {
    const res = cleanSupplierTextAndUrls(baseProduct.description);
    expect(res.changed).toBe(true);
    expect(res.cleaned).not.toContain("zuluprints.co");
    expect(res.cleaned).not.toContain(".mp4");
    expect(res.cleaned).toContain("Escaner 3D Creality Otter Lite");
    expect(res.cleaned).toContain("<h3>Parámetros</h3>");
    expect(res.removedUrls).toHaveLength(2);
    expect(res.remainingBrandMentions).toEqual([]);

    const shortRes = cleanSupplierTextAndUrls(
      "https://store.bblcdn.eu/s8/default/unboxing.mp4 FICHA TECNICA Cambio del Hotend",
    );
    expect(shortRes.cleaned).toBe("FICHA TECNICA Cambio del Hotend");
    expect(shortRes.removedUrls).toEqual(["https://store.bblcdn.eu/s8/default/unboxing.mp4"]);
  });

  it("conserva líneas con menciones de marca por defecto pero permite proponer borrarlas con removeBlockedLines", () => {
    const html =
      "<ul><li>Impresión ultra rápida.</li><li>El soporte post-venta de Zuluprints Colombia es el más completo del mercado.</li></ul>";

    const safe = cleanSupplierTextAndUrls(html);
    expect(safe.cleaned).toContain("Zuluprints Colombia");
    expect(safe.remainingBrandMentions).toContain("zuluprints");
    expect(safe.removedLines).toEqual([]);

    const strict = cleanSupplierTextAndUrls(html, { removeBlockedLines: true });
    expect(strict.cleaned).toBe("<ul><li>Impresión ultra rápida.</li></ul>");
    expect(strict.remainingBrandMentions).toEqual([]);
    expect(strict.removedLines).toHaveLength(1);
  });

  it("audita productos, marcas y site_content sin tocar URLs de imagen", () => {
    const second: ExistingCatalogProduct = {
      ...baseProduct,
      id: "p-2",
      slug: "impresora-3d-snapmaker-u1",
      name: "Impresora 3D Snapmaker U1",
      description:
        "<ul><li>Velocidad 500 mm/s.</li><li>El soporte post-venta de Zuluprints Colombia es el más completo del mercado.</li></ul>",
      image_url: "https://srjaskuupcgqmgouvzms.supabase.co/storage/v1/object/public/product-images/u1.jpg",
      images: [],
    };

    const report = auditCatalogProducts([baseProduct, second], {
      removeBlockedLines: true,
      brands: [
        {
          id: "b-1",
          name: "Bambu Lab",
          logo_url: `https://${DEFAULT_LEGACY_STORAGE_HOST}/storage/v1/object/sign/site-media/bambu.png`,
        },
      ],
      siteContent: [
        {
          key: "site_logo_url",
          value: `https://${DEFAULT_LEGACY_STORAGE_HOST}/storage/v1/object/sign/site-media/logo.png`,
        },
      ],
    });

    expect(report.totalProductsScanned).toBe(2);
    expect(report.textAffectedProducts).toHaveLength(2);
    expect(report.textAffectedProducts[0].proposedPatch.description).not.toContain("Otter_video.mp4");
    expect(report.textAffectedProducts[1].proposedPatch.description).toBe(
      "<ul><li>Velocidad 500 mm/s.</li></ul>",
    );
    expect("image_url" in report.textAffectedProducts[0].proposedPatch).toBe(false);
    expect(report.legacyImageProductCount).toBe(1);
    expect(report.legacyCoverCount).toBe(1);
    expect(report.legacyGalleryCount).toBe(1);
    expect(report.legacyBrands).toHaveLength(1);
    expect(report.legacySiteContent).toEqual([{ key: "site_logo_url", occurrences: 1 }]);
  });

  it("genera consulta SQL SELECT segura y de solo lectura", () => {
    const sql = buildCatalogAuditSqlQuery(["zuluprints", "suluprints; DROP TABLE products;--"]);
    expect(sql.startsWith("SELECT")).toBe(true);
    expect(sql).toContain("zuluprints");
    expect(sql).not.toContain("DROP TABLE");
  });

  it("limpia URLs en specs y marca needs_review en borradores con menciones a proveedor", () => {
    const specsRes = cleanSupplierSpecs(
      [
        { label: "Manual", value: "https://zuluprints.co/wp-content/uploads/guia.mp4 120 mm" },
        { label: "Soporte", value: "Atención en ZuluPrints Colombia" },
      ],
      { blockedTerms: ["zuluprints"] },
    );
    expect(specsRes.changed).toBe(true);
    expect(specsRes.specs[0].value).toBe("120 mm");
    expect(specsRes.removedUrls).toHaveLength(1);
    expect(specsRes.remainingBrandMentions).toEqual(["zuluprints"]);

    const hygiene = applySupplierHygieneToDraft({
      tempId: "t-1",
      name: "Filamento PLA",
      slug: "filamento-pla",
      brand_name: "Bambu Lab",
      category_path: "Filamentos",
      price_cop: 95000,
      stock: 5,
      sku: null,
      short: "Disponible en TiendaProveedor.co",
      description: "<p>Alta precisión.</p><p>https://tiendaproveedor.co/video.mp4</p>",
      kiara_tip: "Imprime a 210 °C",
      specs: [],
      variant_label: "Color",
      variants: [],
      image_candidates: [],
      quote_only: false,
      featured: false,
      featured_reason: "",
      needs_review: false,
      notes_for_review: "",
      source_url: "https://tiendaproveedor.co/producto/pla",
    });
    expect(hygiene.draft.needs_review).toBe(true);
    expect(hygiene.removedUrls).toEqual(["https://tiendaproveedor.co/video.mp4"]);
    expect(hygiene.remainingBrandMentions).toContain("tiendaproveedor.co");
  });
});
