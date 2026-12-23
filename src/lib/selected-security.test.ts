import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ role: "super_admin", active: true }));
const mocks = vi.hoisted(() => ({ from: vi.fn(), storage: vi.fn(), insert: vi.fn(), download: vi.fn(), header: vi.fn(), quote: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => {
  const chain = { middleware: () => chain, validator: () => chain, handler: (...args: Array<(input: unknown) => unknown>) => {
    const fn = args[1] ?? args[0]!;
    return Object.assign(fn, { __executeServer: fn });
  } };
  return chain;
} }));
vi.mock("@tanstack/react-start/ssr-rpc", () => ({ createSsrRpc: (id: string) => async (input: unknown) => {
  const meta = JSON.parse(Buffer.from(id, "base64url").toString()) as { file: string; export: string };
  const provider = await import(`${process.cwd()}${meta.file}`);
  return provider[meta.export](input);
} }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from, storage: { from: mocks.storage } } }));
vi.mock("@/lib/rate-limit.server", () => ({ assertRateLimitFromRequest: vi.fn() }));
vi.mock("@/lib/telegram.server", () => ({ notifyTelegramNewQuote: vi.fn() }));
vi.mock("@/lib/quoter.server", () => ({ getQuoterServices: async () => [{ id: "service", name: "FDM", has_calculator: true }], getQuotingVars: async () => ({}) }));
vi.mock("@/lib/quoter-core", () => ({ quoteAnswerErrors: () => [], computeQuote: mocks.quote }));

const context = {
  userId: "user-id",
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: state.role, is_active: state.active }, error: null }) }) }) }) },
};
type Action = (input: { context: typeof context; data?: unknown }) => Promise<unknown>;
const backend = "https://backend.example";
const rawQr = `${backend}/storage/v1/object/sign/site-media/qr/test.png?token=legacy`;
const quoteInput = { customer_name: "Cliente", customer_email: "cliente@example.com", customer_phone: "", service_id: null, service_name: "Solicitud manual", quantity: 3, answers: [], estimated_total_cop: 999999, design_state: "", size_label: "", length_cm: null, width_cm: null, height_cm: null, material: "", finish: "", notes: "", file_name: null, file_path: null };

describe("selected security boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", backend);
    state.role = "super_admin";
    state.active = true;
    mocks.insert.mockReturnValue({ select: () => ({ single: async () => ({ data: { id: "quote-id" }, error: null }) }) });
    mocks.from.mockReturnValue({ insert: mocks.insert });
    mocks.storage.mockReturnValue({ download: mocks.download, getPublicUrl: (path: string) => ({ data: { publicUrl: `${backend}/storage/v1/object/public/site-media/${path}` } }) });
    mocks.download.mockResolvedValue({ data: new Blob(["qr"], { type: "image/png" }), error: null });
    mocks.quote.mockReturnValue({ quantity: 3, answers: [], total_cop: 84000 });
  });

  it.each(["listKnowledgeBase", "saveKnowledgeBaseItem", "toggleKnowledgeBaseItem", "deleteKnowledgeBaseItem"])("blocks employee calls to %s before privileged data access", async (name) => {
    state.role = "empleado";
    const actions = await import("./knowledge-base.functions");
    await expect((actions[name as keyof typeof actions] as unknown as Action)({ context, data: { id: "document-id" } })).rejects.toThrow(/administradora activa/);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("blocks employee access to notification records before reading the queue", async () => {
    state.role = "empleado";
    const { getNotificationAdminData } = await import("./notifications.functions");
    await expect((getNotificationAdminData as unknown as Action)({ context })).rejects.toThrow(/Super Admin/);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each([{ service_id: null }, { service_id: "service" }])("does not store a caller-supplied price without service values (%j)", async (overrides) => {
    const { createQuoteRequest } = await import("./quotes.functions");
    await (createQuoteRequest as unknown as Action)({ context, data: { ...quoteInput, ...overrides } });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ estimated_total_cop: 0, quantity: 3 }));
    expect(mocks.quote).not.toHaveBeenCalled();
  });

  it("stores only the recalculated price for a calculator request", async () => {
    const { createQuoteRequest } = await import("./quotes.functions");
    await (createQuoteRequest as unknown as Action)({ context, data: { ...quoteInput, service_id: "service", values: { gramos: "100" } } });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ estimated_total_cop: 84000, service_name: "FDM" }));
  });

  it.each([{ role: "empleado", active: true }, { role: "super_admin", active: false }])("rechecks access on every private QR preview (%j)", async (access) => {
    Object.assign(state, access);
    const { getAdminPaymentQr } = await import("./payment-methods.functions");
    await expect((getAdminPaymentQr as unknown as Action)({ context, data: { url: rawQr } })).rejects.toThrow(/Super Admin/);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("returns image bytes rather than a reusable signed URL to an active administrator", async () => {
    const { getAdminPaymentQr } = await import("./payment-methods.functions");
    expect(await (getAdminPaymentQr as unknown as Action)({ context, data: { url: rawQr } })).toEqual({ preview: "data:image/png;base64,cXI=" });
    expect(mocks.download).toHaveBeenCalledWith("qr/test.png");
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  });

  it("removes legacy bearer tokens from the admin method list", async () => {
    mocks.from.mockReturnValue({ select: () => ({ order: async () => ({ data: [{ id: "method", credentials: {}, config: {}, qr_image_url: rawQr }], error: null }) }) });
    const { listAdminPaymentMethods } = await import("./payment-methods.functions");
    const result = await (listAdminPaymentMethods as unknown as Action)({ context });
    expect(result).toEqual([expect.objectContaining({ qr_image_url: `${backend}/storage/v1/object/public/site-media/qr/test.png` })]);
    expect(JSON.stringify(result)).not.toContain("token=");
  });

  it("rejects external storage URLs without fetching them", async () => {
    const { getAdminPaymentQr } = await import("./payment-methods.functions");
    await expect((getAdminPaymentQr as unknown as Action)({ context, data: { url: "https://other.example/qr.png" } })).rejects.toThrow(/cargar el QR/);
    expect(mocks.download).not.toHaveBeenCalled();
  });
});