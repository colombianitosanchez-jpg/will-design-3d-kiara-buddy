import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoterService } from "./quoter-core";

const mockDb = {
  products: [] as Array<{
    name: string;
    slug: string;
    price_cop: number;
    short: string;
    stock: number;
    image_url: string | null;
    variants: unknown;
    active?: boolean;
    id?: string;
    categories?: { name?: string } | null;
    brands?: { name?: string } | null;
  }>,
  services: [] as QuoterService[],
  orderItemsError: null as { message: string } | null,
  deletedOrderIds: [] as string[],
  telegramCalls: 0,
};

vi.mock("@/lib/quoter.server", () => ({
  getQuoterServices: async () => mockDb.services,
  getQuotingVars: async () => ({
    fdm_gram_cost: 250,
    resin_ml_cost: 600,
    machine_hour_rate: 5000,
    labor_hour_rate: 15000,
    default_margin: 0.35,
    failure_rate_percentage: 10,
    custom_vars: [],
  }),
}));

vi.mock("@/lib/telegram.server", () => ({
  notifyTelegramNewOrder: async () => {
    mockDb.telegramCalls += 1;
  },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "products") {
        return {
          select: () => ({
            eq: () => {
              const query = {
                lte: () => query,
                order: () => ({
                  limit: async () => ({ data: mockDb.products, error: null }),
                }),
              };
              return query;
            },
            in: async () => ({
              data: mockDb.products.map((p, idx) => ({
                id: p.id ?? `prod-${idx + 1}`,
                name: p.name,
                slug: p.slug,
                price_cop: p.price_cop,
                active: p.active ?? true,
              })),
              error: null,
            }),
          }),
        };
      }
      if (table === "orders") {
        return {
          insert: () => ({
            select: () => ({
              single: async () => ({
                data: { id: "order-test-999", public_token: "tok-test-999" },
                error: null,
              }),
            }),
          }),
          delete: () => ({
            eq: async (_col: string, id: string) => {
              mockDb.deletedOrderIds.push(id);
              return { error: null };
            },
          }),
        };
      }
      if (table === "order_items") {
        return {
          insert: async () => ({ error: mockDb.orderItemsError }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  },
}));

describe("kiara-tools.server", () => {
  beforeEach(() => {
    mockDb.products = [
      {
        id: "p1",
        name: "Impresora Creality K1 Max",
        slug: "creality-k1-max",
        price_cop: 3800000,
        short: "Impresora 3D de alta velocidad",
        stock: 3,
        image_url: null,
        variants: null,
        active: true,
        categories: { name: "Impresoras 3D" },
        brands: { name: "Creality" },
      },
      {
        id: "p2",
        name: "Bambu Lab A1 Mini",
        slug: "bambu-lab-a1-mini",
        price_cop: 1900000,
        short: "Impresión rápida",
        stock: 2,
        image_url: null,
        variants: null,
        active: true,
        categories: { name: "Impresoras" },
        brands: { name: "Bambu Lab" },
      },
    ];
    mockDb.services = [
      {
        id: "srv-review",
        slug: "escaneo-3d",
        name: "Escaneo 3D",
        tagline: "",
        description: "",
        icon: "scan",
        site_anchor: "escaneo",
        base_price_cop: 80000,
        gastos_extra_cop: 0,
        min_price_cop: 80000,
        margin_percent: 0,
        pricing_mode: "fixed",
        price_display: "final",
        allow_quantity: false,
        allow_file: false,
        requires_approval: true,
        is_active: true,
        sort_order: 1,
        fields: [],
      },
    ];
    mockDb.orderItemsError = null;
    mockDb.deletedOrderIds = [];
    mockDb.telegramCalls = 0;
  });

  it("matches short search terms like '3D', 'K1', and 'A1'", async () => {
    const { extractSearchTerms, runKiaraTool } = await import("./kiara-tools.server");

    expect(extractSearchTerms("3D")).toEqual(["3d"]);
    expect(extractSearchTerms("K1")).toEqual(["k1"]);

    const res3d = await runKiaraTool("search_products", JSON.stringify({ query: "3D" }));
    expect(res3d.data).not.toBeNull();
    expect((res3d.data as { items: Array<{ slug: string }> }).items.map((i) => i.slug)).toContain(
      "creality-k1-max",
    );

    const resK1 = await runKiaraTool("search_products", JSON.stringify({ query: "K1" }));
    expect((resK1.data as { items: Array<{ slug: string }> }).items.map((i) => i.slug)).toEqual([
      "creality-k1-max",
    ]);

    const resA1 = await runKiaraTool("search_products", JSON.stringify({ query: "A1" }));
    expect((resA1.data as { items: Array<{ slug: string }> }).items.map((i) => i.slug)).toEqual([
      "bambu-lab-a1-mini",
    ]);
  });

  it("propagates requires_approval on quote_service results", async () => {
    const { runKiaraTool } = await import("./kiara-tools.server");

    const res = await runKiaraTool(
      "quote_service",
      JSON.stringify({ service_slug: "escaneo-3d", quantity: 1 }),
    );
    expect((res.data as { requires_approval?: boolean }).requires_approval).toBe(true);
    expect(res.text).toContain("requiere revisión");
  });

  it("rolls back the inserted order when order_items insert fails and skips Telegram alert", async () => {
    mockDb.orderItemsError = { message: "violates foreign key constraint" };
    const { runKiaraTool } = await import("./kiara-tools.server");

    const res = await runKiaraTool(
      "create_order",
      JSON.stringify({
        customer_name: "Ana Prueba",
        customer_email: "ana@example.com",
        customer_phone: "3001112233",
        shipping_address: "Calle 10 #20-30",
        items: [{ product_slug: "creality-k1-max", product_name: "Impresora Creality K1 Max", quantity: 1 }],
      }),
    );

    expect(res.data).toBeNull();
    expect(res.result).toEqual({ error: "violates foreign key constraint" });
    expect(mockDb.deletedOrderIds).toEqual(["order-test-999"]);
    expect(mockDb.telegramCalls).toBe(0);
  });
});
