import type { ProductButton } from "@/lib/product-buttons";
import type { ProductVariant } from "@/lib/product-variants";
import { firstStaticShareImage } from "./share-image";
import { DEFAULT_SITE_URL } from "./site-url";

export type ShareProduct = {
  slug?: string | null;
  image_url?: string | null;
  images?: string[] | null;
  custom_buttons?: ProductButton[] | null;
  variants?: ProductVariant[] | null;
};

/**
 * Foto de la tarjeta de WhatsApp de un producto:
 * 1) foto del botón realmente usado (propio de la variante, o del padre si la variante hereda),
 * 2) portada ★ de la variante, 3) portada ★ del producto.
 */
export function resolveProductShareImage(product: ShareProduct, variantIndex: number | null, buttonIndex: number | null): string {
  const variant = variantIndex != null ? product.variants?.[variantIndex] ?? null : null;
  const buttons = variant?.custom_buttons ?? product.custom_buttons ?? [];
  const btn = buttonIndex != null ? buttons[buttonIndex] : undefined;
  const candidates: (string | null | undefined)[] = [
    btn?.whatsapp_image_url,
    variant?.image_url,
    ...(variant?.images ?? []),
    product.image_url,
    ...(product.images ?? []),
  ];
  if (variantIndex == null && product.variants) {
    for (const v of product.variants) {
      candidates.push(v.image_url, ...(v.images ?? []));
    }
  }
  return firstStaticShareImage(candidates);
}

export function productShareUrl(slug: string, variantIndex: number | null, buttonIndex: number | null, origin?: string): string {
  // Crawlers cannot access editor previews: outgoing WhatsApp URLs use the public site.
  const base = origin || DEFAULT_SITE_URL;
  const suffix = [variantIndex != null ? `--v${variantIndex + 1}` : "", buttonIndex != null ? `--b${buttonIndex + 1}` : ""].join("");
  return `${base}/t/${slug}${suffix}`;
}

/** Enlace corto con foto para un botón; vacío si no hay ninguna foto (mensaje limpio). */
export function productShareLink(product: ShareProduct, variantId: string | null | undefined, buttonId: string, origin?: string): string {
  if (!product.slug) return "";
  const vIdx = variantId ? (product.variants ?? []).findIndex((v) => v.id === variantId) : -1;
  const variantIndex = vIdx >= 0 ? vIdx : null;
  const variant = variantIndex != null ? product.variants?.[variantIndex] ?? null : null;
  const buttons = variant?.custom_buttons ?? product.custom_buttons ?? [];
  const bIdx = buttons.findIndex((b) => b.id === buttonId);
  const buttonIndex = bIdx >= 0 ? bIdx : null;
  if (!resolveProductShareImage(product, variantIndex, buttonIndex)) return "";
  return productShareUrl(product.slug, variantIndex, buttonIndex, origin);
}
