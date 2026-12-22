import { describe, expect, it } from "vitest";
import {
  DEFAULT_CATALOG_BOT_LLM_PREFS,
  orderProvidersForCatalogBot,
  parseCatalogBotLlmPrefs,
} from "./catalog-bot-llm";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

describe("catalog-bot-llm", () => {
  it("parseCatalogBotLlmPrefs devuelve defaults seguros ante null, vacío o JSON corrupto", () => {
    expect(parseCatalogBotLlmPrefs(null)).toEqual(DEFAULT_CATALOG_BOT_LLM_PREFS);
    expect(parseCatalogBotLlmPrefs("")).toEqual(DEFAULT_CATALOG_BOT_LLM_PREFS);
    expect(parseCatalogBotLlmPrefs("{malformed")).toEqual(DEFAULT_CATALOG_BOT_LLM_PREFS);
    expect(parseCatalogBotLlmPrefs("[]")).toEqual(DEFAULT_CATALOG_BOT_LLM_PREFS);
  });

  it("parseCatalogBotLlmPrefs filtra UUIDs inválidos y duplicados conservando useKiaraOrder", () => {
    const parsed = parseCatalogBotLlmPrefs(
      JSON.stringify({
        useKiaraOrder: false,
        providerOrder: [UUID_2, "no-es-uuid", UUID_2, `  ${UUID_1}  `, 42],
      }),
    );
    expect(parsed).toEqual({
      useKiaraOrder: false,
      providerOrder: [UUID_2, UUID_1],
    });
  });

  it("parseCatalogBotLlmPrefs usa true por defecto si useKiaraOrder no es explícitamente false", () => {
    expect(parseCatalogBotLlmPrefs(JSON.stringify({ providerOrder: [UUID_1] })).useKiaraOrder).toBe(true);
  });

  it("orderProvidersForCatalogBot respeta el orden de Kiara cuando useKiaraOrder=true o lista vacía", () => {
    const list = [{ id: UUID_1 }, { id: UUID_2 }, { id: UUID_3 }];
    expect(orderProvidersForCatalogBot(list, { useKiaraOrder: true, providerOrder: [UUID_3, UUID_1] })).toEqual(list);
    expect(orderProvidersForCatalogBot(list, { useKiaraOrder: false, providerOrder: [] })).toEqual(list);
  });

  it("orderProvidersForCatalogBot reordena solo para el bot, ignora IDs borrados y deja los nuevos al final", () => {
    const list = [{ id: UUID_1 }, { id: UUID_2 }, { id: UUID_3 }];
    const deleted = "99999999-9999-4999-8999-999999999999";
    const result = orderProvidersForCatalogBot(list, {
      useKiaraOrder: false,
      providerOrder: [deleted, UUID_3, UUID_1],
    });
    expect(result.map((p) => p.id)).toEqual([UUID_3, UUID_1, UUID_2]);
  });
});
