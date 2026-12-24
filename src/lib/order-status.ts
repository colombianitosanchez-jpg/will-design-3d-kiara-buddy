export type OrderStatus = "pendiente" | "empacando" | "enviado" | "entregado" | "cancelado";

const progress: OrderStatus[] = ["pendiente", "empacando", "enviado", "entregado"];

/** Repeated submissions are no-ops; terminal orders cannot go backwards. */
export function canTransitionOrderStatus(previous: string, next: OrderStatus): boolean {
  if (previous === next) return true;
  if (previous === "cancelado" || previous === "entregado") return false;
  const index = progress.indexOf(previous as OrderStatus);
  if (index < 0) return false;
  return next === "cancelado" || progress.indexOf(next) > index;
}