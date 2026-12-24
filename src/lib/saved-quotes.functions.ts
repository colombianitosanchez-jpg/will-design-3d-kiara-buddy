// Cotizaciones guardadas y compartibles: guardar el carrito y leerlo por enlace.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const itemSchema = z.object({
  kind: z.enum(["product", "service"]).default("product"),
  product_id: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(200).optional().default(""),
  name: z.string().trim().min(1).max(200),
  price_cop: z.number().min(0).max(500_000_000),
  quantity: z.number().int().min(1).max(99),
  image_url: z.string().trim().max(2000).nullable().optional().default(null),
  service_slug: z.string().trim().max(120).optional(),
  detail: z.string().trim().max(600).optional(),
  answers: z.record(z.string(), z.string().max(400)).optional(),
});

export type SavedQuoteItem = z.infer<typeof itemSchema>;

export type SavedQuote = {
  id: string;
  items: SavedQuoteItem[];
  total_price: number;
  created_at: string;
};

const saveSchema = z.object({ items: z.array(itemSchema).min(1).max(40) });

/** Guarda la cotización y devuelve su id (el enlace público). */
export const saveQuote = createServerFn({ method: "POST" })
  .validator((data: unknown) => saveSchema.parse(data))
  .handler(async ({ data }) => {
    const { assertRateLimitFromRequest } = await import("@/lib/rate-limit.server");
    assertRateLimitFromRequest("quotes:save");

    // La inserción solo ocurre aquí, tras validar cada línea con zod y recalcular precios en servidor.
    const { supabaseAdmin: sb } = await import("@/integrations/supabase/client.server");
    const { parseLineKey } = await import("@/lib/payment-rules");
    const { resolveCartLine } = await import("@/lib/cart-lines");

    const productItems = data.items.filter((i) => i.kind !== "service");
    const serviceItems = data.items.filter((i) => i.kind === "service" && i.service_slug);

    const ids = [...new Set(productItems.map((i) => parseLineKey(i.product_id).productId))].filter((id) =>
      /^[0-9a-f-]{36}$/i.test(id),
    );
    const { data: products, error: pErr } = ids.length
      ? await sb
          .from("products")
          .select("id,name,price_cop,active,quote_only,variants")
          .eq("active", true)
          .in("id", ids)
      : { data: [], error: null };
    if (pErr) throw new Error(pErr.message);

    const byId = new Map((products ?? []).map((p) => [p.id, p] as const));
    const normalizedItems: SavedQuoteItem[] = [];

    for (const item of productItems) {
      const { productId, variantId } = parseLineKey(item.product_id);
      const p = byId.get(productId);
      if (!p) throw new Error("Uno de los productos del carrito ya no está disponible");
      const line = resolveCartLine(p, variantId);
      normalizedItems.push({
        ...item,
        name: line.product_name,
        price_cop: p.quote_only ? 0 : Math.max(0, Math.round(line.unit_price_cop)),
      });
    }

    if (serviceItems.length) {
      const { getQuoterServices, getQuotingVars } = await import("@/lib/quoter.server");
      const { computeQuote, quoteAnswerErrors } = await import("@/lib/quoter-core");
      const [services, vars] = await Promise.all([getQuoterServices(), getQuotingVars()]);
      for (const item of serviceItems) {
        const svc = services.find((s) => s.slug === item.service_slug);
        if (!svc || svc.has_calculator === false) {
          throw new Error("El servicio cotizado ya no está disponible");
        }
        const values = item.answers ?? {};
        const errors = quoteAnswerErrors(svc, values);
        if (errors.length) throw new Error(errors[0]);
        const quote = computeQuote(svc, values, item.quantity, vars);
        normalizedItems.push({
          ...item,
          name: `Servicio: ${svc.name}`,
          quantity: quote.quantity,
          price_cop: quote.requires_approval ? 0 : Math.max(0, Math.round(quote.unit_price_cop)),
        });
      }
    }

    if (!normalizedItems.length) {
      throw new Error("No hay artículos válidos para guardar en la cotización");
    }

    const total = normalizedItems.reduce((sum, i) => sum + i.price_cop * i.quantity, 0);
    const { data: row, error } = await sb
      .from("saved_quotes")
      .insert({ items: normalizedItems, total_price: total } as never)
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { ok: true as const, id: (row as { id: string }).id, total_price: total };
  });

/** Lee una cotización guardada por su id (enlace público). */
export const getSavedQuote = createServerFn({ method: "GET" })
  .validator((data: unknown) => z.object({ id: z.string().uuid() }).parse(data))
  .handler(async ({ data }): Promise<SavedQuote | null> => {
    // La lectura ocurre solo en el servidor y exige el id exacto del enlace:
    // el navegador no puede listar ni recorrer las cotizaciones guardadas.
    const { supabaseAdmin: sb } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await sb
      .from("saved_quotes")
      .select("id, items, total_price, created_at")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return null;
    const raw = row as { id: string; items: unknown; total_price: number; created_at: string };
    const items = Array.isArray(raw.items)
      ? raw.items.flatMap((i) => {
          const parsed = itemSchema.safeParse(i);
          return parsed.success ? [parsed.data] : [];
        })
      : [];
    return {
      id: raw.id,
      items,
      total_price: Number(raw.total_price) || 0,
      created_at: raw.created_at,
    };
  });
