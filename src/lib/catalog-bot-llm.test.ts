import { describe, expect, it } from "vitest";
import {
  DEFAULT_CATALOG_BOT_LLM_PREFS,
  orderProvidersForCatalogBot,
  parseCatalogBotLlmPrefs,
  sortProvidersForCatalogBotDisplay,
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

  it("parseCatalogBotLlmPrefs soporta registros legados sin excludedProviderIds", () => {
    const parsed = parseCatalogBotLlmPrefs(
      JSON.stringify({
        useKiaraOrder: false,
        providerOrder: [UUID_2, UUID_1],
      }),
    );
    expect(parsed).toEqual({
      useKiaraOrder: false,
      providerOrder: [UUID_2, UUID_1],
      excludedProviderIds: [],
    });
  });

  it("parseCatalogBotLlmPrefs filtra UUIDs inválidos y duplicados en providerOrder y excludedProviderIds", () => {
    const parsed = parseCatalogBotLlmPrefs(
      JSON.stringify({
        useKiaraOrder: false,
        providerOrder: [UUID_2, "no-es-uuid", UUID_2, `  ${UUID_1}  `, 42],
        excludedProviderIds: [UUID_3, "invalido", UUID_3, ` ${UUID_1} `],
      }),
    );
    expect(parsed).toEqual({
      useKiaraOrder: false,
      providerOrder: [UUID_2, UUID_1],
      excludedProviderIds: [UUID_3, UUID_1],
    });
  });

  it("parseCatalogBotLlmPrefs usa true por defecto si useKiaraOrder no es explícitamente false", () => {
    expect(parseCatalogBotLlmPrefs(JSON.stringify({ providerOrder: [UUID_1] })).useKiaraOrder).toBe(true);
  });

  it("orderProvidersForCatalogBot respeta exactamente a Kiara cuando useKiaraOrder=true aunque haya excluidos", () => {
    const list = [{ id: UUID_1 }, { id: UUID_2 }, { id: UUID_3 }];
    expect(
      orderProvidersForCatalogBot(list, {
        useKiaraOrder: true,
        providerOrder: [UUID_3, UUID_1],
        excludedProviderIds: [UUID_2],
      }),
    ).toEqual(list);
    expect(
      orderProvidersForCatalogBot(list, {
        useKiaraOrder: false,
        providerOrder: [],
        excludedProviderIds: [],
      }),
    ).toEqual(list);
  });

  it("orderProvidersForCatalogBot reordena, excluye IDs e ignora IDs borrados cuando useKiaraOrder=false", () => {
    const list = [{ id: UUID_1 }, { id: UUID_2 }, { id: UUID_3 }];
    const deleted = "99999999-9999-4999-8999-999999999999";
    const result = orderProvidersForCatalogBot(list, {
      useKiaraOrder: false,
      providerOrder: [deleted, UUID_3, UUID_1],
      excludedProviderIds: [UUID_1, deleted],
    });
    expect(result.map((p) => p.id)).toEqual([UUID_3, UUID_2]);
  });

  it("orderProvidersForCatalogBot devuelve lista vacía si todos los proveedores quedan excluidos", () => {
    const list = [{ id: UUID_1 }, { id: UUID_2 }];
    const result = orderProvidersForCatalogBot(list, {
      useKiaraOrder: false,
      providerOrder: [UUID_2, UUID_1],
      excludedProviderIds: [UUID_1, UUID_2],
    });
    expect(result).toEqual([]);
  });

  it("sortProvidersForCatalogBotDisplay mantiene visibles los proveedores excluidos en el panel", () => {
    const list = [{ id: UUID_1 }, { id: UUID_2 }, { id: UUID_3 }];
    const displayed = sortProvidersForCatalogBotDisplay(list, {
      useKiaraOrder: false,
      providerOrder: [UUID_3, UUID_1],
      excludedProviderIds: [UUID_1, UUID_2, UUID_3],
    });
    expect(displayed.map((p) => p.id)).toEqual([UUID_3, UUID_1, UUID_2]);
  });
});
