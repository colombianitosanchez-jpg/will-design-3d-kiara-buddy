import { describe, expect, it } from "vitest";
import {
  buildImportPreview,
  buildSafeProductPayload,
  extractStructuredCatalogFromHtml,
  groupLocalFolderFiles,
  mergeVariantsSafely,
  normalizeShopifyProductsJson,
  normalizeWooStoreProductsJson,
  parseAiCatalogJson,
  reattachLocalFolderMedia,
  sanitizeProductHtml,
  type ExistingCatalogProduct,
  type TaxonomyBrandRef,
  type TaxonomyCategoryRef,
} from "./catalog-importer";

const categories: TaxonomyCategoryRef[] = [
  { id: "cat-1", slug: "materiales", name: "Materiales", parent_id: null, is_active: true },
  { id: "cat-2", slug: "resinas", name: "Resinas", parent_id: "cat-1", is_active: true },
];

const brands: TaxonomyBrandRef[] = [
  { id: "br-1", name: "Elegoo", slug: "elegoo", is_active: true },
];

const existingProducts: ExistingCatalogProduct[] = [
  {
    id: "prod-1",
    slug: "resina-elegoo-lavable-en-agua",
    name: "Resina Elegoo Lavable en Agua 1000g",
    price_cop: 95000,
    stock: 4,
    sku: "ELG-WASH",
    short: "Resina lavable actual",
    description: "<p>Desc actual</p>",
    kiara_tip: "",
    specs: [{ label: "Peso", value: "1000 g" }],
    image_url: "https://example.com/old.jpg",
    images: ["https://example.com/old.jpg"],
    category_id: "cat-2",
    brand_id: "br-1",
    featured: true,
    active: true,
    quote_only: false,
    variant_label: "Color",
    absorbed_by: null,
    custom_buttons: [{ id: "btn-1", text: "Ver video" }],
    allowed_payment_method_ids: ["pm-1"],
    variants: [
      {
        id: "var-keep-1",
        name: "Space Gray",
        sku: "ELG-SG",
        image_url: "https://example.com/sg.jpg",
        images: ["https://example.com/sg.jpg"],
        price_cop: 95000,
        stock: 2,
        is_active: true,
        custom_buttons: [{ id: "vbtn-1", text: "Botón propio", variant: "default", width: "auto", position: "left", action_type: "link", action_value: "https://example.com", whatsapp_message: "" }],
        allowed_payment_method_ids: ["pm-2"],
        inheritance_frozen: true,
      },
    ],
  },
  {
    id: "prod-absorbed",
    slug: "resina-elegoo-ceramic-grey",
    name: "Resina Elegoo Ceramic Grey",
    price_cop: 90000,
    stock: 0,
    sku: null,
    short: "",
    description: "",
    kiara_tip: "",
    specs: [],
    image_url: null,
    images: [],
    category_id: "cat-2",
    brand_id: "br-1",
    featured: false,
    active: false,
    quote_only: false,
    variant_label: "Color",
    absorbed_by: "prod-1",
    variants: [],
  },
];

describe("catalog-importer", () => {
  it("limpia HTML inseguro conservando formato comercial básico", () => {
    const clean = sanitizeProductHtml(
      '<p>Hola</p><script>alert(1)</script><iframe src="https://evil.test"></iframe><ul><li onclick="x()">Item</li></ul>',
    );
    expect(clean).toBe("<p>Hola</p><ul><li>Item</li></ul>");

    const unclosed = sanitizeProductHtml("<p>Seguro</p><script>alert('sin cierre')");
    expect(unclosed).toBe("<p>Seguro</p>");
  });

  it("parsea JSON de AI Studio aunque venga envuelto en bloque markdown", () => {
    const res = parseAiCatalogJson(`
Aquí tienes el resultado:
\`\`\`json
{
  "products": [
    {
      "name": "Resina Elegoo Lavable en Agua 1000g",
      "slug": "resina-elegoo-lavable-en-agua",
      "brand_name": "Elegoo",
      "category_path": "Materiales › Resinas",
      "price_cop": "$99.000",
      "stock": 8,
      "short": "Alta precisión",
      "description": "<p>Lavable con agua</p><script>bad()</script>",
      "specs": [{ "label": "Peso", "value": "1000 g" }],
      "variant_label": "Color",
      "variants": [
        { "name": "Space Gray", "price_cop": 99000, "stock": 5, "is_active": true },
        { "name": "Vanila", "price_cop": 99000, "stock": 3, "is_active": true }
      ],
      "image_candidates": ["https://cdn.example.com/foto.jpg", "http://insecure.local/no.jpg"],
      "featured": false,
      "needs_review": false
    }
  ]
}
\`\`\`
`);
    expect(res.error).toBeNull();
    expect(res.products).toHaveLength(1);
    expect(res.products[0].price_cop).toBe(99000);
    expect(res.products[0].description).toBe("<p>Lavable con agua</p>");
    expect(res.products[0].image_candidates).toEqual(["https://cdn.example.com/foto.jpg"]);
    expect(res.products[0].variants).toHaveLength(2);
  });

  it("detecta colisión de slug contra productos absorbidos y preserva IDs/botones al actualizar", () => {
    const parsed = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Resina Elegoo Ceramic Grey",
            slug: "resina-elegoo-ceramic-grey",
            price_cop: 0,
            stock: 0,
            short: "",
            description: "",
            specs: [],
            variant_label: "Color",
            variants: [],
            featured: false,
            needs_review: true,
          },
          {
            name: "Resina Elegoo Lavable en Agua 1000g",
            slug: "resina-elegoo-lavable-en-agua",
            brand_name: "Elegoo",
            category_path: "Resinas",
            price_cop: 102000,
            stock: 10,
            short: "Nueva descripción",
            description: "<p>Actualizada</p>",
            specs: [],
            variant_label: "Color",
            variants: [
              { name: "Space Gray", price_cop: 102000, stock: 6, is_active: true },
              { name: "Red Clay", price_cop: 102000, stock: 4, is_active: true },
            ],
            featured: false,
            needs_review: false,
          },
        ],
      }),
    );

    const preview = buildImportPreview(parsed.products, existingProducts, categories, brands);
    expect(preview[0].action).toBe("create");
    expect(preview[0].uniqueSlug).not.toBe("resina-elegoo-ceramic-grey");
    expect(preview[0].warnings.some((w) => w.code === "absorbed_slug_collision")).toBe(true);
    expect(preview[0].warnings.some((w) => w.code === "price_zero")).toBe(true);

    expect(preview[1].action).toBe("update");
    expect(preview[1].variantMatches[0].matchedExistingId).toBe("var-keep-1");
    expect(preview[1].variantMatches[0].preservesCommercialConfig).toBe(true);

    const payload = buildSafeProductPayload(preview[1], ["https://storage.example.com/new.jpg"]);
    expect("custom_buttons" in payload).toBe(false);
    expect("allowed_payment_method_ids" in payload).toBe(false);
    const mergedVars = payload.variants as { id: string; name: string; custom_buttons: unknown }[];
    expect(mergedVars[0].id).toBe("var-keep-1");
    expect(mergedVars[0].custom_buttons).toHaveLength(1);
    expect(mergedVars[1].name).toBe("Red Clay");
  });

  it("mergeVariantsSafely conserva variantes existentes no listadas en el lote", () => {
    const merged = mergeVariantsSafely(existingProducts[0].variants, [
      { name: "Vanila", is_active: true, image_candidates: [] },
    ]);
    expect(merged.map((v) => v.name)).toEqual(["Vanila", "Space Gray"]);
    expect(merged.find((v) => v.name === "Space Gray")?.id).toBe("var-keep-1");
  });

  it("extrae JSON-LD Product y Shopify / WooCommerce JSON", () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
            {"@context":"https://schema.org","@type":"Product","name":"Bambu Lab A1 Mini","sku":"BL-A1M","image":["https://shop.example.com/a1.jpg"],"brand":{"name":"Bambu Lab"},"offers":{"price":"1450000","availability":"https://schema.org/InStock"}}
          </script>
        </head>
        <body><h1>Bambu Lab A1 Mini</h1></body>
      </html>
    `;
    const fromHtml = extractStructuredCatalogFromHtml(html, "https://shop.example.com/a1");
    expect(fromHtml.products).toHaveLength(1);
    expect(fromHtml.products[0].price_cop).toBe(1450000);
    expect(fromHtml.products[0].image_candidates).toEqual(["https://shop.example.com/a1.jpg"]);

    const fromShopify = normalizeShopifyProductsJson(
      {
        products: [
          {
            title: "Filamento PLA+",
            handle: "filamento-pla-plus",
            vendor: "eSUN",
            product_type: "Filamentos",
            body_html: "<p>Alta resistencia</p>",
            options: [{ name: "Color" }],
            images: [{ id: 10, src: "https://shop.example.com/pla.jpg" }],
            variants: [
              { title: "Negro", price: "75000", sku: "ESUN-BK", available: true, image_id: 10 },
              { title: "Blanco", price: "75000", sku: "ESUN-WH", available: false },
            ],
          },
        ],
      },
      "https://shop.example.com",
    );
    expect(fromShopify).toHaveLength(1);
    expect(fromShopify[0].variants).toHaveLength(2);
    expect(fromShopify[0].variants[0].image_candidates).toEqual(["https://shop.example.com/pla.jpg"]);

    const fromWoo = normalizeWooStoreProductsJson(
      [
        {
          name: "Resina Abs-Like",
          slug: "resina-abs-like",
          sku: "ABS-1",
          is_in_stock: true,
          prices: { price: "11500000", currency_minor_unit: 2 },
          images: [{ src: "https://woo.example.com/abs.jpg" }],
          categories: [{ name: "Resinas" }],
          short_description: "<p>Muy resistente</p>",
        },
      ],
      "https://woo.example.com",
    );
    expect(fromWoo).toHaveLength(1);
    expect(fromWoo[0].price_cop).toBe(115000);
  });

  it("agrupa archivos de una carpeta local en padre + variantes", () => {
    const fileA = new File(["a"], "Space Gray.jpg", { type: "image/jpeg" });
    const fileB = new File(["b"], "Vanila.jpg", { type: "image/jpeg" });
    const summary = groupLocalFolderFiles([
      { file: fileA, relativePath: "Catalogo/Resina Elegoo Standard/Space Gray.jpg" },
      { file: fileB, relativePath: "Catalogo/Resina Elegoo Standard/Vanila.jpg" },
    ]);
    expect(summary.drafts).toHaveLength(1);
    expect(summary.drafts[0].name).toBe("Resina Elegoo Standard");
    expect(summary.drafts[0].variants.map((v) => v.name)).toEqual(["Space Gray", "Vanila"]);
    expect(summary.imageCount).toBe(2);
  });

  it("crea botones rápidos en productos nuevos y los fusiona sin borrar otros al actualizar", () => {
    const parsed = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Producto Nuevo PLA",
            slug: "producto-nuevo-pla",
            price_cop: 85000,
            stock: 5,
            short: "Nuevo",
            description: "<p>Desc</p>",
            specs: [],
            variant_label: "Color",
            variants: [],
            featured: false,
            needs_review: false,
          },
          {
            name: "Resina Elegoo Lavable en Agua 1000g",
            slug: "resina-elegoo-lavable-en-agua",
            price_cop: 95000,
            stock: 5,
            short: "Actualizado",
            description: "<p>Desc</p>",
            specs: [],
            variant_label: "Color",
            variants: [],
            featured: false,
            needs_review: false,
          },
        ],
      }),
    );

    const preview = buildImportPreview(parsed.products, existingProducts, categories, brands);
    const createPayload = buildSafeProductPayload(preview[0], []);
    const createdButtons = createPayload.custom_buttons as { text: string; action_type: string; capture_order?: boolean }[];
    expect(createdButtons.map((b) => b.action_type)).toEqual(["whatsapp", "add_to_cart"]);
    expect(createdButtons[0].text).toBe("Comprar");
    expect(createdButtons[0].capture_order).toBe(true);
    expect(createdButtons[1].text).toBe("🛒");

    // Al activar quickBuy manualmente en un update, conserva "Ver video" y agrega solo lo que falta.
    const updatePayload = buildSafeProductPayload(
      { ...preview[1], quickBuy: { whatsapp: true, cart: true } },
      [],
    );
    const mergedButtons = updatePayload.custom_buttons as { id: string; text: string; action_type: string }[];
    expect(mergedButtons.map((b) => b.id)).toContain("btn-1");
    expect(mergedButtons.map((b) => b.action_type)).toEqual(["link", "whatsapp", "add_to_cart"]);
  });

  it("no desactiva quote_only ni agrega carrito al actualizar un producto solo cotización salvo que se marque", () => {
    const quoteOnlyExisting: ExistingCatalogProduct[] = [
      {
        ...existingProducts[0],
        quote_only: true,
        custom_buttons: [],
      },
    ];
    const parsed = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Resina Elegoo Lavable en Agua 1000g",
            slug: "resina-elegoo-lavable-en-agua",
            price_cop: 95000,
            stock: 4,
            sku: "",
            short: "",
            description: "",
            specs: [],
            variant_label: "Color",
            variants: [],
            quote_only: false,
            featured: false,
            needs_review: false,
          },
        ],
      }),
    );

    const preview = buildImportPreview(parsed.products, quoteOnlyExisting, categories, brands);
    expect(preview[0].action).toBe("update");
    expect(preview[0].updateFields.quoteOnly).toBe(false);

    const safePatch = buildSafeProductPayload(
      { ...preview[0], quickBuy: { whatsapp: true, cart: true } },
      [],
    );
    expect("quote_only" in safePatch).toBe(false);
    expect(safePatch.sku).toBe("ELG-WASH");
    const safeButtons = safePatch.custom_buttons as { action_type: string }[];
    expect(safeButtons.map((b) => b.action_type)).toEqual(["whatsapp"]);

    const explicitPatch = buildSafeProductPayload(
      {
        ...preview[0],
        updateFields: { ...preview[0].updateFields, quoteOnly: true },
        quickBuy: { whatsapp: true, cart: true },
      },
      [],
    );
    expect(explicitPatch.quote_only).toBe(false);
    const explicitButtons = explicitPatch.custom_buttons as { action_type: string }[];
    expect(explicitButtons.map((b) => b.action_type)).toEqual(["whatsapp", "add_to_cart"]);
  });

  it("limpia URLs de video sueltas del proveedor y avisa menciones residuales en IA y WooCommerce", () => {
    const fromWoo = normalizeWooStoreProductsJson(
      [
        {
          name: "Escaner 3D Demo",
          slug: "escaner-3d-demo",
          is_in_stock: true,
          prices: { price: "1200000", currency_minor_unit: 0 },
          description:
            "<p>Alta precisión.</p><p>https://zuluprints.co/wp-content/uploads/2025/10/video.mp4</p><p>Soporte con ZuluPrints Colombia.</p>",
          short_description: "https://store.bblcdn.com/s7/demo.mp4 Escáner portátil",
          permalink: "https://zuluprints.co/producto/escaner-3d-demo",
        },
      ],
      "https://zuluprints.co",
    );
    expect(fromWoo[0].description).not.toContain("video.mp4");
    expect(fromWoo[0].short).toBe("Escáner portátil");
    expect(fromWoo[0].needs_review).toBe(true);

    const preview = buildImportPreview(fromWoo, existingProducts, categories, brands);
    expect(preview[0].warnings.some((w) => w.code === "supplier_reference")).toBe(true);

    const payload = buildSafeProductPayload(preview[0], []);
    expect(String(payload.description)).not.toContain("zuluprints.co");
    expect(String(payload.short)).toBe("Escáner portátil");

    const aiParsed = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Impresora Test",
            slug: "impresora-test",
            price_cop: 1500000,
            stock: 1,
            short: "https://store.bblcdn.eu/s8/unboxing.mp4 Rápida",
            description: "<p>Compra en ZuluPrints.</p>",
            specs: [],
            variant_label: "Color",
            variants: [],
            featured: false,
            needs_review: false,
            source_url: "https://zuluprints.co/producto/impresora-test",
          },
        ],
      }),
    );
    expect(aiParsed.products[0].short).toBe("Rápida");
    expect(aiParsed.products[0].needs_review).toBe(true);
    expect(aiParsed.products[0].notes_for_review).toContain("zuluprints");
  });

  it("reattachLocalFolderMedia conserva fotos y variantes aunque la IA renombre el producto si mantiene local_group_key", () => {
    const localSummary = groupLocalFolderFiles([
      {
        file: new File(["1"], "Space Gray.jpg", { type: "image/jpeg" }),
        relativePath: "Catalogo/pla-negro/Space Gray.jpg",
      },
      {
        file: new File(["2"], "Vanila.jpg", { type: "image/jpeg" }),
        relativePath: "Catalogo/pla-negro/Vanila.jpg",
      },
    ]);
    const localDraft = localSummary.drafts[0];
    expect(localDraft.local_group_key).toBe("pla-negro");

    const aiRes = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Filamento PLA Negro Premium",
            slug: "filamento-pla-negro-premium",
            local_group_key: localDraft.local_group_key,
            price_cop: 85000,
            stock: 10,
            short: "Filamento de alta calidad",
            description: "<p>Ideal para prototipos</p>",
            specs: [],
            variant_label: "Color",
            variants: [
              {
                name: "Gris Espacial",
                price_cop: 85000,
                stock: 5,
                is_active: true,
                local_file_keys: localDraft.variants[0].local_file_keys,
              },
              {
                name: "Vainilla",
                price_cop: 85000,
                stock: 5,
                is_active: true,
                local_file_keys: localDraft.variants[1].local_file_keys,
              },
            ],
            featured: false,
            needs_review: false,
          },
        ],
      }),
      {
        allowedLocalGroupKeys: [localDraft.local_group_key!],
        allowedLocalFileKeys: localDraft.local_file_keys!,
      },
    );

    const linked = reattachLocalFolderMedia(aiRes.products, localSummary.drafts);
    expect(linked).toHaveLength(1);
    expect(linked[0].name).toBe("Filamento PLA Negro Premium");
    expect(linked[0].local_group_key).toBe("pla-negro");
    expect(linked[0].local_file_keys).toEqual(localDraft.local_file_keys);
    expect(linked[0].variants[0].local_file_keys).toEqual(localDraft.variants[0].local_file_keys);
    expect(linked[0].variants[1].local_file_keys).toEqual(localDraft.variants[1].local_file_keys);
  });

  it("reattachLocalFolderMedia empareja por slug/tokens cuando la IA omite local_group_key y conserva subcarpetas omitidas", () => {
    const localSummary = groupLocalFolderFiles([
      {
        file: new File(["a"], "Negro.jpg", { type: "image/jpeg" }),
        relativePath: "Lote/Resina Elegoo Standard/Negro.jpg",
      },
      {
        file: new File(["b"], "Blanco.jpg", { type: "image/jpeg" }),
        relativePath: "Lote/Resina Elegoo Standard/Blanco.jpg",
      },
      {
        file: new File(["c"], "boquilla.png", { type: "image/png" }),
        relativePath: "Lote/Boquilla Endurecida 04/boquilla.png",
      },
    ]);
    const [resinaLocal, boquillaLocal] = localSummary.drafts;

    const aiRes = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Resina Elegoo Standard 1000g",
            slug: "resina-elegoo-standard-1000g",
            price_cop: 95000,
            stock: 6,
            short: "Alta precisión",
            description: "<p>Curado rápido</p>",
            specs: [],
            variant_label: "Color",
            variants: [
              { name: "Negro", is_active: true },
              { name: "Blanco", is_active: true },
            ],
            featured: false,
            needs_review: false,
          },
        ],
      }),
    );

    const linked = reattachLocalFolderMedia(aiRes.products, localSummary.drafts);
    expect(linked).toHaveLength(2);
    expect(linked[0].local_group_key).toBe(resinaLocal.local_group_key);
    expect(linked[0].local_file_keys).toEqual(resinaLocal.local_file_keys);
    expect(linked[0].variants[0].local_file_keys).toEqual(resinaLocal.variants[0].local_file_keys);
    expect(linked[0].variants[1].local_file_keys).toEqual(resinaLocal.variants[1].local_file_keys);

    // La subcarpeta omitida por la IA se conserva con sus fotos y nota de revisión.
    expect(linked[1].name).toBe(boquillaLocal.name);
    expect(linked[1].local_file_keys).toEqual(boquillaLocal.local_file_keys);
    expect(linked[1].needs_review).toBe(true);
    expect(linked[1].notes_for_review).toContain("No se pudo enlazar automáticamente");
  });

  it("descarta claves local_file_keys inventadas por la IA tanto en parseAiCatalogJson como en reattachLocalFolderMedia", () => {
    const localSummary = groupLocalFolderFiles([
      {
        file: new File(["a"], "foto.jpg", { type: "image/jpeg" }),
        relativePath: "Lote/Impresora A1/foto.jpg",
      },
    ]);
    const localDraft = localSummary.drafts[0];
    const realKey = localDraft.local_file_keys![0];

    const aiRes = parseAiCatalogJson(
      JSON.stringify({
        products: [
          {
            name: "Bambu Lab A1",
            slug: "bambu-lab-a1",
            local_group_key: localDraft.local_group_key,
            local_file_keys: [realKey, "local-999-inventada.jpg"],
            price_cop: 1900000,
            stock: 2,
            short: "Rápida",
            description: "<p>FDM</p>",
            specs: [],
            variant_label: "Color",
            variants: [
              {
                name: "Estándar",
                is_active: true,
                local_file_keys: ["local-888-falsa.jpg"],
              },
            ],
            featured: false,
            needs_review: false,
          },
        ],
      }),
      {
        allowedLocalGroupKeys: [localDraft.local_group_key!],
        allowedLocalFileKeys: [realKey],
      },
    );

    expect(aiRes.products[0].local_file_keys).toEqual([realKey]);
    expect(aiRes.products[0].variants[0].local_file_keys).toBeUndefined();

    // También filtra si llegan claves falsas directamente a reattachLocalFolderMedia.
    const linked = reattachLocalFolderMedia(
      [
        {
          ...aiRes.products[0],
          local_group_key: localDraft.local_group_key,
          local_file_keys: ["local-777-falsa.jpg"],
          variants: [
            {
              ...aiRes.products[0].variants[0],
              local_file_keys: ["local-666-falsa.jpg"],
            },
          ],
        },
        {
          ...aiRes.products[0],
          tempId: "unmatched-ai",
          name: "Producto Sin Carpeta",
          slug: "producto-sin-carpeta",
          local_group_key: "grupo-inventado",
          local_file_keys: ["local-555-falsa.jpg"],
          variants: [],
        },
      ],
      localSummary.drafts,
    );

    expect(linked[0].local_file_keys).toEqual([realKey]);
    expect(linked[0].variants[0].local_file_keys).toBeUndefined();
    expect(linked[1].local_file_keys).toBeUndefined();
    expect(linked[1].local_group_key).toBeUndefined();
  });
});
