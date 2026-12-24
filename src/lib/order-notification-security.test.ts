import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ from: vi.fn(), notify: vi.fn(), fetch: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock("@/lib/telegram.server", () => ({ notifyTelegramStatusChange: mocks.notify }));
import { retryNotificationQueueRow, updateOrderStatusAndNotify } from "./notifications.server";

function query(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit", "update", "insert"]) chain[method] = vi.fn(() => chain);
  chain["single"] = vi.fn(async () => result);
  chain["maybeSingle"] = vi.fn(async () => result);
  return chain;
}
describe("order notification security", () => {
  beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", mocks.fetch); });
  it("repeated status requests do not write or notify", async () => {
    mocks.from.mockReturnValue(query({ data: { status: "enviado" }, error: null }));
    expect(await updateOrderStatusAndNotify({ orderId: "order", status: "enviado" }))
      .toEqual({ ok: true, whatsappDispatched: false });
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("backward requests fail without sending misleading updates", async () => {
    mocks.from.mockReturnValue(query({ data: { status: "entregado" }, error: null }));
    await expect(updateOrderStatusAndNotify({ orderId: "order", status: "enviado" })).rejects.toThrow(/retroceder/);
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it("a concurrent status change cannot be overwritten", async () => {
    const write = query({ data: null, error: null });
    mocks.from.mockReturnValueOnce(query({ data: { status: "empacando" }, error: null })).mockReturnValueOnce(write);
    await expect(updateOrderStatusAndNotify({ orderId: "order", status: "enviado" })).rejects.toThrow(/actualizar/);
    expect(write["eq"]).toHaveBeenCalledWith("status", "empacando");
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it("a sent notification cannot be resent by retry", async () => {
    mocks.from.mockImplementation((table: string) => query({ data: table === "notifications_queue"
      ? { id: "queue", customer_phone: "3001234567", message: "notice", status: "sent" }
      : { whatsapp_api_url: "https://example.com/send" }, error: null }));
    expect(await retryNotificationQueueRow("queue")).toEqual({ ok: true, status: "sent" });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("does not dispatch when another worker already claimed the pending row", async () => {
    mocks.from
      .mockReturnValueOnce(query({ data: { status: "empacando" }, error: null }))
      .mockReturnValueOnce(query({ data: { id: "order", status: "enviado", customer_phone: "3001234567" }, error: null }))
      .mockReturnValueOnce(query({ data: { is_enabled: true, events: { enviado: true }, whatsapp_api_url: "https://example.com/send", working_days: [0,1,2,3,4,5,6], work_start_hour: 0, work_end_hour: 24 }, error: null }))
      .mockReturnValueOnce(query({ data: { id: "queue", status: "pending" }, error: null }))
      .mockReturnValueOnce(query({ data: null, error: null }))
      .mockReturnValueOnce(query({ data: null, error: null }));
    expect(await updateOrderStatusAndNotify({ orderId: "order", status: "enviado" })).toEqual({ ok: true, whatsappDispatched: false });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});