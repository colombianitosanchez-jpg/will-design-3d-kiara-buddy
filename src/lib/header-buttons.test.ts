import { describe, expect, it } from "vitest";
import {
  DEFAULT_HEADER_ACTION_BUTTONS,
  parseHeaderActionButtons,
  serializeHeaderActionButtons,
} from "./header-buttons";

describe("header-buttons", () => {
  it("devuelve los botones predeterminados cuando está vacío o corrupto", () => {
    expect(parseHeaderActionButtons(undefined).map((b) => b.id)).toEqual([
      "header_share",
      "header_cart",
      "header_whatsapp",
    ]);
    expect(parseHeaderActionButtons("").map((b) => b.id)).toEqual(
      DEFAULT_HEADER_ACTION_BUTTONS.map((b) => b.id),
    );
    expect(parseHeaderActionButtons("{no-json").map((b) => b.id)).toEqual(
      DEFAULT_HEADER_ACTION_BUTTONS.map((b) => b.id),
    );
  });

  it("conserva botones personalizados con fondo animado, ícono propio, color y visibilidad", () => {
    const serialized = serializeHeaderActionButtons([
      {
        id: "header_cart",
        kind: "cart",
        visible: false,
        display_style: "circle",
        label: "Carrito",
        appearance_mode: "theme",
        icon_preset: "cart",
      },
      {
        id: "btn_promo",
        kind: "url",
        visible: true,
        display_style: "pill",
        label: "Promo 3D",
        action_value: "/cotizador",
        appearance_mode: "custom",
        custom_hex: "#10b981",
        text_color: "#ffffff",
        shade: 35,
        media_url: "https://cdn.example.com/spark.webp",
        media_fit: "cover",
        icon_url: "https://cdn.example.com/icon.json",
        icon_position: "left",
        icon_shape: "hexagon",
      },
    ]);

    const parsed = parseHeaderActionButtons(serialized);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.visible).toBe(false);
    expect(parsed[1]).toMatchObject({
      id: "btn_promo",
      kind: "url",
      visible: true,
      display_style: "pill",
      label: "Promo 3D",
      appearance_mode: "custom",
      custom_hex: "#10b981",
      shade: 35,
      media_url: "https://cdn.example.com/spark.webp",
      icon_url: "https://cdn.example.com/icon.json",
      icon_shape: "hexagon",
    });
  });

  it("respeta lista vacía intencional cuando el usuario elimina todos los botones", () => {
    expect(parseHeaderActionButtons("[]")).toEqual([]);
  });
});
