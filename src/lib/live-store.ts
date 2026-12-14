export type LivePlatform = "Instagram" | "YouTube" | "TikTok";

export type LiveState = {
  isLive: boolean;
  platform: LivePlatform;
  url: string;
};

export const LIVE_CONTENT_KEYS = {
  isActive: "live_is_active",
  platform: "live_platform",
  url: "live_url",
} as const;

export const DEFAULT_LIVE_STATE: LiveState = {
  isLive: false,
  platform: "Instagram",
  url: "https://www.instagram.com/will_design2020/",
};

const VALID_PLATFORMS: readonly LivePlatform[] = ["Instagram", "YouTube", "TikTok"];

export function normalizeLivePlatform(raw?: string | null): LivePlatform {
  const trimmed = raw?.trim();
  if (trimmed && VALID_PLATFORMS.includes(trimmed as LivePlatform)) {
    return trimmed as LivePlatform;
  }
  return DEFAULT_LIVE_STATE.platform;
}

export function sanitizeLiveUrl(raw?: string | null): string {
  const trimmed = raw?.trim() || "";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_LIVE_STATE.url;
}

export function resolveLiveState(content?: Record<string, string> | null): LiveState {
  const activeRaw = content?.[LIVE_CONTENT_KEYS.isActive]?.trim().toLowerCase() ?? "";
  return {
    isLive: activeRaw === "true" || activeRaw === "1" || activeRaw === "on",
    platform: normalizeLivePlatform(content?.[LIVE_CONTENT_KEYS.platform]),
    url: sanitizeLiveUrl(content?.[LIVE_CONTENT_KEYS.url]),
  };
}
