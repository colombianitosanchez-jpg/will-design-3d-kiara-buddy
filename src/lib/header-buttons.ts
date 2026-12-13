import type { ButtonIconShape } from "@/lib/product-buttons";

export type HeaderActionButtonKind =
  | "share"
  | "cart"
  | "whatsapp"
  | "cotizador"
  | "page"
  | "url";

export type HeaderActionButtonStyle = "circle" | "pill";

export type HeaderActionButtonIconPreset =
  | "auto"
  | "share"
  | "cart"
  | "whatsapp"
  | "calculator"
  | "phone"
  | "shopping-bag"
  | "sparkles"
  | "link"
  | "mail"
  | "map-pin"
  | "none";

export type HeaderActionButton = {
  id: string;
  kind: HeaderActionButtonKind;
  visible: boolean;
  display_style: HeaderActionButtonStyle;
  label: string;
  action_value?: string;
  whatsapp_mode?: "primary" | "custom";
  whatsapp_message?: string;
  whatsapp_image_url?: string;
  appearance_mode?: "theme" | "custom";
  custom_hex?: string;
  text_color?: string;
  shade?: number;
  media_url?: string;
  media_fit?: "cover" | "contain" | "fill";
  icon_preset?: HeaderActionButtonIconPreset;
  icon_url?: string;
  icon_position?: "left" | "right" | "none";
  icon_shape?: ButtonIconShape;
};

export const HEADER_ACTION_KIND_LABELS: Record<HeaderActionButtonKind, string> = {
  share: "Compartir página actual",
  cart: "Carrito de compras (con contador)",
  whatsapp: "Chat de WhatsApp",
  cotizador: "Cotizador 3D",
  page: "Página oficial del sitio",
  url: "Enlace personalizado o URL externa",
};

export const HEADER_ICON_PRESET_LABELS: Record<HeaderActionButtonIconPreset, string> = {
  auto: "Automático según función",
  share: "Compartir",
  cart: "Carrito",
  whatsapp: "WhatsApp / Mensaje",
  calculator: "Calculadora / Cotizador",
  phone: "Teléfono",
  "shopping-bag": "Bolsa de tienda",
  sparkles: "Destello / Destacado",
  link: "Enlace externo",
  mail: "Correo",
  "map-pin": "Ubicación / Mapa",
  none: "Sin ícono",
};

export const DEFAULT_HEADER_ACTION_BUTTONS: HeaderActionButton[] = [
  {
    id: "header_share",
    kind: "share",
    visible: true,
    display_style: "circle",
    label: "Compartir",
    appearance_mode: "theme",
    icon_preset: "share",
  },
  {
    id: "header_cart",
    kind: "cart",
    visible: true,
    display_style: "circle",
    label: "Carrito",
    appearance_mode: "theme",
    icon_preset: "cart",
  },
  {
    id: "header_whatsapp",
    kind: "whatsapp",
    visible: true,
    display_style: "pill",
    label: "WhatsApp",
    whatsapp_mode: "primary",
    appearance_mode: "theme",
    icon_preset: "whatsapp",
    icon_position: "left",
  },
];

const VALID_KINDS = new Set<HeaderActionButtonKind>([
  "share",
  "cart",
  "whatsapp",
  "cotizador",
  "page",
  "url",
]);

const VALID_PRESETS = new Set<HeaderActionButtonIconPreset>([
  "auto",
  "share",
  "cart",
  "whatsapp",
  "calculator",
  "phone",
  "shopping-bag",
  "sparkles",
  "link",
  "mail",
  "map-pin",
  "none",
]);

export function parseHeaderActionButtons(raw?: string | null): HeaderActionButton[] {
  if (!raw || typeof raw !== "string" || !raw.trim()) {
    return DEFAULT_HEADER_ACTION_BUTTONS.map((b) => ({ ...b }));
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return DEFAULT_HEADER_ACTION_BUTTONS.map((b) => ({ ...b }));
    }
    const result: HeaderActionButton[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < parsed.length; i++) {
      const entry = parsed[i];
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const rawId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `header_btn_${i + 1}`;
      if (seen.has(rawId)) continue;
      seen.add(rawId);

      const kindRaw = typeof obj.kind === "string" ? obj.kind.trim() : "";
      const kind: HeaderActionButtonKind = VALID_KINDS.has(kindRaw as HeaderActionButtonKind)
        ? (kindRaw as HeaderActionButtonKind)
        : "url";

      const display_style: HeaderActionButtonStyle =
        obj.display_style === "circle" || obj.display_style === "pill"
          ? obj.display_style
          : kind === "share" || kind === "cart"
            ? "circle"
            : "pill";

      const labelRaw = typeof obj.label === "string" ? obj.label : "";
      const defaultLabel =
        kind === "share"
          ? "Compartir"
          : kind === "cart"
            ? "Carrito"
            : kind === "whatsapp"
              ? "WhatsApp"
              : kind === "cotizador"
                ? "Cotizar"
                : "Ver más";

      const iconPresetRaw = typeof obj.icon_preset === "string" ? obj.icon_preset : "auto";
      const icon_preset: HeaderActionButtonIconPreset = VALID_PRESETS.has(
        iconPresetRaw as HeaderActionButtonIconPreset,
      )
        ? (iconPresetRaw as HeaderActionButtonIconPreset)
        : "auto";

      const whatsapp_mode: "primary" | "custom" | undefined =
        kind === "whatsapp"
          ? obj.whatsapp_mode === "custom"
            ? "custom"
            : "primary"
          : undefined;

      const appearance_mode: "theme" | "custom" =
        obj.appearance_mode === "custom" ? "custom" : "theme";

      const media_fit: "cover" | "contain" | "fill" =
        obj.media_fit === "contain" || obj.media_fit === "fill" ? obj.media_fit : "cover";

      const icon_position: "left" | "right" | "none" =
        obj.icon_position === "right" || obj.icon_position === "none" ? obj.icon_position : "left";

      const shade =
        typeof obj.shade === "number" && !Number.isNaN(obj.shade)
          ? Math.max(0, Math.min(100, obj.shade))
          : undefined;

      result.push({
        id: rawId,
        kind,
        visible: obj.visible !== false,
        display_style,
        label: labelRaw || defaultLabel,
        ...(typeof obj.action_value === "string" ? { action_value: obj.action_value } : {}),
        ...(whatsapp_mode ? { whatsapp_mode } : {}),
        ...(typeof obj.whatsapp_message === "string"
          ? { whatsapp_message: obj.whatsapp_message }
          : {}),
        ...(typeof obj.whatsapp_image_url === "string"
          ? { whatsapp_image_url: obj.whatsapp_image_url }
          : {}),
        appearance_mode,
        ...(typeof obj.custom_hex === "string" && obj.custom_hex.trim()
          ? { custom_hex: obj.custom_hex.trim() }
          : {}),
        ...(typeof obj.text_color === "string" && obj.text_color.trim()
          ? { text_color: obj.text_color.trim() }
          : {}),
        ...(shade !== undefined ? { shade } : {}),
        ...(typeof obj.media_url === "string" && obj.media_url.trim()
          ? { media_url: obj.media_url.trim() }
          : {}),
        media_fit,
        icon_preset,
        ...(typeof obj.icon_url === "string" && obj.icon_url.trim()
          ? { icon_url: obj.icon_url.trim() }
          : {}),
        icon_position,
        ...(typeof obj.icon_shape === "string"
          ? { icon_shape: obj.icon_shape as ButtonIconShape }
          : {}),
      });
    }
    return result;
  } catch {
    return DEFAULT_HEADER_ACTION_BUTTONS.map((b) => ({ ...b }));
  }
}

export function serializeHeaderActionButtons(buttons: HeaderActionButton[]): string {
  return JSON.stringify(buttons);
}
