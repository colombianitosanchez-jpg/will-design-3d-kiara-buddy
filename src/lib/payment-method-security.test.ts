import { beforeEach, describe, expect, it, vi } from "vitest";
import { paymentMethodUpsertSchema } from "./payment-config";

const state = vi.hoisted(() => ({
  role: "super_admin", active: true,
  oldQr: "https://backend.example/storage/v1/object/sign/site-media/qr/old.png?token=old",
}));
const update = vi.hoisted(() => vi.fn());
const remove = vi.hoisted(() => vi.fn());
const rotate = vi.hoisted(() => vi.fn());
const deleteRow = vi.hoisted(() => vi.fn());
const notifyStatus = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => {
  const chain = { middleware: () => chain, validator: () => chain, handler: (...args: Array<(input: unknown) => unknown>) => {
    const fn = args[1] ?? args[0]!;
    return Object.assign(fn, { __executeServer: fn });
  } };
  return chain;
} }));
// Resolve the compiler's provider module directly, without a deployed RPC registry.
vi.mock("@tanstack/react-start/ssr-rpc", () => ({ createSsrRpc: (id: string) => async (input: unknown) => {
  const meta = JSON.parse(Buffer.from(id, "base64url").toString()) as { file: string; export: string };
  const provider = await import(`${process.cwd()}${meta.file}`);
  return provider[meta.export](input);
} }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/payment-qr.server", () => ({ rotatePaymentQr: rotate, removePaymentQr: remove }));
vi.mock("@/lib/notifications.server", () => ({ updateOrderStatusAndNotify: notifyStatus }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: () => ({
    select: () => ({ eq: () => ({ single: async () => ({ data: { qr_image_url: state.oldQr }, error: null }) }) }),
    update: (value: unknown) => { update(value); return { eq: async () => ({ error: null }) }; },
    delete: () => { deleteRow(); return { eq: async () => ({ error: null }) }; },
  }),
} }));
const context = {
  userId: "user-id",
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: state.role, is_active: state.active } }) }) }) }) },
};
type Action = (input: { data: unknown; context: typeof context }) => Promise<unknown>;
const id = "11111111-1111-4111-8111-111111111111";

describe("payment method access revocation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", "https://backend.example");
    state.role = "super_admin";
    state.active = true;
    rotate.mockResolvedValue("https://backend.example/storage/v1/object/sign/site-media/qr/new.png?token=short");
    remove.mockResolvedValue(undefined);
  });
  it("disabling rotates the stored QR and revokes the previously issued URL", async () => {
    const { togglePaymentMethod } = await import("./payment-methods.functions");
    await (togglePaymentMethod as unknown as Action)({ data: { id, is_active: false }, context });
    expect(rotate).toHaveBeenCalledWith(state.oldQr);
    expect(update).toHaveBeenCalledWith({ is_active: false, qr_image_url: expect.stringContaining("qr/new.png") });
    expect(remove).toHaveBeenCalledWith(state.oldQr);
  });
  it("saving a disabled method also retires its old bearer URL", async () => {
    const { savePaymentMethod } = await import("./payment-methods.functions");
    const data = paymentMethodUpsertSchema.parse({ id, name: "Nequi", type: "manual_transfer", qr_image_url: state.oldQr, is_active: false });
    await (savePaymentMethod as unknown as Action)({ data, context });
    expect(rotate).toHaveBeenCalledWith(state.oldQr);
    expect(remove).toHaveBeenCalledWith(state.oldQr);
  });
  it("deleting removes the object so legacy signed URLs no longer resolve", async () => {
    const { deletePaymentMethod } = await import("./payment-methods.functions");
    await (deletePaymentMethod as unknown as Action)({ data: { id }, context });
    expect(remove).toHaveBeenCalledWith(state.oldQr, id);
    expect(deleteRow).toHaveBeenCalledOnce();
  });
  it("employees cannot change payment methods or remove QR objects", async () => {
    const { togglePaymentMethod } = await import("./payment-methods.functions");
    state.role = "empleado";
    await expect((togglePaymentMethod as unknown as Action)({ data: { id, is_active: false }, context })).rejects.toThrow(/Super Admin/);
    expect(update).not.toHaveBeenCalled();
    expect(rotate).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
  it("employees cannot inject text-bearing guides into automatic messages", async () => {
    const { updateOrderStatusAdmin } = await import("./notifications.functions");
    state.role = "empleado";
    await expect((updateOrderStatusAdmin as unknown as Action)({ data: { order_id: id, status: "enviado", guia: "PagueAqui123" }, context })).rejects.toThrow(/Super Admin/);
    expect(notifyStatus).not.toHaveBeenCalled();
  });
  it("employees retain numeric guides and ordinary order status changes", async () => {
    const { updateOrderStatusAdmin } = await import("./notifications.functions");
    state.role = "empleado";
    notifyStatus.mockResolvedValue({ ok: true, whatsappDispatched: false });
    await (updateOrderStatusAdmin as unknown as Action)({ data: { order_id: id, status: "enviado", guia: "1234567890" }, context });
    expect(notifyStatus).toHaveBeenCalledWith({ orderId: id, status: "enviado", guia: "1234567890" });
  });
});