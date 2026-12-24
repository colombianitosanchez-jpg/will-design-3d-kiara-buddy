export const ALLOWED_PUBLIC_MEDIA_BUCKETS = ["product-images", "site-media"] as const;
export type PublicMediaBucket = (typeof ALLOWED_PUBLIC_MEDIA_BUCKETS)[number];

/**
 * Prefijos públicos permitidos dentro de `site-media`.
 * Los QR de pago (`qr/`) y cualquier otro prefijo privado quedan bloqueados.
 */
export const SITE_MEDIA_ALLOWED_PREFIXES = ["stats/", "hero/", "content/"] as const;

export function isPublicMediaBucket(value: string): value is PublicMediaBucket {
  return (ALLOWED_PUBLIC_MEDIA_BUCKETS as readonly string[]).includes(value);
}

export function sanitizeMediaFilename(name: string): string {
  const baseName = name.split(/[\\/]/).pop() ?? "";
  const cleaned = baseName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, ".");
  const trimmed = cleaned.replace(/^[._-]+/, "").slice(0, 120);
  return trimmed || "archivo";
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Valida y normaliza una ruta de medios públicos para evitar recorrido de rutas
 * o acceso accidental a archivos privados (`qr/`, `quote-files`).
 */
export function normalizePublicMediaPath(
  bucket: string,
  rawPath: string,
): { bucket: PublicMediaBucket; path: string } | null {
  if (!isPublicMediaBucket(bucket)) return null;
  let decoded = "";
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  const normalized = decoded.trim();
  if (!normalized || normalized.startsWith("/") || normalized.includes("\\") || hasControlChars(normalized)) {
    return null;
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) return null;
  const cleanPath = segments.join("/");
  if (cleanPath.toLowerCase().startsWith("qr/")) return null;

  if (bucket === "site-media") {
    const allowedPrefix = SITE_MEDIA_ALLOWED_PREFIXES.some((prefix) =>
      cleanPath.startsWith(prefix),
    );
    if (!allowedPrefix) return null;
  }

  return { bucket, path: cleanPath };
}

/** Construye una URL relativa al origen actual para servir medios públicos sin tokens firmados. */
export function buildPublicMediaUrl(bucket: PublicMediaBucket, path: string): string {
  const encoded = path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/api/public/media/${bucket}/${encoded}`;
}
