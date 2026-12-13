import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTACT_BLOCKS_ORDER,
  getSocialPlacementSummary,
  parseContactBlocksOrder,
  parseContactChannels,
  parseSocialLinks,
  resolveFooterSocialLinks,
  resolveHeaderSocialLinks,
  resolvePrimaryWhatsappChannel,
  resolveSiteSocialLinks,
  serializeContactBlocksOrder,
  serializeContactChannels,
  serializeHeaderSocialConfig,
  serializeSocialLinks,
} from "./contact-config";

describe("contact-config", () => {
  it("parseContactBlocksOrder devuelve orden por defecto y repara datos corruptos o parciales", () => {
    expect(parseContactBlocksOrder(null)).toEqual(DEFAULT_CONTACT_BLOCKS_ORDER);
    expect(parseContactBlocksOrder("")).toEqual(DEFAULT_CONTACT_BLOCKS_ORDER);
    expect(parseContactBlocksOrder("no-es-json{")).toEqual(DEFAULT_CONTACT_BLOCKS_ORDER);
    expect(parseContactBlocksOrder('{"not":"array"}')).toEqual(DEFAULT_CONTACT_BLOCKS_ORDER);

    expect(parseContactBlocksOrder('["mapa","redes","mapa","desconocido"]')).toEqual([
      "mapa",
      "redes",
      "canales",
      "formulario",
    ]);

    const serialized = serializeContactBlocksOrder(["formulario", "mapa", "formulario"] as never);
    expect(JSON.parse(serialized)).toEqual(["formulario", "mapa", "canales", "redes"]);
  });

  it("parseContactChannels recurre a campos legados cuando raw está vacío o inválido", () => {
    const legacy = {
      contact_whatsapp: "573156724474",
      contact_whatsapp_display: "+57 315 672 4474",
      contact_email: "hola@willdesign3d.co",
    };

    const fromNull = parseContactChannels(null, legacy);
    expect(fromNull).toEqual([
      {
        id: "legacy-whatsapp",
        type: "whatsapp",
        label: "WhatsApp",
        value: "573156724474",
        displayValue: "+57 315 672 4474",
        isPrimaryOrder: true,
      },
      {
        id: "legacy-email",
        type: "email",
        label: "Correo",
        value: "hola@willdesign3d.co",
        displayValue: "hola@willdesign3d.co",
      },
    ]);

    expect(parseContactChannels("corrupto", legacy)).toHaveLength(2);
    expect(parseContactChannels("[]", legacy)).toHaveLength(2);
  });

  it("parseContactChannels y serializeContactChannels conservan múltiples canales y canal principal", () => {
    const json = serializeContactChannels([
      {
        id: "wa-ventas",
        type: "whatsapp",
        label: "WhatsApp Ventas",
        value: "573001112233",
        displayValue: "+57 300 111 2233",
        isPrimaryOrder: false,
      },
      {
        id: "wa-taller",
        type: "whatsapp",
        label: "WhatsApp Taller",
        value: "573156724474",
        displayValue: "+57 315 672 4474",
        isPrimaryOrder: true,
      },
      {
        id: "tel-fijo",
        type: "phone",
        label: "Teléfono Fijo",
        value: "+576012345678",
        displayValue: "(601) 234 5678",
      },
      {
        id: "empty-invalid",
        type: "email",
        label: "Vacío",
        value: "   ",
      },
    ]);

    const parsed = parseContactChannels(json);
    expect(parsed).toHaveLength(3);
    expect(parsed[1]?.isPrimaryOrder).toBe(true);
    expect(resolvePrimaryWhatsappChannel(parsed, "573000000000")).toEqual({
      number: "573156724474",
      display: "+57 315 672 4474",
    });
  });

  it("parseSocialLinks usa fallback legado de Instagram y soporta redes múltiples en JSON", () => {
    const legacy = {
      contact_instagram_url: "https://www.instagram.com/will_design2020/",
      contact_instagram_handle: "@will_design2020",
    };

    expect(parseSocialLinks(undefined, legacy)).toEqual([
      {
        id: "legacy-instagram",
        platform: "instagram",
        label: "@will_design2020",
        url: "https://www.instagram.com/will_design2020/",
      },
    ]);

    const json = serializeSocialLinks([
      { id: "ig", platform: "instagram", label: "@will_design2020", url: "https://instagram.com/will_design2020" },
      { id: "tt", platform: "tiktok", label: "TikTok Taller", url: "tiktok.com/@willdesign3d" },
      { id: "bad", platform: "youtube", label: "Sin URL", url: "" },
    ]);

    const parsed = parseSocialLinks(json, legacy);
    expect(parsed).toEqual([
      {
        id: "ig",
        platform: "instagram",
        label: "@will_design2020",
        url: "https://instagram.com/will_design2020",
      },
      {
        id: "tt",
        platform: "tiktok",
        label: "TikTok Taller",
        url: "https://tiktok.com/@willdesign3d",
      },
    ]);
  });

  it("el modo borrador del panel conserva filas nuevas sin completar y el sitio público las oculta", () => {
    const raw = JSON.stringify([
      { id: "main", type: "whatsapp", label: "WhatsApp", value: "573156724474", displayValue: "+57 315 672 4474", isPrimaryOrder: true },
      { id: "nuevo", type: "whatsapp", label: "WhatsApp Taller ", value: "", displayValue: "", isPrimaryOrder: false },
    ]);

    const draft = parseContactChannels(raw, null, { draft: true });
    expect(draft.map((c) => c.id)).toEqual(["main", "nuevo"]);
    expect(draft[1]).toMatchObject({ label: "WhatsApp Taller ", value: "", displayValue: "" });

    const publicChannels = parseContactChannels(raw);
    expect(publicChannels.map((c) => c.id)).toEqual(["main"]);
    expect(resolvePrimaryWhatsappChannel(draft, "")).toEqual({
      number: "573156724474",
      display: "+57 315 672 4474",
    });
  });

  it("una red social recién agregada sigue en el panel y no se publica hasta tener dirección", () => {
    const raw = JSON.stringify([
      { id: "ig", platform: "instagram", label: "@will_design2020", url: "https://instagram.com/will_design2020" },
      { id: "nueva", platform: "tiktok", label: "@willdesign3d", url: "https://" },
      { id: "vacia", platform: "youtube", label: "", url: "" },
    ]);

    expect(parseSocialLinks(raw, null, { draft: true }).map((s) => s.id)).toEqual(["ig", "nueva", "vacia"]);
    expect(parseSocialLinks(raw).map((s) => s.id)).toEqual(["ig"]);
  });

  it("resolveSiteSocialLinks prioriza contact_social_links, acepta social_links y recurre a Instagram legado", () => {
    const dynamic = serializeSocialLinks([
      { id: "ig", platform: "instagram", label: "@will_design2020", url: "https://instagram.com/will_design2020" },
      { id: "tt", platform: "tiktok", label: "TikTok", url: "https://tiktok.com/@willdesign3d" },
      { id: "yt", platform: "youtube", label: "YouTube", url: "https://youtube.com/@willdesign3d" },
      { id: "fb", platform: "facebook", label: "Facebook", url: "https://facebook.com/willdesign3d" },
    ]);

    expect(
      resolveSiteSocialLinks({
        contact_social_links: dynamic,
        social_links: JSON.stringify([
          { id: "old", platform: "x", label: "X", url: "https://x.com/old" },
        ]),
      }).map((s) => s.id),
    ).toEqual(["ig", "tt", "yt", "fb"]);

    expect(
      resolveSiteSocialLinks({
        social_links: JSON.stringify([
          { id: "fb", platform: "facebook", label: "Facebook", url: "https://facebook.com/willdesign3d" },
        ]),
      }).map((s) => s.id),
    ).toEqual(["fb"]);

    expect(
      resolveSiteSocialLinks({
        contact_instagram_url: "https://www.instagram.com/will_design2020/",
        contact_instagram_handle: "@will_design2020",
      }),
    ).toEqual([
      {
        id: "legacy-instagram",
        platform: "instagram",
        label: "@will_design2020",
        url: "https://www.instagram.com/will_design2020/",
      },
    ]);
  });

  it("resolveHeaderSocialLinks y resolveFooterSocialLinks permiten visibilidad independiente y orden sin límite de 3", () => {
    const contact_social_links = serializeSocialLinks([
      { id: "ig", platform: "instagram", label: "IG", url: "https://instagram.com/a" },
      { id: "fb", platform: "facebook", label: "FB", url: "https://facebook.com/b" },
      { id: "tt", platform: "tiktok", label: "TT", url: "https://tiktok.com/@c" },
      { id: "yt", platform: "youtube", label: "YT", url: "https://youtube.com/@d" },
    ]);

    // Sin header_social_config mantiene compatibilidad de hasta 3 arriba y todas en el pie
    expect(resolveHeaderSocialLinks({ contact_social_links }).map((s) => s.id)).toEqual([
      "ig",
      "fb",
      "tt",
    ]);
    expect(resolveFooterSocialLinks({ contact_social_links }).map((s) => s.id)).toEqual([
      "ig",
      "fb",
      "tt",
      "yt",
    ]);

    // Con header_social_config: YT solo arriba, FB solo en pie, IG y TT en ambos, orden reordenado
    const header_social_config = serializeHeaderSocialConfig({
      customized: true,
      headerOrder: ["yt", "ig", "tt", "fb"],
      rules: {
        ig: { id: "ig", showInHeader: true, showInFooter: true },
        fb: { id: "fb", showInHeader: false, showInFooter: true },
        tt: { id: "tt", showInHeader: true, showInFooter: true },
        yt: { id: "yt", showInHeader: true, showInFooter: false },
      },
    });

    const content = { contact_social_links, header_social_config };
    expect(resolveHeaderSocialLinks(content).map((s) => s.id)).toEqual(["yt", "ig", "tt"]);
    expect(resolveFooterSocialLinks(content).map((s) => s.id)).toEqual(["ig", "fb", "tt"]);
    expect(getSocialPlacementSummary("ig", 0, content)).toBe("both");
    expect(getSocialPlacementSummary("fb", 1, content)).toBe("footer_only");
    expect(getSocialPlacementSummary("yt", 3, content)).toBe("header_only");

    // Si todas se activan arriba, no hay límite fijo de 3
    const allHeader = serializeHeaderSocialConfig({
      customized: true,
      headerOrder: ["ig", "fb", "tt", "yt"],
      rules: {
        ig: { id: "ig", showInHeader: true, showInFooter: true },
        fb: { id: "fb", showInHeader: true, showInFooter: true },
        tt: { id: "tt", showInHeader: true, showInFooter: true },
        yt: { id: "yt", showInHeader: true, showInFooter: true },
      },
    });
    expect(resolveHeaderSocialLinks({ contact_social_links, header_social_config: allHeader }).map((s) => s.id)).toEqual([
      "ig",
      "fb",
      "tt",
      "yt",
    ]);
  });
});
