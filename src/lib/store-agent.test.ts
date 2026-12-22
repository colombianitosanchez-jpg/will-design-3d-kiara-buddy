import { describe, expect, it } from "vitest";
import {
  buildSafeButtonRepairPlan,
  clearUndoSnapshot,
  diagnoseCatalog,
  hasUpdatedAtConflict,
  inspectButtonSet,
  inspectRawButtonsField,
  isCommercialProductField,
  loadUndoSnapshot,
  parseAgentJsonPayload,
  sanitizeEditedProposalValue,
  sanitizePlainText,
  saveUndoSnapshot,
  validateAndSanitizeProductProposals,
  type AgentBrandRef,
  type AgentCategoryRef,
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
});
