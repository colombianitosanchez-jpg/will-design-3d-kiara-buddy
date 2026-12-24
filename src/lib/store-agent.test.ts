import { describe, expect, it } from "vitest";
import {
  buildEnrichedCategoryRefs,
  buildSafeButtonRepairPlan,
  clearUndoSnapshot,
  diagnoseCatalog,
  getProposalDedupKey,
  hasUpdatedAtConflict,
  inspectButtonSet,
  inspectRawButtonsField,
  isCommercialProductField,
  isProposalSafeForBulkSelect,
  loadUndoSnapshot,
  parseAgentJsonPayload,
  sanitizeEditedProposalValue,
  sanitizePlainText,
  saveUndoSnapshot,
  scoreProductsForCommand,
  upsertProposals,
  validateAndSanitizeMoveActions,
  validateAndSanitizeProductProposals,
  type AgentBrandRef,
  type AgentCategoryRef,
  type ProductAgentProposal,
} from "./store-agent";
import type { ExistingCatalogProduct } from "./catalog-importer";

const categories: AgentCategoryRef[] = [
  { id: "cat-1", slug: "resinas", name: "Resinas", parent_id: null, is_active: true },
  { id: "cat-inactive", slug: "vieja", name: "Vieja", parent_id: null, is_active: false },
];

const brands: AgentBrandRef[] = [
  { id: "br-1", slug: "elegoo", name: "Elegoo", is_active: true },
];

const baseProduct: ExistingCatalogProduct = {
  id: "prod-1",
  slug: "resina-elegoo-gris",
  name: "Resina Elegoo Gris 1kg",
  price_cop: 95000,
  stock: 4,
  sku: "ELG-GRIS-1K",
  short: "",
  description: "<p>Corta</p>",
  kiara_tip: "",
  specs: [],
  image_url: null,
  images: [],
  category_id: "cat-1",
  brand_id: null,
  featured: false,
  active: true,
  quote_only: false,
  variant_label: "Color",
  variants: [],
  absorbed_by: null,
  custom_buttons: [],
  show_whatsapp: false,
  hide_default_cta: false,
  updated_at: "2026-12-22T10:00:00.000Z",
};

describe("store-agent (product-only)", () => {
  it("limpia HTML residual en campos de texto plano sin afectar texto legítimo", () => {
    expect(sanitizePlainText("<p>Hola <strong>mundo</strong></p><script>alert(1)</script>")).toBe("Hola mundo");
    expect(sanitizePlainText("Resina&nbsp;4K &amp; Pro")).toBe("Resina 4K & Pro");
  });

  it("detecta filas corruptas o sin texto en JSON crudo de botones antes del parseo normal", () => {
    const raw = [
      { id: "b1", text: "", action_type: "whatsapp", action_value: "" },
      "basura",
      { id: "b2", text: "Comprar", action_type: "whatsapp", action_value: "123" },
    ];
    const summary = inspectRawButtonsField(raw);
    expect(summary.corruptRowCount).toBe(2);
    expect(summary.parsed).toHaveLength(1);

    const inspection = inspectButtonSet({
      rawButtons: raw,
      quoteOnly: false,
      scope: "parent",
    });
    expect(inspection.issues.some((i) => i.code === "raw_corrupt_or_empty_text")).toBe(true);
    expect(inspection.issues.some((i) => i.code === "invalid_whatsapp_phone")).toBe(true);
  });

  it("detecta duplicados, add_to_cart en quote_only, enlaces inválidos, proveedor y conflicto legacy", () => {
    const inspection = inspectButtonSet({
      rawButtons: [
        { id: "quick-wa-1", text: "Comprar", action_type: "whatsapp", action_value: "" },
        { id: "wa-2", text: "Hablar", action_type: "whatsapp", action_value: "", whatsapp_message: "Mira zuluprints.co" },
        { id: "cart-1", text: "🛒", action_type: "add_to_cart", action_value: "" },
        { id: "lnk-1", text: "Manual", action_type: "link", action_value: "javascript:alert(1)" },
      ],
      quoteOnly: true,
      showWhatsapp: true,
      scope: "parent",
      blockedTerms: ["zuluprints"],
    });
    const codes = new Set(inspection.issues.map((i) => i.code));
    expect(codes.has("duplicate_whatsapp")).toBe(true);
    expect(codes.has("cart_on_quote_only")).toBe(true);
    expect(codes.has("invalid_link")).toBe(true);
    expect(codes.has("supplier_or_legacy_media")).toBe(true);
    expect(codes.has("legacy_whatsapp_conflict")).toBe(true);
  });

  it("respeta custom_buttons: [] explícito en variantes como aviso informativo", () => {
    const inspection = inspectButtonSet({
      rawButtons: [],
      quoteOnly: false,
      scope: "variant",
      variantId: "v-1",
      variantName: "Rojo",
    });
    expect(inspection.issues).toHaveLength(1);
    expect(inspection.issues[0].code).toBe("explicit_empty_override");
    expect(inspection.issues[0].severity).toBe("info");
  });

  it("repara botones conservando enlaces personalizados y bloqueando carrito en quote_only", () => {
    const plan = buildSafeButtonRepairPlan({
      rawButtons: [
        { id: "bad", text: "   ", action_type: "link", action_value: "" },
        { id: "wa-1", text: "Comprar", action_type: "whatsapp", action_value: "" },
        { id: "wa-2", text: "WhatsApp 2", action_type: "whatsapp", action_value: "" },
        { id: "cart-1", text: "🛒", action_type: "add_to_cart", action_value: "" },
        { id: "lnk-1", text: "Ficha", action_type: "link", action_value: "https://ejemplo.com/ficha" },
      ],
      quoteOnly: true,
      quickBuySelection: { whatsapp: true, cart: true },
      removeDuplicates: true,
      removeCartWhenQuoteOnly: true,
      disableLegacyWhatsappConflict: true,
      showWhatsapp: true,
    });
    expect(plan.corruptCleaned).toBe(1);
    expect(plan.removedCount).toBe(2);
    expect(plan.legacyFlagPatch.show_whatsapp).toBe(false);
    expect(plan.requiresConfirmation).toBe(true);
    expect(plan.nextButtons.map((b) => b.id)).toEqual(["wa-1", "lnk-1"]);
  });

  it("diagnostica productos y variantes congeladas sin puntaje inventado", () => {
    const pWithFrozenVar: ExistingCatalogProduct = {
      ...baseProduct,
      price_cop: 0,
      stock: 0,
      image_url: "https://pizulwniobctfiedefiu.supabase.co/storage/v1/object/sign/product-images/a.jpg",
      variants: [
        {
          id: "v-1",
          name: "Blanco",
          image_url: null,
          images: [],
          price_cop: 95000,
          stock: 2,
          is_active: true,
          custom_buttons: null,
          allowed_payment_method_ids: null,
          short: "",
          description: "",
          inheritance_frozen: true,
        },
      ],
      raw_variants: [
        {
          id: "v-1",
          name: "Blanco",
          image_url: null,
          images: [],
          custom_buttons: null,
          inheritance_frozen: true,
        },
      ],
    };
    const report = diagnoseCatalog({ products: [pWithFrozenVar] });
    expect("score" in report).toBe(false);
    expect(report.totals.missingShort).toBe(1);
    expect(report.totals.missingImage).toBe(1);
    expect(report.totals.legacyStorage).toBe(1);
    expect(report.totals.priceZeroNotQuoteOnly).toBe(1);
    expect(report.totals.stockZeroNotQuoteOnly).toBe(1);
    expect(report.rows[0].variantMissingImageCount).toBe(1);
    expect(report.rows[0].variantMissingTextCount).toBe(1);
  });

  it("bloquea campos comerciales en modo products_batch y exige source_file en folder_update", () => {
    const batchRes = validateAndSanitizeProductProposals(
      [
        { product_id: "prod-1", field: "price_cop", value: 120000, reason: "no debe" },
        { product_id: "prod-1", field: "short", value: "<p>Resina 4K</p>", confidence: "alta", reason: "ok" },
      ],
      { mode: "products_batch", products: [baseProduct], categories, brands },
    );
    expect(batchRes.rejectedCount).toBe(1);
    expect(batchRes.proposals).toHaveLength(1);
    expect(batchRes.proposals[0].after).toBe("Resina 4K");

    const folderRes = validateAndSanitizeProductProposals(
      [
        { product_id: "prod-1", field: "stock", value: 12, reason: "sin respaldo" },
        {
          product_id: "prod-1",
          field: "stock",
          value: 12,
          source_file: "inventario.csv (fila 2)",
          confidence: "alta",
          reason: "stock actualizado",
        },
        {
          product_id: "prod-1",
          field: "price_cop",
          value: 109000,
          source_file: "precios.txt",
          confidence: "alta",
          reason: "nuevo precio",
        },
      ],
      { mode: "folder_update", products: [baseProduct], categories, brands },
    );
    expect(folderRes.rejectedCount).toBe(1);
    expect(folderRes.proposals).toHaveLength(2);
    for (const p of folderRes.proposals) {
      expect(isCommercialProductField(p.field)).toBe(true);
      expect(p.defaultSelected).toBe(false);
      expect(p.needsReview).toBe(true);
    }
  });

  it("preserva advertencias de mención a proveedor al editar manualmente y reporta honestamente persistencia de Undo", () => {
    const prop = {
      id: "p-1",
      kind: "product_update" as const,
      origin: "bot" as const,
      productId: "prod-1",
      slug: "resina-elegoo-gris",
      name: "Resina Elegoo Gris 1kg",
      field: "short" as const,
      before: "",
      after: "Resina 4K",
      reason: "test",
      confidence: "alta" as const,
      needsReview: false,
      defaultSelected: true,
    };
    const edited = sanitizeEditedProposalValue(prop, "<b>Resina de ZuluPrints</b>", {
      activeCategoryIds: new Set(["cat-1"]),
      activeBrandIds: new Set(["br-1"]),
      blockedTerms: ["zuluprints"],
    });
    expect(edited.ok).toBe(true);
    if (edited.ok) {
      expect(edited.value).toBe("Resina de ZuluPrints");
      expect(edited.remainingBrandMentions).toContain("zuluprints");
    }

    expect(hasUpdatedAtConflict("2026-12-22T10:00:00Z", "2026-12-22T10:05:00Z")).toBe(true);
    expect(hasUpdatedAtConflict("2026-12-22T10:00:00Z", "2026-12-22T10:00:00Z")).toBe(false);
    expect(parseAgentJsonPayload('```json\n{"proposals":[{"product_id":"prod-1","field":"short","value":"Ok"}]}\n```').items).toHaveLength(1);

    const prevWindow = (globalThis as { window?: unknown }).window;
    const mem = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => mem.set(k, v),
        removeItem: (k: string) => mem.delete(k),
      },
    };
    try {
      const saved = saveUndoSnapshot({
        createdAt: "2026-12-22T12:00:00Z",
        source: "bot",
        entries: [{ id: "prod-1", label: "Resina", appliedUpdatedAt: "t1", before: { short: "" } }],
      });
      expect(saved.persisted).toBe(true);
      expect(loadUndoSnapshot()?.entries).toHaveLength(1);
      clearUndoSnapshot();
      expect(loadUndoSnapshot()).toBeNull();

      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
          removeItem: () => undefined,
        },
      };
      const failed = saveUndoSnapshot({
        createdAt: "2026-12-22T12:00:00Z",
        source: "folder",
        entries: [{ id: "prod-1", label: "Resina", appliedUpdatedAt: "t1", before: { short: "" } }],
      });
      expect(failed.persisted).toBe(false);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it("enriquece categorías con ruta completa y conteo excluyendo inactivos y absorbidos", () => {
    const nestedCats: AgentCategoryRef[] = [
      { id: "c-root", slug: "filamentos", name: "Filamentos", parent_id: null, is_active: true },
      { id: "c-pla", slug: "pla", name: "PLA", parent_id: "c-root", is_active: true },
      { id: "c-off", slug: "off", name: "Oculta", parent_id: null, is_active: false },
    ];
    const prods: ExistingCatalogProduct[] = [
      { ...baseProduct, id: "p1", category_id: "c-pla", active: true, absorbed_by: null },
      { ...baseProduct, id: "p2", category_id: "c-pla", active: false, absorbed_by: null },
      { ...baseProduct, id: "p3", category_id: "c-pla", active: true, absorbed_by: "p1" },
    ];
    const enriched = buildEnrichedCategoryRefs(nestedCats, prods);
    expect(enriched).toHaveLength(2);
    const pla = enriched.find((c) => c.id === "c-pla");
    expect(pla?.full_path).toBe("Filamentos › PLA");
    expect(pla?.product_count).toBe(1);
    expect(pla?.parent_id).toBe("c-root");
  });

  it("pre-selecciona productos relevantes por filtros en español, ruta de categoría y SKU", () => {
    const nestedCats: AgentCategoryRef[] = [
      { id: "c-root", slug: "filamentos", name: "Filamentos", parent_id: null, is_active: true },
      { id: "c-pla", slug: "pla", name: "PLA", parent_id: "c-root", is_active: true },
      { id: "c-res", slug: "resinas", name: "Resinas", parent_id: null, is_active: true },
    ];
    const prods: ExistingCatalogProduct[] = [
      { ...baseProduct, id: "p-pla-zero", name: "Filamento PLA Rojo", category_id: "c-pla", stock: 0, sku: "PLA-RJ" },
      { ...baseProduct, id: "p-res-ok", name: "Resina Gris", category_id: "c-res", stock: 10, sku: "RES-GR" },
      { ...baseProduct, id: "p-quote", name: "Impresora Industrial", category_id: "c-res", stock: 0, quote_only: true, sku: "IMP-01" },
    ];
    const stockZeroPicked = scoreProductsForCommand(prods, "productos con stock 0 en PLA", nestedCats, brands, 1);
    expect(stockZeroPicked).toHaveLength(1);
    expect(stockZeroPicked[0].id).toBe("p-pla-zero");

    const quotePicked = scoreProductsForCommand(prods, "revisar solo cotización", nestedCats, brands, 1);
    expect(quotePicked[0].id).toBe("p-quote");
  });

  it("en modo command habilita comerciales/SKU sin source_file, bloquea campos blindados y alerta ±50%", () => {
    const nestedCats: AgentCategoryRef[] = [
      { id: "c-root", slug: "materiales", name: "Materiales", parent_id: null, is_active: true },
      { id: "c-pla", slug: "pla", name: "PLA", parent_id: "c-root", is_active: true },
    ];
    const res = validateAndSanitizeProductProposals(
      [
        { product_id: "prod-1", field: "active", value: false, reason: "bloqueado" },
        { product_id: "prod-1", field: "custom_buttons", value: [], reason: "bloqueado" },
        { product_id: "prod-1", field: "price_cop", value: 160000, confidence: "alta", reason: "sube fuerte" },
        { product_id: "prod-1", field: "stock", value: 8, confidence: "alta", reason: "ajuste" },
        { product_id: "prod-1", field: "quote_only", value: true, confidence: "alta", reason: "cambiar" },
        { product_id: "prod-1", field: "sku", value: "ELG-PRO", confidence: "alta", reason: "nuevo sku" },
        { product_id: "prod-1", field: "short", value: "Resina ZuluPrints https://ejemplo.com/a.mp4", confidence: "alta", reason: "limpiar" },
        { product_id: "prod-1", field: "category_id", value: "c-pla", confidence: "alta", reason: "mover" },
      ],
      { mode: "command", products: [baseProduct], categories: nestedCats, brands, blockedTerms: ["zuluprints"] },
    );

    expect(res.rejectedCount).toBe(2);
    const byField = new Map(res.proposals.map((p) => [p.field, p]));
    expect(byField.get("price_cop")?.origin).toBe("command");
    expect(byField.get("price_cop")?.defaultSelected).toBe(false);
    expect(byField.get("price_cop")?.needsReview).toBe(true);
    expect(byField.get("price_cop")?.confidence).toBe("revisar");
    expect(byField.get("price_cop")?.warning).toMatch(/\+68%/);

    expect(byField.get("stock")?.defaultSelected).toBe(false);
    expect(byField.get("quote_only")?.defaultSelected).toBe(false);
    expect(byField.get("sku")?.after).toBe("ELG-PRO");
    expect(byField.get("short")?.after).not.toMatch(/https?:\/\//i);
    expect(byField.get("short")?.confidence).toBe("revisar");
    expect(byField.get("short")?.needsReview).toBe(true);
    expect(byField.get("short")?.defaultSelected).toBe(false);
    expect(byField.get("short")?.warning).toMatch(/zuluprints/i);
    expect(byField.get("category_id")?.reason).toContain("Materiales › PLA");
  });

  it("valida move_actions con reglas estrictas de identidad y siempre desmarcados", () => {
    const pA: ExistingCatalogProduct = {
      ...baseProduct,
      id: "prod-a",
      slug: "prod-a",
      name: "Producto A",
      variants: [
        { id: "var-1", name: "Rojo", image_url: null, images: [], price_cop: 10000, stock: 2, is_active: true, custom_buttons: null, allowed_payment_method_ids: null },
        { id: "var-dup", name: "Duplicado", image_url: null, images: [], price_cop: 10000, stock: 2, is_active: true, custom_buttons: null, allowed_payment_method_ids: null },
      ],
    };
    const pB: ExistingCatalogProduct = {
      ...baseProduct,
      id: "prod-b",
      slug: "prod-b",
      name: "Producto B",
      variants: [
        { id: "var-dup", name: "Ya existe", image_url: null, images: [], price_cop: 12000, stock: 1, is_active: true, custom_buttons: null, allowed_payment_method_ids: null },
      ],
    };
    const pC: ExistingCatalogProduct = {
      ...baseProduct,
      id: "prod-c",
      slug: "prod-c",
      name: "Producto C",
      variants: [],
    };
    const pInactive: ExistingCatalogProduct = {
      ...baseProduct,
      id: "prod-off",
      slug: "prod-off",
      name: "Inactivo",
      active: false,
      variants: [],
    };

    const res = validateAndSanitizeMoveActions(
      [
        { action: "variant_to_standalone", product_id: "prod-a", variant_id: "var-1", confidence: "alta" },
        { action: "variant_to_other_product", product_id: "prod-a", variant_id: "var-1", target_product_id: "prod-c", confidence: "alta" },
        { action: "product_to_variant", product_id: "prod-c", target_product_id: "prod-b", confidence: "alta" },
        // Inválidos:
        { action: "product_to_variant", product_id: "prod-a", target_product_id: "prod-a" }, // autorref
        { action: "variant_to_other_product", product_id: "prod-a", variant_id: "no-existe", target_product_id: "prod-c" },
        { action: "variant_to_other_product", product_id: "prod-a", variant_id: "var-dup", target_product_id: "prod-b" }, // colisión ID
        { action: "product_to_variant", product_id: "prod-a", target_product_id: "prod-b" }, // colisión hija
        { action: "product_to_variant", product_id: "prod-c", target_product_id: "prod-off" }, // destino inactivo
      ],
      { products: [pA, pB, pC, pInactive] },
    );

    expect(res.moves).toHaveLength(3);
    expect(res.rejectedCount).toBe(5);
    for (const mv of res.moves) {
      expect(mv.defaultSelected).toBe(false);
      expect(mv.needsReview).toBe(true);
      expect(mv.origin).toBe("command");
    }
  });

  it("extrae summary, warnings y move_actions en parseAgentJsonPayload y parsea miles COP al editar", () => {
    const parsed = parseAgentJsonPayload(
      JSON.stringify({
        summary: "Se ajustó el precio de 1 producto.",
        warnings: ["Revisa el cambio brusco."],
        proposals: [{ product_id: "prod-1", field: "price_cop", value: 120000 }],
        move_actions: [{ action: "product_to_variant", product_id: "prod-2", target_product_id: "prod-1" }],
      }),
    );
    expect(parsed.error).toBeNull();
    expect(parsed.summary).toBe("Se ajustó el precio de 1 producto.");
    expect(parsed.warnings).toEqual(["Revisa el cambio brusco."]);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.moveActions).toHaveLength(1);

    const priceProp = {
      id: "p-price",
      kind: "product_update" as const,
      origin: "command" as const,
      productId: "prod-1",
      slug: "resina-elegoo-gris",
      name: "Resina Elegoo Gris 1kg",
      field: "price_cop" as const,
      before: "95000",
      after: "105000",
      reason: "test",
      confidence: "revisar" as const,
      needsReview: true,
      defaultSelected: false,
    };
    const ctx = { activeCategoryIds: new Set(["cat-1"]), activeBrandIds: new Set(["br-1"]) };
    expect(sanitizeEditedProposalValue(priceProp, "95.000", ctx)).toEqual({ ok: true, value: 95000, remainingBrandMentions: [] });
    expect(sanitizeEditedProposalValue(priceProp, "$ 1.250.000", ctx)).toEqual({ ok: true, value: 1250000, remainingBrandMentions: [] });
    expect(sanitizeEditedProposalValue(priceProp, "95,000", ctx)).toEqual({ ok: true, value: 95000, remainingBrandMentions: [] });
    expect(sanitizeEditedProposalValue(priceProp, "1200.50", ctx)).toEqual({ ok: true, value: 1201, remainingBrandMentions: [] });
    expect(sanitizeEditedProposalValue(priceProp, "1234.567", ctx).ok).toBe(false);
  });

  it("reemplaza propuestas previas por clave canónica al refinar un comando (upsertProposals)", () => {
    const oldPrice: ProductAgentProposal = {
      id: "old-1",
      kind: "product_update",
      origin: "command",
      productId: "prod-1",
      slug: "resina-elegoo-gris",
      name: "Resina Elegoo Gris 1kg",
      field: "price_cop",
      before: "95000",
      after: "104500",
      reason: "sube 10%",
      confidence: "media",
      needsReview: true,
      defaultSelected: false,
    };
    const otherShort: ProductAgentProposal = {
      id: "keep-1",
      kind: "product_update",
      origin: "bot",
      productId: "prod-1",
      slug: "resina-elegoo-gris",
      name: "Resina Elegoo Gris 1kg",
      field: "short",
      before: "",
      after: "Resina 4K de alta precisión",
      reason: "texto",
      confidence: "alta",
      needsReview: false,
      defaultSelected: true,
    };
    const refinedPrice: ProductAgentProposal = {
      ...oldPrice,
      id: "new-1",
      origin: "folder",
      after: "99800",
      reason: "sube 5%",
    };
    const newStock: ProductAgentProposal = {
      ...oldPrice,
      id: "new-2",
      field: "stock",
      before: "4",
      after: "10",
      reason: "ajuste",
    };

    expect(getProposalDedupKey(oldPrice)).toBe(getProposalDedupKey(refinedPrice));
    const merged = upsertProposals([oldPrice, otherShort], [refinedPrice, newStock]);
    expect(merged.added).toBe(1);
    expect(merged.replaced).toBe(1);
    expect(merged.replacedOldIds).toEqual(["old-1"]);
    expect(merged.replacedNewIds).toEqual(["new-1"]);
    expect(merged.next.map((p) => p.id)).toEqual(["new-1", "new-2", "keep-1"]);
    expect(merged.next.find((p) => p.id === "new-1")?.kind === "product_update" && merged.next.find((p) => p.id === "new-1")).toMatchObject({
      after: "99800",
    });
  });

  it("Marcar seguros incluye specs limpias y bloquea comerciales, movimientos, alertas y reemplazos de portada", () => {
    const cleanShort: ProductAgentProposal = {
      id: "s-1",
      kind: "product_update",
      origin: "bot",
      productId: "prod-1",
      slug: "resina",
      name: "Resina",
      field: "short",
      before: "",
      after: "Resina 4K",
      reason: "ok",
      confidence: "alta",
      needsReview: false,
      defaultSelected: true,
    };
    const cleanSpecs: ProductAgentProposal = {
      ...cleanShort,
      id: "s-2",
      field: "specs",
      confidence: "media",
      needsReview: true,
      defaultSelected: false,
      after: JSON.stringify([{ label: "Peso", value: "1 kg" }]),
    };
    const supplierSpecs: ProductAgentProposal = {
      ...cleanSpecs,
      id: "s-3",
      confidence: "revisar",
      warning: "Revisar posible mención a proveedor: zuluprints",
    };
    const needsReviewText: ProductAgentProposal = {
      ...cleanShort,
      id: "s-4",
      needsReview: true,
      confidence: "media",
    };
    const priceProp: ProductAgentProposal = {
      ...cleanShort,
      id: "s-5",
      field: "price_cop",
      after: "99000",
    };
    const moveProp: ProductAgentProposal = {
      id: "m-1",
      kind: "move_action",
      origin: "command",
      action: "variant_to_standalone",
      productId: "prod-1",
      slug: "resina",
      name: "Resina",
      variantId: "v1",
      reason: "separar",
      confidence: "revisar",
      needsReview: true,
      defaultSelected: false,
    };
    const coverNewImg: ProductAgentProposal = {
      id: "i-1",
      kind: "folder_image",
      origin: "folder",
      productId: "prod-1",
      slug: "resina",
      name: "Resina",
      localFileKey: "k1",
      filename: "resina.jpg",
      mode: "replace_cover",
      reason: "sin portada previa",
      confidence: "alta",
      needsReview: false,
      defaultSelected: true,
    };
    const coverOverwriteImg: ProductAgentProposal = {
      ...coverNewImg,
      id: "i-2",
      localFileKey: "k2",
      mode: "add_gallery",
      needsReview: true,
      defaultSelected: false,
    };

    expect(isProposalSafeForBulkSelect(cleanShort)).toBe(true);
    expect(isProposalSafeForBulkSelect(cleanSpecs)).toBe(true);
    expect(isProposalSafeForBulkSelect(supplierSpecs)).toBe(false);
    expect(isProposalSafeForBulkSelect(needsReviewText)).toBe(false);
    expect(isProposalSafeForBulkSelect(priceProp)).toBe(false);
    expect(isProposalSafeForBulkSelect(moveProp)).toBe(false);
    expect(isProposalSafeForBulkSelect(coverNewImg)).toBe(true);
    expect(isProposalSafeForBulkSelect(coverOverwriteImg, { currentImageMode: "replace_cover" })).toBe(false);
    expect(isProposalSafeForBulkSelect(coverOverwriteImg, { currentImageMode: "add_gallery" })).toBe(true);
  });

  it("scoreProductsForCommand reconoce tokens técnicos de 2 caracteres y desempata por más reciente", () => {
    const prods: ExistingCatalogProduct[] = [
      { ...baseProduct, id: "p-old-uv", name: "Resina UV Estándar", sku: "UV-OLD", updated_at: "2026-01-01T00:00:00.000Z" },
      { ...baseProduct, id: "p-new-uv", name: "Resina UV Rápida", sku: "UV-NEW", updated_at: "2026-12-20T00:00:00.000Z" },
      { ...baseProduct, id: "p-other", name: "Espátula Metálica", sku: "ESP-01", updated_at: "2026-12-23T00:00:00.000Z" },
    ];
    const picked = scoreProductsForCommand(prods, "ajustar resina UV", categories, brands, 2);
    expect(picked.map((p) => p.id)).toEqual(["p-new-uv", "p-old-uv"]);
  });

  it("alerta saltos de precio desde $0 hacia montos altos (>= 100.000 COP)", () => {
    const zeroPriceProd: ExistingCatalogProduct = {
      ...baseProduct,
      price_cop: 0,
      quote_only: false,
    };
    const res = validateAndSanitizeProductProposals(
      [{ product_id: "prod-1", field: "price_cop", value: 250000, confidence: "alta", reason: "nuevo precio" }],
      { mode: "command", products: [zeroPriceProd], categories, brands },
    );
    expect(res.proposals).toHaveLength(1);
    expect(res.proposals[0].confidence).toBe("revisar");
    expect(res.proposals[0].defaultSelected).toBe(false);
    expect(res.proposals[0].warning).toMatch(/Alerta: el producto estaba en \$0/i);
  });

  it("no duplica el contador inventory en diagnoseCatalog cuando precio y stock están en 0", () => {
    const bothZero: ExistingCatalogProduct = {
      ...baseProduct,
      price_cop: 0,
      stock: 0,
      quote_only: false,
    };
    const report = diagnoseCatalog({ products: [bothZero] });
    expect(report.totals.priceZeroNotQuoteOnly).toBe(1);
    expect(report.totals.stockZeroNotQuoteOnly).toBe(1);
    expect(report.totals.inventory).toBe(1);
  });

  it("usa el precio del padre para alertas cuando una variante tiene price_cop null (heredado)", () => {
    const parentWithVar: ExistingCatalogProduct = {
      ...baseProduct,
      price_cop: 200000,
      variants: [
        {
          id: "v-inherit",
          name: "Gris",
          image_url: null,
          images: [],
          price_cop: null,
          stock: 3,
          is_active: true,
          custom_buttons: null,
          allowed_payment_method_ids: null,
        },
      ],
    };
    const res = validateAndSanitizeProductProposals(
      [{ product_id: "prod-1", variant_id: "v-inherit", field: "price_cop", value: 210000, confidence: "alta" }],
      { mode: "command", products: [parentWithVar], categories, brands },
    );
    expect(res.proposals).toHaveLength(1);
    expect(res.proposals[0].warning ?? "").not.toMatch(/estaba en \$0/i);
    expect(res.proposals[0].defaultSelected).toBe(false);
  });

  it("bloquea add_gallery en Marcar seguros si tiene confianza revisar o alerta de proveedor", () => {
    const riskyImg: ProductAgentProposal = {
      id: "i-risk",
      kind: "folder_image",
      origin: "folder",
      productId: "prod-1",
      slug: "resina",
      name: "Resina",
      localFileKey: "k-risk",
      filename: "resina.jpg",
      mode: "add_gallery",
      reason: "test",
      confidence: "revisar",
      needsReview: true,
      defaultSelected: false,
    };
    const alertImg: ProductAgentProposal = {
      ...riskyImg,
      id: "i-alert",
      confidence: "alta",
      warning: "Alerta: revisar origen de archivo",
    };
    expect(isProposalSafeForBulkSelect(riskyImg)).toBe(false);
    expect(isProposalSafeForBulkSelect(alertImg)).toBe(false);
  });

  it("rechaza decimales COP ambiguos de 3+ dígitos y aplica límite de palabra en bloqueos cortos", () => {
    const priceProp = {
      id: "p-price",
      kind: "product_update" as const,
      origin: "command" as const,
      productId: "prod-1",
      slug: "resina-elegoo-gris",
      name: "Resina Elegoo Gris 1kg",
      field: "price_cop" as const,
      before: "95000",
      after: "105000",
      reason: "test",
      confidence: "revisar" as const,
      needsReview: true,
      defaultSelected: false,
    };
    const ctx = { activeCategoryIds: new Set(["cat-1"]), activeBrandIds: new Set(["br-1"]) };
    expect(sanitizeEditedProposalValue(priceProp, "12.3456", ctx).ok).toBe(false);
    expect(sanitizeEditedProposalValue(priceProp, "1,2345", ctx).ok).toBe(false);

    const shortTermReport = diagnoseCatalog({
      products: [
        { ...baseProduct, id: "p-ok", name: "Producto Acabado Premium" },
        { ...baseProduct, id: "p-hit", name: "Resina ACA Original" },
      ],
      blockedTerms: ["aca"],
    });
    expect(shortTermReport.rows.find((r) => r.product.id === "p-ok")?.supplierHits).toEqual([]);
    expect(shortTermReport.rows.find((r) => r.product.id === "p-hit")?.supplierHits).toEqual(["aca"]);
  });
});
