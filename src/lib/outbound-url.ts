const INTERNAL_HOST_SUFFIX =
  /(^|\.)(localhost|local|internal|lan|home|corp|intranet|arpa|localdomain)$/;

/**
 * Valida URLs salientes configurables desde el panel (webhooks/APIs externas):
 * exige HTTPS público sin credenciales incrustadas ni IPs literales/privadas (anti-SSRF).
 */
export function isSafePublicHttpsUrl(raw: string | null | undefined): boolean {
  const value = (raw ?? "").trim();
  if (!value) return false;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host.includes(".") || host.includes(":")) return false;
  if (/^\d+(\.\d+){3}$/.test(host)) return false;
  if (INTERNAL_HOST_SUFFIX.test(host)) return false;

  return true;
}

export function isOptionalSafePublicHttpsUrl(raw: string | null | undefined): boolean {
  const value = (raw ?? "").trim();
  if (!value) return true;
  return isSafePublicHttpsUrl(value);
}
