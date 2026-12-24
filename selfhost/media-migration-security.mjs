/** Only explicit media columns can authorize a storage copy, never customer notes. */
export const MEDIA_COLUMNS = {
  brands: ["logo_url"], categories: ["image_url"], hero_carousel: ["image_url", "media_url"],
  products: ["image_url", "images", "variants"], site_content: ["value"],
  site_services: ["image_url", "media_url"],
};
const MEDIA_BUCKETS = new Set(["product-images", "site-media"]);

export function validateMediaSource(rawUrl, sourceOrigin) {
  try {
    const url = new URL(rawUrl);
    const source = new URL(sourceOrigin);
    if (source.protocol !== "https:" || !/^[a-z0-9-]+\.supabase\.co$/.test(source.hostname)
      || source.username || source.password || source.port || source.pathname !== "/"
      || source.search || source.hash) return null;
    if (url.origin !== source.origin || url.username || url.password || url.hash) return null;
    const match = url.pathname.match(/^\/storage\/v1\/object\/(?:sign|public)\/([^/]+)\/(.+)$/);
    if (!match || !MEDIA_BUCKETS.has(match[1])) return null;
    const path = decodeURIComponent(match[2]);
    if (path.length > 1024 || path.includes("\\") || /[\x00-\x1f\x7f%]/.test(path)
      || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
    // The payment QR bucket shares site-media but is never a public site asset.
    if (match[1] === "site-media" && path.startsWith("qr/")) return null;
    return { bucket: match[1], path };
  } catch { return null; }
}

export async function readBoundedMedia(response, maximum = 50 * 1024 * 1024) {
  const type = (response.headers.get("content-type") ?? "").split(";")[0].toLowerCase();
  if (!/^(?:image\/(?:png|jpeg|webp|gif|avif)|video\/(?:mp4|webm))$/.test(type)) {
    throw new Error("Tipo de archivo no permitido");
  }
  if (Number(response.headers.get("content-length")) > maximum || !response.body) {
    throw new Error("Archivo demasiado grande o vacío");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new Error("Archivo demasiado grande");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return new Blob(chunks, { type });
}