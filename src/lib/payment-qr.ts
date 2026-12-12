/** Recognize only this backend's QR objects, never arbitrary URLs to fetch. */
export function paymentQrPath(raw: string | null | undefined, backendUrl: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== new URL(backendUrl).origin) return null;
    const match = url.pathname.match(/^\/storage\/v1\/object\/(?:sign|public|authenticated)\/site-media\/(.+)$/);
    const path = match?.[1] ? decodeURIComponent(match[1]) : "";
    if (!path.startsWith("qr/") || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
    return path;
  } catch {
    return null;
  }
}

export function publicPaymentQrUrl(id: string, raw: string | null | undefined, backendUrl: string, siteUrl: string): string | null {
  if (!raw) return null;
  return paymentQrPath(raw, backendUrl)
    ? `${siteUrl.replace(/\/+$/, "")}/api/public/payment-qr/${id}`
    : raw;
}