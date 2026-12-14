import { parseVariants, type ProductVariant } from "./product-variants";

type CartProduct = { name: string; price_cop: number; active: boolean; variants: unknown };

/**
 * Resuelve nombre y precio de una línea del carrito.
 * Nunca cobra un pedido parcial ni el precio del producto padre en lugar de
 * una variante retirada: el cliente debe corregir su carrito.
 */
export function resolveCartLine(
  product: CartProduct | undefined,
  variantId: string | null | undefined,
): { product_name: string; unit_price_cop: number; variant: ProductVariant | null } {
  if (!product) {
    throw new Error("Un producto de tu carrito ya no existe. Quítalo para continuar.");
  }
  if (!product.active) {
    throw new Error(`"${product.name}" ya no está disponible. Quítalo del carrito para continuar.`);
  }
  if (!variantId) {
    return { product_name: product.name, unit_price_cop: product.price_cop, variant: null };
  }
  const variant = parseVariants(product.variants).find((v) => v.id === variantId && v.is_active);
  if (!variant) {
    throw new Error(
      `La opción elegida de "${product.name}" ya no está disponible. Quítala del carrito y elige otra.`,
    );
  }
  return {
    product_name: `${product.name} — ${variant.name}`,
    unit_price_cop: variant.price_cop ?? product.price_cop,
    variant,
  };
}
