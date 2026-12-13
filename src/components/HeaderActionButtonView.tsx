import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Calculator,
  ExternalLink,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Share2,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { DEFAULT_SHARE_TEXT } from "@/components/ShareButton";
import { getIconShapeStyle } from "@/components/UnifiedButton";
import { getContactInfo, waLink } from "@/lib/catalog";
import type {
  HeaderActionButton,
  HeaderActionButtonIconPreset,
} from "@/lib/header-buttons";
import { getActiveTheme } from "@/lib/theme";
import { getHexLuminance } from "@/lib/unifiedButton";
import { useCart } from "@/lib/cart";
import { buildWhatsAppApiUrl } from "@/lib/notification-templates";
import { openExternalUrl } from "@/lib/whatsapp";

type LottieCompType = React.ComponentType<{
  animationData: unknown;
  loop?: boolean;
  className?: string;
}>;

function HeaderLottie({ url, className }: { url: string; className?: string }) {
  const [data, setData] = useState<unknown>(null);
  const [LottieComp, setLottieComp] = useState<LottieCompType | null>(null);

  useEffect(() => {
    if (!url) return;
    let active = true;
    Promise.all([
      fetch(url).then((r) => r.json()),
      import("lottie-react").then((m) => {
        const mod = m as unknown as { default?: LottieCompType; Lottie?: LottieCompType };
        return mod.Lottie || mod.default || null;
      }),
    ])
      .then(([json, Comp]) => {
        if (active) {
          setData(json);
          setLottieComp(() => Comp);
        }
      })
      .catch(() => {
        if (active) {
          setData(null);
          setLottieComp(null);
        }
      });
    return () => {
      active = false;
    };
  }, [url]);

  if (!data || !LottieComp) return null;
  const Comp = LottieComp;
  return <Comp animationData={data} loop={true} className={className} />;
}

function resolvePresetIcon(
  preset: HeaderActionButtonIconPreset | undefined,
  kind: HeaderActionButton["kind"],
): HeaderActionButtonIconPreset {
  if (preset && preset !== "auto") return preset;
  switch (kind) {
    case "share":
      return "share";
    case "cart":
      return "cart";
    case "whatsapp":
      return "whatsapp";
    case "cotizador":
      return "calculator";
    case "page":
    case "url":
    default:
      return "link";
  }
}

function PresetIcon({
  preset,
  kind,
  className,
}: {
  preset: HeaderActionButtonIconPreset | undefined;
  kind: HeaderActionButton["kind"];
  className: string;
}) {
  const effective = resolvePresetIcon(preset, kind);
  switch (effective) {
    case "none":
      return null;
    case "share":
      return <Share2 className={className} aria-hidden="true" />;
    case "cart":
      return <ShoppingCart className={className} aria-hidden="true" />;
    case "whatsapp":
      return <MessageCircle className={className} aria-hidden="true" />;
    case "calculator":
      return <Calculator className={className} aria-hidden="true" />;
    case "phone":
      return <Phone className={className} aria-hidden="true" />;
    case "shopping-bag":
      return <ShoppingBag className={className} aria-hidden="true" />;
    case "sparkles":
      return <Sparkles className={className} aria-hidden="true" />;
    case "mail":
      return <Mail className={className} aria-hidden="true" />;
    case "map-pin":
      return <MapPin className={className} aria-hidden="true" />;
    case "link":
    default:
      return <ExternalLink className={className} aria-hidden="true" />;
  }
}

export function HeaderActionButtonView({
  button,
  content,
  businessName,
  interactive = true,
  hideLabelOnXs = false,
}: {
  button: HeaderActionButton;
  content?: Record<string, string>;
  businessName: string;
  interactive?: boolean;
  hideLabelOnXs?: boolean;
}) {
  const { count: cartCount } = useCart();
  const [mediaFailed, setMediaFailed] = useState(false);

  const activeTheme = getActiveTheme(content);
  const contact = getContactInfo(content);
  const localMediaUrl = button.media_url?.trim() || "";
  const hasLocalMedia = Boolean(localMediaUrl) && !mediaFailed;

  const isCustomAppearance = button.appearance_mode === "custom";
  const isCircle = button.display_style === "circle";

  // Solo los botones tipo pastilla en modo "tema" heredan media/animaciones globales de tema
  // cuando el usuario no ha subido un fondo propio ni activado apariencia personalizada.
  const themeMediaUrl =
    !isCustomAppearance && !isCircle && !localMediaUrl
      ? activeTheme.buttonStyle.mediaUrl?.trim() || ""
      : "";
  const effectiveMediaUrl = hasLocalMedia ? localMediaUrl : themeMediaUrl;
  const effectiveMediaType = hasLocalMedia
    ? /\.(mp4|webm|quicktime|mov)($|\?)/i.test(localMediaUrl)
      ? "video"
      : /\.json($|\?)/i.test(localMediaUrl)
        ? "lottie"
        : "image"
    : (activeTheme.buttonStyle.mediaType ?? "image");

  const effectiveMediaFit = hasLocalMedia
    ? (button.media_fit ?? "cover")
    : (activeTheme.buttonStyle.mediaFit ?? "cover");
  const fitClass =
    effectiveMediaFit === "contain"
      ? "object-contain"
      : effectiveMediaFit === "fill"
        ? "object-fill"
        : "object-cover";

  const hasAnyMedia = Boolean(effectiveMediaUrl) && !mediaFailed;

  const customBg = isCustomAppearance ? button.custom_hex?.trim() || "" : "";
  const hasCustomSurface = isCustomAppearance || hasLocalMedia || Boolean(customBg);

  let resolvedTextColor = "";
  if (button.text_color?.trim()) {
    resolvedTextColor = button.text_color.trim();
  } else if (hasAnyMedia) {
    resolvedTextColor = "#ffffff";
  } else if (customBg && /^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(customBg)) {
    resolvedTextColor = getHexLuminance(customBg) > 0.45 ? "#0f172a" : "#ffffff";
  } else if (customBg) {
    resolvedTextColor = "#ffffff";
  }

  const overlayOpacity =
    typeof button.shade === "number"
      ? Math.max(0, Math.min(100, button.shade))
      : hasAnyMedia
        ? hasLocalMedia
          ? 40
          : (activeTheme.buttonStyle.overlayOpacity ?? 35)
        : 0;

  const themeAnim =
    !isCustomAppearance && activeTheme.buttonStyle.animation !== "none"
      ? `theme-anim-${activeTheme.buttonStyle.animation}`
      : "";

  const shapeClass = isCircle
    ? `relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 ${
        hasCustomSurface
          ? "border border-black/15 shadow-sm"
          : "border border-border bg-background/85 text-foreground/85 hover:bg-muted"
      }`
    : isCustomAppearance || hasLocalMedia
      ? `relative inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-[var(--btn-radius,9999px)] border border-black/15 px-4 py-2 text-sm font-bold shadow-sm transition-transform hover:-translate-y-0.5 active:scale-95 whitespace-nowrap ${
          hideLabelOnXs ? "max-sm:h-9 max-sm:w-9 max-sm:px-0" : ""
        }`
      : `btn-primary unified-theme-btn relative inline-flex min-h-9 shrink-0 items-center justify-center gap-2 px-4 py-2 text-sm whitespace-nowrap ${themeAnim} ${
          hideLabelOnXs ? "max-sm:h-9 max-sm:w-9 max-sm:px-0" : ""
        }`;

  const inlineStyle: React.CSSProperties = {
    ...(customBg
      ? { backgroundColor: customBg }
      : isCustomAppearance && !isCircle && !hasAnyMedia
        ? { backgroundColor: "var(--primary)" }
        : {}),
    ...(resolvedTextColor
      ? { color: resolvedTextColor }
      : isCustomAppearance && !isCircle && !hasAnyMedia
        ? { color: "var(--primary-foreground)" }
        : {}),
  };

  function renderIconElement() {
    const uploadedIcon = button.icon_url?.trim();
    const iconCls = isCircle ? "h-4 w-4 shrink-0" : "h-4 w-4 shrink-0";
    if (uploadedIcon) {
      const iconShape = getIconShapeStyle(button.icon_shape);
      const imgCls = `h-5 w-5 shrink-0 ${iconShape.className}`;
      if (/\.json($|\?)/i.test(uploadedIcon)) {
        return (
          <span className={`${imgCls} overflow-hidden`} style={iconShape.style}>
            <HeaderLottie url={uploadedIcon} className="h-full w-full" />
          </span>
        );
      }
      if (/\.(mp4|webm|quicktime|mov)($|\?)/i.test(uploadedIcon)) {
        return (
          <video
            src={uploadedIcon}
            autoPlay
            loop
            muted
            playsInline
            style={iconShape.style}
            className={imgCls}
          />
        );
      }
      return (
        <img
          src={uploadedIcon}
          alt=""
          width={20}
          height={20}
          loading="eager"
          decoding="async"
          style={iconShape.style}
          className={imgCls}
        />
      );
    }
    return <PresetIcon preset={button.icon_preset} kind={button.kind} className={iconCls} />;
  }

  function renderBackgroundLayer() {
    if (!hasAnyMedia && overlayOpacity <= 0) return null;
    const radiusClass = isCircle ? "rounded-full" : "rounded-[inherit]";
    return (
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-0 overflow-hidden ${radiusClass}`}
      >
        {hasAnyMedia &&
          (effectiveMediaType === "video" ? (
            <video
              src={effectiveMediaUrl}
              autoPlay
              loop
              muted
              playsInline
              onError={() => setMediaFailed(true)}
              className={`h-full w-full ${fitClass}`}
            />
          ) : effectiveMediaType === "lottie" ? (
            <span className="flex h-full w-full items-center justify-center opacity-85">
              <HeaderLottie url={effectiveMediaUrl} className="h-full w-full" />
            </span>
          ) : (
            <img
              src={effectiveMediaUrl}
              alt=""
              loading="eager"
              decoding="async"
              onError={() => setMediaFailed(true)}
              className={`h-full w-full ${fitClass}`}
            />
          ))}
        {overlayOpacity > 0 && (
          <span
            className="absolute inset-0 bg-black"
            style={{ opacity: overlayOpacity / 100 }}
          />
        )}
      </span>
    );
  }

  function renderCartBadge() {
    if (button.kind !== "cart" || cartCount <= 0) return null;
    return (
      <span className="absolute -right-1 -top-1 z-20 grid h-4 min-w-4 place-items-center rounded-full bg-[var(--brand-orange)] px-1 text-[10px] font-bold text-white shadow-xs">
        {cartCount}
      </span>
    );
  }

  const iconEl = button.icon_position === "none" ? null : renderIconElement();
  const labelText = button.label?.trim() || "Acción";

  const innerContent = (
    <>
      {renderBackgroundLayer()}
      <span
        className={`relative z-10 inline-flex items-center justify-center gap-2 ${
          hasAnyMedia ? "drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]" : ""
        }`}
      >
        {button.icon_position !== "right" && iconEl}
        {!isCircle && (
          <span className={hideLabelOnXs ? "hidden sm:inline" : ""}>{labelText}</span>
        )}
        {button.icon_position === "right" && iconEl}
      </span>
      {renderCartBadge()}
    </>
  );

  if (!interactive) {
    return (
      <span className={shapeClass} style={inlineStyle} aria-label={labelText}>
        {innerContent}
      </span>
    );
  }

  if (button.kind === "share") {
    async function handleShare(e: React.MouseEvent) {
      e.preventDefault();
      e.stopPropagation();
      const shareUrl = window.location.href;
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        try {
          await navigator.share({
            title: businessName,
            text: DEFAULT_SHARE_TEXT,
            url: shareUrl,
          });
          return;
        } catch (err) {
          if ((err as DOMException)?.name === "AbortError") return;
        }
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        toast.success("¡Enlace copiado al portapapeles!");
      } catch {
        toast.error("No pudimos copiar el enlace");
      }
    }

    return (
      <button
        type="button"
        onClick={handleShare}
        aria-label={labelText}
        title={labelText}
        className={`${shapeClass} cursor-pointer`}
        style={inlineStyle}
      >
        {innerContent}
      </button>
    );
  }

  if (button.kind === "cart") {
    return (
      <Link
        to="/carrito"
        aria-label={`${labelText} (${cartCount})`}
        title={labelText}
        className={shapeClass}
        style={inlineStyle}
      >
        {innerContent}
      </Link>
    );
  }

  if (button.kind === "whatsapp") {
    const customDigits = button.action_value?.replace(/\D/g, "") || "";
    const targetNumber =
      button.whatsapp_mode === "custom" && customDigits.length >= 7
        ? button.action_value!.trim()
        : contact.whatsapp;
    const msg =
      button.whatsapp_message?.trim() ||
      `Hola ${businessName}`;
    const fullMsg = button.whatsapp_image_url?.trim()
      ? `${msg}\n${button.whatsapp_image_url.trim()}`
      : msg;
    const waHref =
      button.whatsapp_mode === "custom" && button.whatsapp_message?.trim()
        ? buildWhatsAppApiUrl(targetNumber, fullMsg)
        : waLink(targetNumber, fullMsg);

    return (
      <a
        href={waHref || "#"}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={labelText}
        title={labelText}
        onClick={(e) => {
          if (!waHref) {
            e.preventDefault();
            toast.error("Configura WhatsApp en /panel/marca");
            return;
          }
          if (typeof window !== "undefined" && window.self !== window.top) {
            e.preventDefault();
            openExternalUrl(waHref);
          }
        }}
        className={shapeClass}
        style={inlineStyle}
      >
        {innerContent}
      </a>
    );
  }

  const rawTarget =
    button.kind === "cotizador"
      ? "/cotizador"
      : button.action_value?.trim() || "/tienda";

  if (/^https?:\/\//i.test(rawTarget)) {
    return (
      <a
        href={rawTarget}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={labelText}
        title={labelText}
        onClick={(e) => {
          if (typeof window !== "undefined" && window.self !== window.top) {
            e.preventDefault();
            openExternalUrl(rawTarget);
          }
        }}
        className={shapeClass}
        style={inlineStyle}
      >
        {innerContent}
      </a>
    );
  }

  const normalizedInternal = rawTarget.startsWith("/") ? rawTarget : `/${rawTarget}`;
  return (
    <Link
      to={normalizedInternal}
      aria-label={labelText}
      title={labelText}
      className={shapeClass}
      style={inlineStyle}
    >
      {innerContent}
    </Link>
  );
}
