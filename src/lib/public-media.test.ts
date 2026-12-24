import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPublicMediaUrl, normalizePublicMediaPath, sanitizeMediaFilename } from "./public-media";

const downloadMock = vi.hoisted(() => vi.fn());
const storageFromMock = vi.hoisted(() => vi.fn(() => ({ download: downloadMock })));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { storage: { from: storageFromMock } },
}));

describe("public-media", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("permite únicamente buckets y prefijos públicos y bloquea qr/, quote-files y traversal", () => {
    expect(normalizePublicMediaPath("product-images", "abc-foto.jpg")).toEqual({
      bucket: "product-images",
      path: "abc-foto.jpg",
    });
    expect(normalizePublicMediaPath("product-images", "marcas/abc-logo.png")).toEqual({
      bucket: "product-images",
      path: "marcas/abc-logo.png",
    });
    expect(normalizePublicMediaPath("site-media", "hero/abc-slide.mp4")).toEqual({
      bucket: "site-media",
      path: "hero/abc-slide.mp4",
    });
    expect(normalizePublicMediaPath("site-media", "stats/abc-stat.webp")).toEqual({
      bucket: "site-media",
      path: "stats/abc-stat.webp",
    });
    expect(normalizePublicMediaPath("site-media", "content/logo-abc.png")).toEqual({
      bucket: "site-media",
      path: "content/logo-abc.png",
    });

    // Bloqueados
    expect(normalizePublicMediaPath("quote-files", "archivo.stl")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "qr/metodo.png")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "QR/metodo.png")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "other/secret.png")).toBeNull();
    expect(normalizePublicMediaPath("product-images", "qr/metodo.png")).toBeNull();
    expect(normalizePublicMediaPath("product-images", "../qr/metodo.png")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "hero/%2e%2e/qr/metodo.png")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "hero\\..\\qr\\x.png")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "hero/%E0%A4%A")).toBeNull();
    expect(normalizePublicMediaPath("site-media", "/hero/x.png")).toBeNull();
  });

  it("construye URLs relativas seguras y sanea nombres de archivo", () => {
    expect(sanitizeMediaFilename("../../mi foto!!.png")).toBe("mi_foto__.png");
    expect(buildPublicMediaUrl("site-media", "hero/foto 1.png")).toBe(
      "/api/public/media/site-media/hero/foto%201.png",
    );
  });

  it("servePublicMedia rechaza rutas no permitidas sin consultar almacenamiento", async () => {
    const { servePublicMedia } = await import("./public-media.server");
    const res = await servePublicMedia("site-media", "qr/test.png");
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it("servePublicMedia sirve imágenes inline con caché inmutable, SVG aislado y binarios como adjunto", async () => {
    const { servePublicMedia } = await import("./public-media.server");

    downloadMock.mockResolvedValueOnce({ data: new Blob(["img"], { type: "image/webp" }), error: null });
    const imgRes = await servePublicMedia("product-images", "foto.webp");
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("Content-Type")).toBe("image/webp");
    expect(imgRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(imgRes.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

    downloadMock.mockResolvedValueOnce({ data: new Blob(["<svg/>"], { type: "image/svg+xml" }), error: null });
    const svgRes = await servePublicMedia("site-media", "content/logo.svg");
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("Content-Security-Policy")).toContain("sandbox");

    downloadMock.mockResolvedValueOnce({ data: new Blob(["stl"], { type: "model/stl" }), error: null });
    const binRes = await servePublicMedia("product-images", "pieza.stl");
    expect(binRes.status).toBe(200);
    expect(binRes.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(binRes.headers.get("Content-Disposition")).toBe("attachment");
  });
});
