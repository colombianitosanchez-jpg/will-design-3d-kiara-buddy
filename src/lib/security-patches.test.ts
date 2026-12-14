import { describe, expect, it } from "vitest";
import { applyDefensiveHeaders, isTokenSensitivePath } from "./security-headers";
import { isOptionalSafePublicHttpsUrl, isSafePublicHttpsUrl } from "./outbound-url";
import { safeSecretEqual } from "./secret-compare.server";

describe("security-headers", () => {
  it("aplica HSTS, nosniff, Permissions-Policy y CSP compatible sin romper Cache-Control previo", () => {
    const original = new Response("ok", {
      status: 200,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
    const res = applyDefensiveHeaders(original, "https://willdesign3d.com/api/public/payment-qr/123");

    expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "upgrade-insecure-requests; object-src 'none'; base-uri 'self'",
    );
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store, max-age=0");
  });

  it("fuerza Referrer-Policy: no-referrer en rutas con tokens sensibles y no-cache en /panel", () => {
    expect(isTokenSensitivePath("/pedido/abc-123")).toBe(true);
    expect(isTokenSensitivePath("/reset-password")).toBe(true);
    expect(isTokenSensitivePath("/tienda")).toBe(false);

    const orderRes = applyDefensiveHeaders(new Response("ok"), "https://willdesign3d.com/pedido/uuid");
    expect(orderRes.headers.get("Referrer-Policy")).toBe("no-referrer");

    const authRes = applyDefensiveHeaders(new Response("ok"), "https://willdesign3d.com/reset-password");
    expect(authRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(authRes.headers.get("Cache-Control")).toBe("private, no-store, max-age=0");

    const panelRes = applyDefensiveHeaders(new Response("ok"), "https://willdesign3d.com/panel/notificaciones");
    expect(panelRes.headers.get("Cache-Control")).toBe("no-cache");
  });
});

describe("outbound-url", () => {
  it("acepta únicamente URLs HTTPS públicas y bloquea HTTP o destinos internos", () => {
    expect(isSafePublicHttpsUrl("https://graph.facebook.com/v20.0/123/messages")).toBe(true);
    expect(isSafePublicHttpsUrl("http://graph.facebook.com/v20.0/123/messages")).toBe(false);
    expect(isSafePublicHttpsUrl("https://localhost/webhook")).toBe(false);
    expect(isSafePublicHttpsUrl("https://127.0.0.1/webhook")).toBe(false);
    expect(isSafePublicHttpsUrl("https://169.254.169.254/latest")).toBe(false);
    expect(isSafePublicHttpsUrl("https://api.internal/send")).toBe(false);
    expect(isSafePublicHttpsUrl("https://user:pass@example.com/hook")).toBe(false);
    expect(isSafePublicHttpsUrl("https://example.com:8443/hook")).toBe(false);

    expect(isOptionalSafePublicHttpsUrl("")).toBe(true);
    expect(isOptionalSafePublicHttpsUrl("   ")).toBe(true);
    expect(isOptionalSafePublicHttpsUrl("http://insecure.example.com")).toBe(false);
  });
});

describe("secret-compare", () => {
  it("valida secretos en tiempo constante sin fallar por longitudes distintas", () => {
    expect(safeSecretEqual("super-secret-value", "super-secret-value")).toBe(true);
    expect(safeSecretEqual("super-secret-value", "super-secret-valuX")).toBe(false);
    expect(safeSecretEqual("super-secret-value", "short")).toBe(false);
    expect(safeSecretEqual("", "")).toBe(false);
  });
});
