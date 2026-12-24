import { supabase } from "@/integrations/supabase/client";
import {
  buildPublicMediaUrl,
  isPublicMediaBucket,
  normalizePublicMediaPath,
  sanitizeMediaFilename,
  type PublicMediaBucket,
} from "@/lib/public-media";

export type UploadPublicMediaOptions = {
  bucket: PublicMediaBucket;
  /** Prefijo opcional dentro del bucket (ej. `stats`, `hero`, `content/logo`, `marcas`). */
  prefix?: string;
  cacheControl?: string;
  contentType?: string;
};

/**
 * Sube un archivo público al bucket indicado y devuelve una URL estable `/api/public/media/...`
 * sin crear enlaces firmados de larga duración. No afecta URLs antiguas ya guardadas en BD.
 */
export async function uploadPublicMedia(
  file: File,
  options: UploadPublicMediaOptions,
): Promise<string> {
  if (!isPublicMediaBucket(options.bucket)) {
    throw new Error("Contenedor de medios no permitido para subida pública.");
  }

  const safeName = sanitizeMediaFilename(file.name);
  const cleanPrefix = (options.prefix ?? "").trim().replace(/^\/+|\/+$/g, "");
  const isInlineKeyPrefix = cleanPrefix.includes("/") || options.bucket === "site-media";
  const filePart = `${crypto.randomUUID()}-${safeName}`;
  const candidatePath = cleanPrefix
    ? isInlineKeyPrefix && options.prefix?.endsWith("-")
      ? `${cleanPrefix}${filePart}`
      : `${cleanPrefix}/${filePart}`
    : filePart;

  const target = normalizePublicMediaPath(options.bucket, candidatePath);
  if (!target) {
    throw new Error("Ruta de destino no permitida para medios públicos.");
  }

  const up = await supabase.storage.from(target.bucket).upload(target.path, file, {
    cacheControl: options.cacheControl ?? "3600",
    upsert: false,
    ...(options.contentType ? { contentType: options.contentType } : {}),
  });
  if (up.error) throw up.error;

  return buildPublicMediaUrl(target.bucket, target.path);
}
