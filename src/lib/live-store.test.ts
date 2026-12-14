import { describe, expect, it } from "vitest";
import { DEFAULT_LIVE_STATE, resolveLiveState } from "./live-store";
import { resolveKiaraImageUrl } from "./kiara-image";
import { mergeGreetingMessages } from "@/hooks/use-kiara-chat";
import { createMessage } from "@/lib/kiara-chat";

describe("live state resolution from site_content", () => {
  it("defaults to offline with safe Instagram fallback when site_content is empty", () => {
    expect(resolveLiveState(null)).toEqual(DEFAULT_LIVE_STATE);
    expect(resolveLiveState({})).toEqual(DEFAULT_LIVE_STATE);
  });

  it("activates live state when live_is_active === 'true' and reads platform + url", () => {
    expect(
      resolveLiveState({
        live_is_active: "true",
        live_platform: "YouTube",
        live_url: "https://youtube.com/@willdesign3d/live",
      }),
    ).toEqual({
      isLive: true,
      platform: "YouTube",
      url: "https://youtube.com/@willdesign3d/live",
    });
  });

  it("rejects non-http URLs and unknown platforms safely", () => {
    expect(
      resolveLiveState({
        live_is_active: "true",
        live_platform: "Twitch",
        live_url: "javascript:alert(1)",
      }),
    ).toEqual({
      isLive: true,
      platform: "Instagram",
      url: DEFAULT_LIVE_STATE.url,
    });
  });
});

describe("Kiara photo master hierarchy", () => {
  it("prioritizes kiara_image_url over about_kiara_image_url and local fallback", () => {
    expect(
      resolveKiaraImageUrl(
        {
          kiara_image_url: "https://cdn.example.com/kiara-panel.webp",
          about_kiara_image_url: "https://cdn.example.com/kiara-about.webp",
        },
        "/fallback.png",
      ),
    ).toBe("https://cdn.example.com/kiara-panel.webp");
  });

  it("falls back to about_kiara_image_url and then local asset", () => {
    expect(
      resolveKiaraImageUrl(
        {
          kiara_image_url: "   ",
          about_kiara_image_url: "https://cdn.example.com/kiara-about.webp",
        },
        "/fallback.png",
      ),
    ).toBe("https://cdn.example.com/kiara-about.webp");

    expect(resolveKiaraImageUrl({}, "/fallback.png")).toBe("/fallback.png");
  });
});

describe("Kiara chat greeting memory preservation", () => {
  it("updates initial assistant greeting when user has not sent messages yet", () => {
    const initial = [createMessage("assistant", "Hola inicial", "initial-greeting")];
    const updated = mergeGreetingMessages(initial, "¡Estamos EN VIVO en TikTok!");
    expect(updated).toHaveLength(1);
    expect(updated[0]?.content).toBe("¡Estamos EN VIVO en TikTok!");
  });

  it("preserves full conversation when user already started chatting", () => {
    const conversation = [
      createMessage("assistant", "Hola inicial", "initial-greeting"),
      createMessage("user", "¿Cuánto cuesta imprimir 100g en PLA?", "u1"),
      createMessage("assistant", "Te calculo ahora mismo.", "a1"),
    ];
    const result = mergeGreetingMessages(conversation, "¡Nuevo saludo!");
    expect(result).toBe(conversation);
    expect(result).toHaveLength(3);
    expect(result[1]?.content).toBe("¿Cuánto cuesta imprimir 100g en PLA?");
  });
});
