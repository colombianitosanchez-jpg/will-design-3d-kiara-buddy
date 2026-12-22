import { describe, expect, it } from "vitest";
import {
  buildFolderAiBatches,
  extractTextSnippetsFromContent,
  indexAndMatchLocalFolder,
  matchTextToProducts,
  parseDelimitedText,
} from "./messy-folder";
import type { ExistingCatalogProduct } from "./catalog-importer";

const catalog: ExistingCatalogProduct[] = [
  {
    id: "p-1",
    slug: "resina-elegoo-standard-gris",
    name: "Resina Elegoo Standard Gris 1kg",
    price_cop: 95000,
    stock: 3,
    sku: "ELG-STD-GRIS",
    short: "",
    description: "",
    kiara_tip: "",
    specs: [],
    image_url: null,
    images: [],
    category_id: null,
    brand_id: null,
    featured: false,
    active: true,
    quote_only: false,
    variant_label: "Color",
    variants: [
      {
        id: "v-black",
        name: "Negro",
        sku: "ELG-STD-NEG",
        image_url: null,
        images: [],
        price_cop: 99000,
        stock: 1,
        is_active: true,
        custom_buttons: null,
        allowed_payment_method_ids: null,
      },
    ],
    absorbed_by: null,
  },
  {
    id: "p-2",
    slug: "bambu-lab-a1-mini",
    name: "Impresora 3D Bambu Lab A1 Mini",
    price_cop: 1450000,
    stock: 2,
    sku: "BL-A1M",
    short: "",
    description: "",
    kiara_tip: "",
    specs: [],
    image_url: null,
    images: [],
    category_id: null,
    brand_id: null,
    featured: false,
    active: true,
    quote_only: false,
    variant_label: "Versión",
    variants: [],
    absorbed_by: null,
  },
];

describe("messy-folder", () => {
  it("parsea CSV/TSV respetando punto y coma y comillas", () => {
    const csv = 'sku;precio;stock;nota\nELG-STD-GRIS;105000;8;"Lote nuevo; diciembre"\n';
    const rows = parseDelimitedText(csv);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(["ELG-STD-GRIS", "105000", "8", "Lote nuevo; diciembre"]);

    const snippets = extractTextSnippetsFromContent("desorden/lista.csv", csv);
    expect(snippets).toHaveLength(1);
    expect(snippets[0].sourceFile).toBe("lista.csv (fila 2)");
    expect(snippets[0].text).toContain("ELG-STD-GRIS");
  });

  it("empareja exactamente por SKU de producto o de variante y separa sin coincidencia", () => {
    const mVar = matchTextToProducts("random/nota.txt", "Stock actualizado para ELG-STD-NEG: 15", catalog);
    expect(mVar.status).toBe("matched");
    expect(mVar.assignedProductId).toBe("p-1");
    expect(mVar.assignedVariantId).toBe("v-black");

    const mNone = matchTextToProducts("cosas/receta.txt", "Lista del mercado tomate y cebolla", catalog);
    expect(mNone.status).toBe("unmatched");
    expect(mNone.assignedProductId).toBeNull();
  });

  it("indexa una carpeta desordenada con archivos no compatibles y agrupa lotes acotados", async () => {
    const csvFile = new File(
      ["sku,precio,stock\nBL-A1M,1390000,5\nDESCONOCIDO,1000,1\n"],
      "inventario.csv",
      { type: "text/csv" },
    );
    const xlsxFile = new File(["binary"], "precios_viejo.xlsx", { type: "application/octet-stream" });
    const imgFile = new File(["img"], "bambu-lab-a1-mini-frente.jpg", { type: "image/jpeg" });

    const index = await indexAndMatchLocalFolder([csvFile, xlsxFile, imgFile], catalog);
    expect(index.unsupportedFiles).toEqual(["precios_viejo.xlsx"]);
    expect(index.warnings.length).toBeGreaterThan(0);
    expect(index.snippets.filter((s) => s.assignedProductId === "p-2")).toHaveLength(1);
    expect(index.snippets.filter((s) => s.status === "unmatched")).toHaveLength(1);
    expect(index.images.filter((i) => i.assignedProductId === "p-2")).toHaveLength(1);

    const batches = buildFolderAiBatches(index.snippets, 4);
    expect(batches).toHaveLength(1);
    expect(batches[0][0].productId).toBe("p-2");
  });
});
