/**
 * Dirección pública por defecto del sitio. En hosting propio se define con la
 * variable de compilación VITE_SITE_URL (p. ej. https://willdesign3d.com);
 * el dominio configurado en el panel (site_canonical_domain) sigue teniendo prioridad.
 */
const LOVABLE_DEFAULT_SITE_URL = "https://will-design-3d.lovable.app";

export function normalizeSiteUrl(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  if (!value) return "";
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

export const DEFAULT_SITE_URL: string =
  normalizeSiteUrl(import.meta.env?.["VITE_SITE_URL"]) || LOVABLE_DEFAULT_SITE_URL;
