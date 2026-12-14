import kiaraAsset from "@/assets/kiara.asset.json";

export function getFallbackKiaraAssetUrl(): string {
  return kiaraAsset.url.startsWith("/__l5e/") ? "" : kiaraAsset.url;
}

/**
 * Jerarquía unificada para la foto maestra de Kiara:
 * 1. kiara_image_url (Panel Kiara)
 * 2. about_kiara_image_url (Panel Contenido / Nosotros)
 * 3. Asset estático local de respaldo
 */
export function resolveKiaraImageUrl(
  content?: Record<string, string> | null,
  fallbackUrl: string = getFallbackKiaraAssetUrl(),
): string {
  return (
    content?.kiara_image_url?.trim() ||
    content?.about_kiara_image_url?.trim() ||
    fallbackUrl
  );
}
