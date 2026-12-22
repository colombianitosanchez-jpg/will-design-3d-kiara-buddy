import { describe, expect, it } from "vitest";
import {
  applyQuickBuyButtons,
  createQuickCartButton,
  createQuickWhatsappButton,
  getQuickBuyButtonState,
  getQuickBuyRemovalImpact,
  isCustomizedQuickBuyButton,
  parseProductButtons,
  summarizeQuickBuyBulkPlan,
  validateProductButtons,
  type ProductButton,
} from "./product-buttons";

function makeCustomLinkButton(id = "custom-1"): ProductButton {
  return {
    id,
    text: "Ver ficha PDF",
    variant: "secondary",
    width: "auto",
    position: "left",
    action_type: "link",
    action_value: "https://example.com/ficha.pdf",
    whatsapp_message: "",
    show_on_card: true,
  };
}

function makeOrderRequestButton(id = "order-1"): ProductButton {
  return {
    id,
    text: "Solicitar cotización",
    variant: "outline",
    width: "auto",
    position: "left",
    action_type: "order_request",
    action_value: "",
    whatsapp_message: "",
    show_on_card: true,
  };
}

describe("quick-buy buttons presets", () => {
  it("preserves accessible label through parseProductButtons and validates cleanly", () => {
    const wa = createQuickWhatsappButton();
    const cart = createQuickCartButton();

    expect(wa.text).toBe("Comprar");
    expect(wa.label).toBe("Comprar por WhatsApp");
    expect(wa.action_type).toBe("whatsapp");
    expect(wa.capture_order).toBe(true);
    expect(wa.show_on_card).toBe(true);

    expect(cart.text).toBe("🛒");
    expect(cart.label).toBe("Añadir al carrito");
    expect(cart.action_type).toBe("add_to_cart");
    expect(cart.show_on_card).toBe(true);

    expect(validateProductButtons([wa, cart])).toBeNull();

    const parsed = parseProductButtons([wa, cart]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].label).toBe("Comprar por WhatsApp");
    expect(parsed[0].capture_order).toBe(true);
    expect(parsed[1].label).toBe("Añadir al carrito");
  });

  it("adds missing quick-buy buttons without removing or reordering other custom buttons", () => {
    const existing = [makeCustomLinkButton(), makeOrderRequestButton()];
    const res = applyQuickBuyButtons(
      existing,
      { whatsapp: true, cart: true },
      { mode: "merge" },
    );

    expect(res.addedWhatsapp).toBe(true);
    expect(res.addedCart).toBe(true);
    expect(res.buttons).toHaveLength(4);
    expect(res.buttons[0].id).toBe("custom-1");
    expect(res.buttons[1].id).toBe("order-1");
    expect(res.buttons[2].action_type).toBe("whatsapp");
    expect(res.buttons[3].action_type).toBe("add_to_cart");
  });

  it("never duplicates existing whatsapp or add_to_cart buttons", () => {
    const existingWa: ProductButton = {
      ...createQuickWhatsappButton(),
      id: "my-wa",
      text: "Hablar con asesor",
      whatsapp_message: "Hola especial",
      capture_order: true,
    };
    const res = applyQuickBuyButtons(
      [existingWa],
      { whatsapp: true, cart: true },
      { mode: "merge" },
    );

    expect(res.addedWhatsapp).toBe(false);
    expect(res.addedCart).toBe(true);
    expect(res.buttons).toHaveLength(2);
    expect(res.buttons[0].id).toBe("my-wa");
    expect(res.buttons[0].text).toBe("Hablar con asesor");
    expect(res.buttons[0].whatsapp_message).toBe("Hola especial");
    expect(getQuickBuyButtonState(res.buttons).hasWhatsapp).toBe(true);
    expect(getQuickBuyButtonState(res.buttons).hasCart).toBe(true);
  });

  it("skips adding add_to_cart on quote_only products", () => {
    const res = applyQuickBuyButtons(
      [],
      { whatsapp: true, cart: true },
      { quoteOnly: true, mode: "merge" },
    );

    expect(res.addedWhatsapp).toBe(true);
    expect(res.addedCart).toBe(false);
    expect(res.skippedQuoteOnlyCart).toBe(true);
    expect(res.buttons).toHaveLength(1);
    expect(res.buttons[0].action_type).toBe("whatsapp");
  });

  it("sync mode removes only toggled-off quick-buy action while keeping other buttons intact", () => {
    const existing = [
      makeCustomLinkButton(),
      createQuickWhatsappButton(),
      createQuickCartButton(),
      makeOrderRequestButton(),
    ];

    const res = applyQuickBuyButtons(
      existing,
      { whatsapp: false, cart: true },
      { mode: "sync" },
    );

    expect(res.removedWhatsapp).toBe(true);
    expect(res.removedCart).toBe(false);
    expect(res.buttons.map((b) => b.action_type)).toEqual([
      "link",
      "add_to_cart",
      "order_request",
    ]);
  });

  it("summarizes bulk updates accurately including skipped quote_only products", () => {
    const plan = summarizeQuickBuyBulkPlan(
      [
        { id: "p1", name: "Sin botones", custom_buttons: [], quote_only: false },
        {
          id: "p2",
          name: "Ya tiene WA",
          custom_buttons: [createQuickWhatsappButton(), makeCustomLinkButton()],
          quote_only: false,
        },
        {
          id: "p3",
          name: "Ya tiene ambos",
          custom_buttons: [createQuickWhatsappButton(), createQuickCartButton()],
          quote_only: false,
        },
        {
          id: "p4",
          name: "Solo cotización",
          custom_buttons: [],
          quote_only: true,
        },
      ],
      { whatsapp: true, cart: true },
    );

    expect(plan.totalTargeted).toBe(4);
    expect(plan.willAddWhatsapp).toBe(2);
    expect(plan.willAddCart).toBe(2);
    expect(plan.unchanged).toBe(1);
    expect(plan.skippedQuoteOnlyCart).toBe(1);
    expect(plan.updates.map((u) => u.id)).toEqual(["p1", "p2", "p4"]);
    expect(plan.updates.find((u) => u.id === "p2")?.nextButtons).toHaveLength(3);
    expect(plan.updates.find((u) => u.id === "p4")?.nextButtons.map((b) => b.action_type)).toEqual([
      "whatsapp",
    ]);
  });

  it("exige confirmación solo al quitar botones rápidos personalizados o duplicados", () => {
    const stdWa = createQuickWhatsappButton();
    const stdCart = createQuickCartButton();
    expect(isCustomizedQuickBuyButton(stdWa)).toBe(false);
    expect(isCustomizedQuickBuyButton(stdCart)).toBe(false);

    const stdImpact = getQuickBuyRemovalImpact([stdWa, stdCart], {
      whatsapp: false,
      cart: true,
    });
    expect(stdImpact.buttonsToRemove).toHaveLength(1);
    expect(stdImpact.requiresConfirmation).toBe(false);

    const customWa: ProductButton = {
      ...createQuickWhatsappButton(),
      text: "Hablar con asesor",
      whatsapp_message: "Hola personalizado",
    };
    expect(isCustomizedQuickBuyButton(customWa)).toBe(true);
    const customImpact = getQuickBuyRemovalImpact([customWa, stdCart], {
      whatsapp: false,
      cart: true,
    });
    expect(customImpact.customizedToRemove).toHaveLength(1);
    expect(customImpact.requiresConfirmation).toBe(true);

    const dupImpact = getQuickBuyRemovalImpact(
      [createQuickWhatsappButton(), createQuickWhatsappButton()],
      { whatsapp: false, cart: false },
    );
    expect(dupImpact.buttonsToRemove).toHaveLength(2);
    expect(dupImpact.requiresConfirmation).toBe(true);
  });
});
