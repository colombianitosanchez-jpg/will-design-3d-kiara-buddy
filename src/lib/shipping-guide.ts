import { z } from "zod";

/** An identifier is not a free-form customer message. */
export const shippingGuideSchema = z.string().trim().max(60)
  .regex(/^(?:|(?=[A-Za-z0-9._/#-]*[0-9])[A-Za-z0-9]+(?:[._/#-][A-Za-z0-9]+)*)$/, "Ingresa solo el número o código de guía, sin espacios, enlaces ni mensajes.")
  .optional().default("");

/** Only the owner may supply text-bearing guide codes in business messages. */
export function authorizeShippingGuide(role: string, guide: string): string {
  const parsed = shippingGuideSchema.parse(guide);
  if (role !== "super_admin" && parsed && !/^[0-9]{4,40}$/.test(parsed)) {
    throw new Error("Los empleados pueden indicar guías numéricas de 4 a 40 dígitos. Un Super Admin debe registrar los códigos alfanuméricos.");
  }
  return parsed;
}