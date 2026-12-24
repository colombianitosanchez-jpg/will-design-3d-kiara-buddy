import { normalizePublicMediaPath } from "./public-media";

const INLINE_SAFE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "application/json",
]);

/**
 * Sirve medios públicos desde buckets privados aplicando lista blanca estricta
 * de bucket/prefijo. Nunca expone `qr/` ni `quote-files` ni emite URLs firmadas.
 */
export async function servePublicMedia(bucket: string, rawPath: string): Promise<Response> {
  const baseHeaders = {
    "X-Content-Type-Options": "nosniff",
  };
  const target = normalizePublicMediaPath(bucket, rawPath);
  if (!target) {
    return new Response("No disponible", {
      status: 404,
      headers: { ...baseHeaders, "Cache-Control": "no-store" },
    });
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: file, error } = await supabaseAdmin.storage
    .from(target.bucket)
    .download(target.path);
  if (error || !file) {
    return new Response("No disponible", {
      status: 404,
      headers: { ...baseHeaders, "Cache-Control": "no-store" },
    });
  }

  const rawType = (file.type || "").split(";", 1)[0].trim().toLowerCase();
  const headers: Record<string, string> = {
    ...baseHeaders,
    "Cache-Control": "public, max-age=31536000, immutable",
  };

  if (rawType === "image/svg+xml") {
    headers["Content-Type"] = "image/svg+xml";
    headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  } else if (INLINE_SAFE_TYPES.has(rawType)) {
    headers["Content-Type"] = rawType;
  } else {
    headers["Content-Type"] = "application/octet-stream";
    headers["Content-Disposition"] = "attachment";
  }

  return new Response(file, { status: 200, headers });
}
