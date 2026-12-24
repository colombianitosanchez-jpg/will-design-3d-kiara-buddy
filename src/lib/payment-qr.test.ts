import { beforeEach, describe, expect, it, vi } from "vitest";
import { paymentQrPath, publicPaymentQrUrl } from "./payment-qr";

const state = vi.hoisted(() => ({ active: true, exists: true, shared: false }));
const backend = "https://storage.example.com";
const raw = `${backend}/storage/v1/object/sign/site-media/qr/code.png?token=old`;
const mocks = vi.hoisted(() => ({
  download: vi.fn(), copy: vi.fn(), remove: vi.fn(), getPublicUrl: vi.fn(), update: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({ select: () => {
      let activeOnly = false;
      const query = {
        eq: (key: string, value: unknown) => { if (key === "is_active" && value === true) activeOnly = true; return query; },
        maybeSingle: async () => ({ data: state.exists && (!activeOnly || state.active) ? { qr_image_url: "https://storage.example.com/storage/v1/object/sign/site-media/qr/code.png?token=old" } : null, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ data: state.shared ? [{ id: "other-method", qr_image_url: "https://storage.example.com/storage/v1/object/sign/site-media/qr/code.png?token=old" }] : [], error: null }),
      };
      return query;
    }, update: (value: unknown) => { mocks.update(value); return { in: async () => ({ error: null }) }; } }),
    storage: { from: () => mocks },
  },
}));

describe("revocable payment QR", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", backend);
    state.active = true;
    state.exists = true;
    state.shared = false;
    vi.clearAllMocks();
    mocks.download.mockResolvedValue({ data: new Blob(["qr"], { type: "image/png" }), error: null });
    mocks.copy.mockResolvedValue({ error: null });
    mocks.remove.mockResolvedValue({ error: null });
    mocks.getPublicUrl.mockReturnValue({ data: { publicUrl: `${backend}/storage/v1/object/public/site-media/qr/new.png` } });
  });
  it("extracts only own QR objects and rejects traversal or foreign hosts", () => {
    expect(paymentQrPath(raw, backend)).toBe("qr/code.png");
    for (const url of [raw.replace(backend, "https://evil.example"), raw.replace("qr/code.png", "private/code.png"), raw.replace("qr/code.png", "qr/%2e%2e%2fsecret.png")]) {
      expect(paymentQrPath(url, backend)).toBeNull();
    }
  });
  it("never gives shoppers the stored bearer link", () => {
    expect(publicPaymentQrUrl("method-id", raw, backend, "https://shop.example/")).toBe("https://shop.example/api/public/payment-qr/method-id");
  });
  it("serves active QR images without caching", async () => {
    const { servePaymentQr } = await import("./payment-qr.server");
    const response = await servePaymentQr("method-id");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("qr");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });
  it("an old public link stops working after disabling or deleting", async () => {
    const { servePaymentQr } = await import("./payment-qr.server");
    state.active = false;
    expect((await servePaymentQr("method-id")).status).toBe(404);
    state.active = true;
    state.exists = false;
    expect((await servePaymentQr("method-id")).status).toBe(404);
    expect(mocks.download).not.toHaveBeenCalled();
  });
  it("rotates legacy storage URLs and removes the old object", async () => {
    const { rotatePaymentQr, removePaymentQr } = await import("./payment-qr.server");
    expect(await rotatePaymentQr(raw)).not.toBe(raw);
    expect(mocks.copy).toHaveBeenCalledWith("qr/code.png", expect.stringMatching(/^qr\//));
    expect(mocks.getPublicUrl).toHaveBeenCalledWith(expect.any(String));
    await removePaymentQr(raw);
    expect(mocks.remove).toHaveBeenCalledWith(["qr/code.png"]);
  });
  it("never fetches arbitrary external images through privileged storage", async () => {
    const { rotatePaymentQr, removePaymentQr } = await import("./payment-qr.server");
    const external = "https://external.example/qr.png";
    expect(await rotatePaymentQr(external)).toBe(external);
    await removePaymentQr(external);
    expect(mocks.copy).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("preserves other methods that reused the same image before retiring it", async () => {
    const { removePaymentQr } = await import("./payment-qr.server");
    state.shared = true;
    await removePaymentQr(raw, "disabled-method");
    expect(mocks.update).toHaveBeenCalledWith({ qr_image_url: expect.stringContaining("qr/new.png") });
    expect(mocks.remove).toHaveBeenCalledWith(["qr/code.png"]);
    expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0]!);
  });
  it("strips accumulated UUID prefixes and bounds long filenames on rotation", async () => {
    const { buildRotatedQrPath } = await import("./payment-qr.server");
    const u1 = "11111111-1111-4111-8111-111111111111";
    const u2 = "22222222-2222-4222-8222-222222222222";
    const u3 = "33333333-3333-4333-8333-333333333333";

    const rotatedOnce = buildRotatedQrPath(`qr/${u1}-${u2}-${u3}-nequi.webp`);
    expect(rotatedOnce).toMatch(/^qr\/[0-9a-f-]{36}-nequi\.webp$/i);
    expect(rotatedOnce).not.toContain(u1);
    expect(rotatedOnce).not.toContain(u2);
    expect(rotatedOnce).not.toContain(u3);

    const rotatedTwice = buildRotatedQrPath(rotatedOnce);
    expect(rotatedTwice).toMatch(/^qr\/[0-9a-f-]{36}-nequi\.webp$/i);
    expect(rotatedTwice).not.toBe(rotatedOnce);

    const bareExt = buildRotatedQrPath(`qr/${u1}-.png`);
    expect(bareExt).toMatch(/^qr\/[0-9a-f-]{36}-qr\.png$/i);

    const longName = buildRotatedQrPath(`qr/${u1}-${"a".repeat(200)}.png`);
    const filename = longName.replace(/^qr\/[0-9a-f-]{36}-/i, "");
    expect(filename.endsWith(".png")).toBe(true);
    expect(filename.length).toBe(80);
  });
});