import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Globe,
  GripVertical,
  Layout,
  Loader2,
  MousePointerClick,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useSiteContent } from "@/hooks/use-site-content";
import { MediaDropZone } from "@/components/MediaDropZone";
import { HeaderActionButtonView } from "@/components/HeaderActionButtonView";
import { SOCIAL_PLATFORM_LABELS, SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  getSocialPlacementSummary,
  orderSocialLinksForHeader,
  parseHeaderSocialConfig,
  resolveSiteSocialLinks,
  serializeHeaderSocialConfig,
  type ContactSocialLink,
  type HeaderSocialConfig,
  type SocialPlacementSummary,
} from "@/lib/contact-config";
import {
  HEADER_ACTION_KIND_LABELS,
  HEADER_ICON_PRESET_LABELS,
  parseHeaderActionButtons,
  serializeHeaderActionButtons,
  type HeaderActionButton,
  type HeaderActionButtonIconPreset,
  type HeaderActionButtonKind,
  type HeaderActionButtonStyle,
} from "@/lib/header-buttons";
import { accentPalette } from "@/lib/hero-stats";
import {
  BUTTON_ICON_SHAPES,
  ICON_SHAPE_LABELS,
  type ButtonIconShape,
} from "@/lib/product-buttons";
import { SITE_INTERNAL_PAGES } from "@/lib/site-pages";
import { getActiveTheme } from "@/lib/theme";

const PLACEMENT_BADGES: Record<
  SocialPlacementSummary,
  { label: string; className: string }
> = {
  both: {
    label: "Arriba y pie",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  header_only: {
    label: "Solo arriba",
    className: "border-sky-200 bg-sky-50 text-sky-700",
  },
  footer_only: {
    label: "Solo pie",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
  hidden: {
    label: "Oculta",
    className: "border-border bg-muted text-muted-foreground",
  },
};

function SortableHeaderSocialRow({
  social,
  index,
  showInHeader,
  showInFooter,
  placement,
  onToggleHeader,
  onToggleFooter,
}: {
  social: ContactSocialLink;
  index: number;
  showInHeader: boolean;
  showInFooter: boolean;
  placement: SocialPlacementSummary;
  onToggleHeader: (checked: boolean) => void;
  onToggleFooter: (checked: boolean) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: social.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  };

  const badge = PLACEMENT_BADGES[placement];

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-xs"
    >
      <div className="flex min-w-[200px] flex-1 items-center gap-3">
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Reordenar ${social.label || SOCIAL_PLATFORM_LABELS[social.platform]}`}
          className="cursor-grab touch-none rounded-xl p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing"
          title="Arrastrar para cambiar el orden arriba"
        >
          <GripVertical className="h-4 w-4 text-primary" />
        </button>

        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-black text-primary tabular-nums">
          #{index + 1}
        </span>

        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted text-foreground">
          <SocialPlatformIcon platform={social.platform} className="h-4 w-4" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-bold text-foreground">
              {social.label || SOCIAL_PLATFORM_LABELS[social.platform]}
            </span>
            <span
              className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
            >
              {badge.label}
            </span>
          </div>
          <p className="truncate text-xs text-muted-foreground">{social.url}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 pl-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold">
          <Switch
            checked={showInHeader}
            onCheckedChange={onToggleHeader}
            aria-label={`Mostrar ${social.label} arriba en la cabecera`}
          />
          <span>Arriba</span>
        </label>

        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold">
          <Switch
            checked={showInFooter}
            onCheckedChange={onToggleFooter}
            aria-label={`Mostrar ${social.label} en el pie de página`}
          />
          <span>Pie de página</span>
        </label>
      </div>
    </div>
  );
}

function SortableHeaderButtonCard({
  button,
  index,
  isOpen,
  onToggleOpen,
  onUpdate,
  onDuplicate,
  onRemove,
  palette,
  canToggle,
}: {
  button: HeaderActionButton;
  index: number;
  isOpen: boolean;
  onToggleOpen: () => void;
  onUpdate: (patch: Partial<HeaderActionButton>) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  palette: Array<{ id: string; name: string; hex: string }>;
  canToggle: () => boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: button.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  };

  const titleText = button.label?.trim() || HEADER_ACTION_KIND_LABELS[button.kind];
  const appearanceMode = button.appearance_mode ?? "theme";
  const displayStyle = button.display_style ?? "pill";

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`overflow-hidden rounded-2xl border bg-card transition-colors ${
        isOpen ? "border-primary/40 shadow-sm" : "border-border hover:border-border/80"
      }`}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        onClick={() => {
          if (canToggle()) onToggleOpen();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleOpen();
          }
        }}
        className={`flex cursor-pointer select-none flex-wrap items-center gap-3 p-3.5 transition hover:bg-muted/30 ${
          isOpen ? "bg-muted/20" : ""
        }`}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Arrastrar botón ${titleText}`}
          className="cursor-grab touch-none rounded-xl p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing"
          title="Arrastrar para reordenar"
        >
          <GripVertical className="h-4 w-4 text-primary" />
        </button>

        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-black text-primary tabular-nums">
          #{index + 1}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-bold text-foreground">{titleText}</span>
            <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
              {HEADER_ACTION_KIND_LABELS[button.kind]}
            </span>
            <span className="rounded-md border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {displayStyle === "circle" ? "Circular" : "Pastilla"}
            </span>
          </div>
        </div>

        <div
          className="flex items-center gap-2 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <Switch
              checked={button.visible}
              onCheckedChange={(checked) => onUpdate({ visible: checked })}
              aria-label={`Mostrar ${titleText} en la cabecera`}
            />
            <span className="hidden sm:inline">{button.visible ? "Visible" : "Oculto"}</span>
          </label>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onDuplicate}
            aria-label={`Duplicar ${titleText}`}
            className="h-8 w-8 text-primary hover:bg-primary/10"
            title="Duplicar botón"
          >
            <Copy className="h-4 w-4" />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onRemove}
            aria-label={`Eliminar ${titleText}`}
            className="h-8 w-8 text-destructive hover:bg-destructive/10"
            title="Eliminar botón"
          >
            <Trash2 className="h-4 w-4" />
          </Button>

          <button
            type="button"
            onClick={onToggleOpen}
            aria-label={isOpen ? "Contraer ajustes" : "Desplegar ajustes"}
            className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-200 ${
                isOpen ? "rotate-180 text-primary" : ""
              }`}
            />
          </button>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="space-y-5 border-t border-border/60 bg-card p-4 sm:p-5">
              {/* BLOQUE 1: Función y texto */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label className="text-xs font-semibold">Texto / Etiqueta del botón</Label>
                  <Input
                    value={button.label}
                    onChange={(e) => onUpdate({ label: e.target.value })}
                    placeholder="Ej: WhatsApp, Cotizar, Catálogo..."
                    className="mt-1 h-9 text-xs font-semibold"
                  />
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    En estilo circular se usa como nombre accesible y tooltip.
                  </p>
                </div>

                <div>
                  <Label className="text-xs font-semibold">Función al hacer clic</Label>
                  <Select
                    value={button.kind}
                    onValueChange={(val: HeaderActionButtonKind) => {
                      const patch: Partial<HeaderActionButton> = { kind: val };
                      if (val === "share" || val === "cart") {
                        patch.display_style = "circle";
                        patch.label = val === "share" ? "Compartir" : "Carrito";
                        patch.icon_preset = val;
                      } else if (val === "whatsapp") {
                        patch.display_style = "pill";
                        patch.whatsapp_mode = button.whatsapp_mode ?? "primary";
                        if (!button.label || button.label === "Compartir" || button.label === "Carrito") {
                          patch.label = "WhatsApp";
                        }
                        patch.icon_preset = "whatsapp";
                      } else if (val === "cotizador") {
                        patch.display_style = "pill";
                        patch.action_value = "/cotizador";
                        if (!button.label || button.label === "Compartir" || button.label === "Carrito") {
                          patch.label = "Cotizar";
                        }
                        patch.icon_preset = "calculator";
                      } else if (val === "page") {
                        patch.display_style = "pill";
                        patch.action_value = button.action_value?.startsWith("/")
                          ? button.action_value
                          : "/tienda";
                        if (!button.label || button.label === "Compartir" || button.label === "Carrito") {
                          patch.label = "Tienda";
                        }
                      } else if (val === "url") {
                        patch.display_style = "pill";
                        if (!button.label || button.label === "Compartir" || button.label === "Carrito") {
                          patch.label = "Ver más";
                        }
                      }
                      onUpdate(patch);
                    }}
                  >
                    <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(HEADER_ACTION_KIND_LABELS) as HeaderActionButtonKind[]).map(
                        (k) => (
                          <SelectItem key={k} value={k}>
                            {HEADER_ACTION_KIND_LABELS[k]}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </div>

                {button.kind === "whatsapp" && (
                  <div className="sm:col-span-2 grid gap-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] p-3.5 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs font-semibold">¿Qué línea de WhatsApp usar?</Label>
                      <Select
                        value={button.whatsapp_mode ?? "primary"}
                        onValueChange={(val: "primary" | "custom") =>
                          onUpdate({ whatsapp_mode: val })
                        }
                      >
                        <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="primary">
                            Principal (el switch de pedidos rápidos)
                          </SelectItem>
                          <SelectItem value="custom">Otro número personalizado</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {button.whatsapp_mode === "custom" ? (
                      <div>
                        <Label className="text-xs font-semibold">
                          Número con indicativo (ej: 573004150204)
                        </Label>
                        <Input
                          value={button.action_value ?? ""}
                          onChange={(e) => onUpdate({ action_value: e.target.value })}
                          placeholder="573004150204"
                          className="mt-1 h-9 text-xs"
                        />
                      </div>
                    ) : (
                      <div className="flex items-end pb-1 text-xs text-muted-foreground">
                        Conectado al canal marcado en <strong className="mx-1">Marca &gt; Canales</strong>.
                      </div>
                    )}

                    <div className="sm:col-span-2">
                      <Label className="text-xs font-semibold">
                        Mensaje inicial opcional al abrir WhatsApp
                      </Label>
                      <Input
                        value={button.whatsapp_message ?? ""}
                        onChange={(e) => onUpdate({ whatsapp_message: e.target.value })}
                        placeholder="Hola Will Design 3D, quiero asesoría..."
                        className="mt-1 h-9 text-xs"
                      />
                    </div>
                  </div>
                )}

                {button.kind === "page" && (
                  <div className="sm:col-span-2">
                    <Label className="text-xs font-semibold">Página del sitio</Label>
                    <Select
                      value={
                        SITE_INTERNAL_PAGES.some((p) => p.path === button.action_value)
                          ? button.action_value
                          : "/tienda"
                      }
                      onValueChange={(val) => onUpdate({ action_value: val })}
                    >
                      <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SITE_INTERNAL_PAGES.map((p) => (
                          <SelectItem key={p.path} value={p.path}>
                            {p.label} ({p.path})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {button.kind === "url" && (
                  <div className="sm:col-span-2">
                    <Label className="text-xs font-semibold">
                      URL o ruta personalizada
                    </Label>
                    <Input
                      value={button.action_value ?? ""}
                      onChange={(e) => onUpdate({ action_value: e.target.value })}
                      placeholder="https://... o /promociones"
                      className="mt-1 h-9 text-xs"
                    />
                  </div>
                )}
              </div>

              {/* BLOQUE 2: Forma, Tema y Colores */}
              <div className="rounded-xl border border-border/80 bg-background/60 p-4 space-y-4">
                <div className="flex items-center gap-2 border-b border-border/50 pb-2">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  <h4 className="text-xs font-black uppercase tracking-wider text-foreground">
                    Forma, Color y Compatibilidad con Temas
                  </h4>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label className="text-xs font-semibold">Forma del botón</Label>
                    <Select
                      value={displayStyle}
                      onValueChange={(val: HeaderActionButtonStyle) =>
                        onUpdate({ display_style: val })
                      }
                    >
                      <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="circle">Ícono circular compacto</SelectItem>
                        <SelectItem value="pill">Botón pastilla (ícono + texto)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label className="text-xs font-semibold">Estilo visual</Label>
                    <Select
                      value={appearanceMode}
                      onValueChange={(val: "theme" | "custom") =>
                        onUpdate({ appearance_mode: val })
                      }
                    >
                      <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="theme">
                          Usar Tema Activo (sin conflictos)
                        </SelectItem>
                        <SelectItem value="custom">
                          Personalizar color / fondo propio
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {appearanceMode === "custom" && (
                  <div className="grid gap-4 border-t border-border/50 pt-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs font-semibold">Color de fondo</Label>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          type="color"
                          value={
                            button.custom_hex && /^#[0-9A-Fa-f]{6}$/.test(button.custom_hex)
                              ? button.custom_hex
                              : "#dc2626"
                          }
                          onChange={(e) => onUpdate({ custom_hex: e.target.value })}
                          className="h-9 w-9 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
                        />
                        <Input
                          value={button.custom_hex ?? ""}
                          onChange={(e) => onUpdate({ custom_hex: e.target.value })}
                          placeholder="#dc2626 (vacío = automático)"
                          className="h-9 font-mono text-xs uppercase"
                        />
                      </div>
                      {palette.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-semibold text-muted-foreground">
                            Paleta del tema:
                          </span>
                          {accentPalette(palette).map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => onUpdate({ custom_hex: p.hex })}
                              className="flex h-5 items-center gap-1 rounded border border-border px-1.5 text-[10px] font-bold hover:opacity-80"
                              style={{ backgroundColor: `${p.hex}20`, color: p.hex }}
                            >
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: p.hex }}
                              />
                              {p.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <Label className="text-xs font-semibold">
                        Color de texto / ícono (opcional)
                      </Label>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          type="color"
                          value={
                            button.text_color && /^#[0-9A-Fa-f]{6}$/.test(button.text_color)
                              ? button.text_color
                              : "#ffffff"
                          }
                          onChange={(e) => onUpdate({ text_color: e.target.value })}
                          className="h-9 w-9 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
                        />
                        <Input
                          value={button.text_color ?? ""}
                          onChange={(e) => onUpdate({ text_color: e.target.value })}
                          placeholder="Vacío = contraste automático"
                          className="h-9 font-mono text-xs uppercase"
                        />
                      </div>
                      <p className="mt-1 text-[10px] text-muted-foreground">
                        Si queda vacío, calcula blanco u oscuro para lectura clara.
                      </p>
                    </div>
                  </div>
                )}

                {/* Fondo multimedia o animado */}
                <div className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-xs font-semibold">
                      Fondo propio o animado (JPG, PNG, WEBP, GIF, MP4, WebM, Lottie)
                    </Label>
                    {button.media_url && (
                      <span className="rounded bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                        Prioridad sobre el tema
                      </span>
                    )}
                  </div>
                  <MediaDropZone
                    value={button.media_url ?? ""}
                    onChange={(url) =>
                      onUpdate({
                        media_url: url || undefined,
                        ...(url ? { appearance_mode: "custom" } : {}),
                      })
                    }
                  />
                  {button.media_url && (
                    <div className="grid gap-3 pt-1 sm:grid-cols-2">
                      <div>
                        <Label className="text-xs font-semibold">Ajuste del fondo</Label>
                        <Select
                          value={button.media_fit ?? "cover"}
                          onValueChange={(val: "cover" | "contain" | "fill") =>
                            onUpdate({ media_fit: val })
                          }
                        >
                          <SelectTrigger className="mt-1 h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="cover">Cubrir todo (cover)</SelectItem>
                            <SelectItem value="contain">Ajustar centrado (contain)</SelectItem>
                            <SelectItem value="fill">Estirar (fill)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <div className="flex items-center justify-between">
                          <Label className="text-xs font-semibold">Sombreado de contraste</Label>
                          <span className="font-mono text-xs font-bold text-primary">
                            {button.shade === undefined ? "Auto (40%)" : `${button.shade}%`}
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-center gap-2">
                          <input
                            type="range"
                            min="0"
                            max="100"
                            step="5"
                            value={button.shade ?? 40}
                            onChange={(e) => onUpdate({ shade: Number(e.target.value) })}
                            className="w-full cursor-pointer accent-primary"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 text-[11px]"
                            onClick={() => onUpdate({ shade: undefined })}
                          >
                            Auto
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Ícono del botón (preset o archivo propio animado) */}
                <div className="space-y-3 rounded-xl border border-border/60 bg-muted/20 p-3.5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label className="text-xs font-semibold">Ícono predefinido</Label>
                      <Select
                        value={button.icon_preset ?? "auto"}
                        onValueChange={(val: HeaderActionButtonIconPreset) =>
                          onUpdate({ icon_preset: val })
                        }
                      >
                        <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(
                            Object.keys(HEADER_ICON_PRESET_LABELS) as HeaderActionButtonIconPreset[]
                          ).map((preset) => (
                            <SelectItem key={preset} value={preset}>
                              {HEADER_ICON_PRESET_LABELS[preset]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {displayStyle === "pill" && (
                      <div>
                        <Label className="text-xs font-semibold">Posición del ícono</Label>
                        <Select
                          value={button.icon_position ?? "left"}
                          onValueChange={(val: "left" | "right" | "none") =>
                            onUpdate({ icon_position: val })
                          }
                        >
                          <SelectTrigger className="mt-1 h-9 text-xs font-semibold">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="left">A la izquierda del texto</SelectItem>
                            <SelectItem value="right">A la derecha del texto</SelectItem>
                            <SelectItem value="none">Ocultar ícono</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>

                  <div>
                    <Label className="text-xs font-semibold">
                      O sube tu propio ícono (JPG, PNG, WEBP, GIF, MP4, WebM, SVG, Lottie)
                    </Label>
                    <div className="mt-1.5">
                      <MediaDropZone
                        value={button.icon_url ?? ""}
                        onChange={(url) => onUpdate({ icon_url: url || undefined })}
                      />
                    </div>
                    {button.icon_url && (
                      <div className="mt-2">
                        <Label className="text-xs font-semibold">Forma del ícono subido</Label>
                        <Select
                          value={button.icon_shape ?? "circle"}
                          onValueChange={(val: ButtonIconShape) =>
                            onUpdate({ icon_shape: val })
                          }
                        >
                          <SelectTrigger className="mt-1 h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {BUTTON_ICON_SHAPES.map((shape) => (
                              <SelectItem key={shape} value={shape}>
                                {ICON_SHAPE_LABELS[shape]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function HeaderControlsEditor() {
  const queryClient = useQueryClient();
  const { content } = useSiteContent();

  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [socialSectionOpen, setSocialSectionOpen] = useState(false);
  const [buttonsSectionOpen, setButtonsSectionOpen] = useState(true);
  const [openButtonIds, setOpenButtonIds] = useState<Set<string>>(() => new Set());

  const [socialConfigRaw, setSocialConfigRaw] = useState<string>(
    () => content.header_social_config ?? "",
  );
  const [buttonsRaw, setButtonsRaw] = useState<string>(
    () => content.header_action_buttons ?? "",
  );

  const lastSavedRef = useRef<{ social: string; buttons: string } | null>(null);
  const latestRef = useRef<{ social: string; buttons: string }>({
    social: socialConfigRaw,
    buttons: buttonsRaw,
  });
  latestRef.current = { social: socialConfigRaw, buttons: buttonsRaw };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const justDraggedRef = useRef(false);

  function markJustDragged() {
    justDraggedRef.current = true;
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        justDraggedRef.current = false;
      }, 80);
    }
  }

  useEffect(() => {
    let active = true;
    supabase
      .from("site_content")
      .select("key,value")
      .in("key", ["header_social_config", "header_action_buttons"])
      .then(({ data }: { data: Array<{ key: string; value: string }> | null }) => {
        if (!active) return;
        const map: Record<string, string> = {};
        data?.forEach((r) => {
          map[r.key] = r.value ?? "";
        });
        const initialSocial = map.header_social_config ?? "";
        const initialButtons = map.header_action_buttons ?? "";
        lastSavedRef.current = { social: initialSocial, buttons: initialButtons };
        setSocialConfigRaw(initialSocial);
        setButtonsRaw(initialButtons);
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const persistSnapshot = useCallback(
    async (snapshot: { social: string; buttons: string }) => {
      const prev = lastSavedRef.current;
      if (!prev) return;
      const rows: Array<{ key: string; value: string; section: string }> = [];
      if (snapshot.social !== prev.social) {
        rows.push({
          key: "header_social_config",
          value: snapshot.social,
          section: "Menú y Cabecera",
        });
      }
      if (snapshot.buttons !== prev.buttons) {
        rows.push({
          key: "header_action_buttons",
          value: snapshot.buttons,
          section: "Menú y Cabecera",
        });
      }
      if (!rows.length) {
        setHasUnsaved(false);
        return;
      }
      setSaving(true);
      try {
        const { error } = await supabase
          .from("site_content")
          .upsert(rows, { onConflict: "key" });
        if (error) throw error;
        lastSavedRef.current = { ...snapshot };
        setHasUnsaved(false);
        await queryClient.invalidateQueries({ queryKey: ["site_content"] });
      } catch (e) {
        toast.error("No pudimos guardar cambios de cabecera", {
          description: (e as Error).message,
        });
      } finally {
        setSaving(false);
      }
    },
    [queryClient],
  );

  useEffect(() => {
    if (!loaded || !lastSavedRef.current) return;
    const dirty =
      socialConfigRaw !== lastSavedRef.current.social ||
      buttonsRaw !== lastSavedRef.current.buttons;
    if (!dirty) {
      setHasUnsaved(false);
      return;
    }
    setHasUnsaved(true);
    const timer = setTimeout(() => {
      void persistSnapshot({ social: socialConfigRaw, buttons: buttonsRaw });
    }, 650);
    return () => clearTimeout(timer);
  }, [socialConfigRaw, buttonsRaw, loaded, persistSnapshot]);

  useEffect(() => {
    function flushPending() {
      if (!lastSavedRef.current) return;
      const cur = latestRef.current;
      if (
        cur.social !== lastSavedRef.current.social ||
        cur.buttons !== lastSavedRef.current.buttons
      ) {
        void persistSnapshot(cur);
      }
    }
    function handleVisibility() {
      if (document.visibilityState === "hidden") flushPending();
    }
    window.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("beforeunload", flushPending);
    return () => {
      window.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("beforeunload", flushPending);
    };
  }, [persistSnapshot]);

  const mergedContent = useMemo<Record<string, string>>(
    () => ({
      ...(content as Record<string, string>),
      header_social_config: socialConfigRaw,
      header_action_buttons: buttonsRaw,
    }),
    [content, socialConfigRaw, buttonsRaw],
  );

  const activeTheme = getActiveTheme(mergedContent);
  const palette = activeTheme.colors.palette || [];
  const businessName = mergedContent.site_business_name?.trim() || "Will Design 3D";

  const allSocialLinks = resolveSiteSocialLinks(mergedContent);
  const socialConfig = parseHeaderSocialConfig(socialConfigRaw);
  const orderedSocialLinks = orderSocialLinksForHeader(allSocialLinks, socialConfig);

  const actionButtons = parseHeaderActionButtons(buttonsRaw);

  function buildNextSocialConfig(
    mutator: (prev: HeaderSocialConfig) => HeaderSocialConfig,
  ) {
    const baseRules: HeaderSocialConfig["rules"] = { ...socialConfig.rules };
    orderedSocialLinks.forEach((link, idx) => {
      if (!baseRules[link.id]) {
        baseRules[link.id] = {
          id: link.id,
          showInHeader: socialConfig.customized ? true : idx < 3,
          showInFooter: true,
        };
      }
    });
    const baseOrder = orderedSocialLinks.map((l) => l.id);
    const next = mutator({
      customized: true,
      rules: baseRules,
      headerOrder: baseOrder,
    });
    setSocialConfigRaw(serializeHeaderSocialConfig(next));
  }

  function handleSocialToggleHeader(id: string, checked: boolean) {
    buildNextSocialConfig((prev) => ({
      ...prev,
      rules: {
        ...prev.rules,
        [id]: {
          id,
          showInHeader: checked,
          showInFooter: prev.rules[id]?.showInFooter ?? true,
        },
      },
    }));
  }

  function handleSocialToggleFooter(id: string, checked: boolean) {
    buildNextSocialConfig((prev) => ({
      ...prev,
      rules: {
        ...prev.rules,
        [id]: {
          id,
          showInHeader: prev.rules[id]?.showInHeader ?? true,
          showInFooter: checked,
        },
      },
    }));
  }

  function handleSocialDragEnd(event: DragEndEvent) {
    markJustDragged();
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = orderedSocialLinks.findIndex((s) => s.id === String(active.id));
    const newIdx = orderedSocialLinks.findIndex((s) => s.id === String(over.id));
    if (oldIdx === -1 || newIdx === -1) return;
    const reordered = arrayMove(orderedSocialLinks, oldIdx, newIdx);
    buildNextSocialConfig((prev) => ({
      ...prev,
      headerOrder: reordered.map((s) => s.id),
    }));
  }

  function updateButtons(next: HeaderActionButton[]) {
    setButtonsRaw(serializeHeaderActionButtons(next));
  }

  function handleAddButton() {
    const id = `header_btn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextBtn: HeaderActionButton = {
      id,
      kind: "url",
      visible: true,
      display_style: "pill",
      label: "Nuevo botón",
      action_value: "/tienda",
      appearance_mode: "theme",
      icon_preset: "sparkles",
      icon_position: "left",
    };
    updateButtons([...actionButtons, nextBtn]);
    setButtonsSectionOpen(true);
    setOpenButtonIds((prev) => new Set(prev).add(id));
    toast.success("Botón añadido a la cabecera");
  }

  function handleUpdateButton(id: string, patch: Partial<HeaderActionButton>) {
    updateButtons(actionButtons.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  }

  function handleDuplicateButton(id: string) {
    const idx = actionButtons.findIndex((b) => b.id === id);
    if (idx === -1) return;
    const target = actionButtons[idx];
    const cloneId = `header_btn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const clone: HeaderActionButton = {
      ...target,
      id: cloneId,
      label: target.label ? `${target.label} (Copia)` : "Botón (Copia)",
    };
    const next = [...actionButtons];
    next.splice(idx + 1, 0, clone);
    updateButtons(next);
    setOpenButtonIds((prev) => new Set(prev).add(cloneId));
    toast.success("Botón duplicado");
  }

  function handleRemoveButton(id: string) {
    updateButtons(actionButtons.filter((b) => b.id !== id));
    toast.success("Botón eliminado de la cabecera");
  }

  function handleButtonsDragEnd(event: DragEndEvent) {
    markJustDragged();
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = actionButtons.findIndex((b) => b.id === String(active.id));
    const newIdx = actionButtons.findIndex((b) => b.id === String(over.id));
    if (oldIdx !== -1 && newIdx !== -1) {
      updateButtons(arrayMove(actionButtons, oldIdx, newIdx));
    }
  }

  const headerSocialPreview = orderedSocialLinks.filter((link, idx) => {
    if (!socialConfig.customized) return idx < 3;
    return socialConfig.rules[link.id]?.showInHeader !== false;
  });
  const footerSocialCount = orderedSocialLinks.filter((link) => {
    if (!socialConfig.customized) return true;
    return socialConfig.rules[link.id]?.showInFooter !== false;
  }).length;

  return (
    <section className="mt-12 space-y-4">
      {/* Encabezado estilo Contenido de Inicio (captura 3) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-border bg-card px-5 py-4 shadow-xs">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Layout className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-lg font-black text-foreground">
              Botones y Redes de la Cabecera (arriba a la derecha)
            </h2>
            <p className="text-xs text-muted-foreground">
              Arrastra para ordenar, elige qué redes aparecen arriba o solo en el pie de página, y personaliza cada botón sin afectar los temas.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${
              saving || hasUnsaved
                ? "border-amber-200 bg-amber-50 text-amber-700"
                : "border-emerald-200 bg-emerald-50 text-emerald-700"
            }`}
          >
            {saving || hasUnsaved ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Guardando...
              </>
            ) : (
              <>
                <Check className="h-3.5 w-3.5" /> Guardado
              </>
            )}
          </span>
        </div>
      </div>

      {/* Vista previa en vivo del bloque derecho */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/70 bg-muted/25 px-4 py-3">
        <span className="text-xs font-semibold text-muted-foreground">
          Vista previa arriba a la derecha:
        </span>
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-background/95 px-3 py-2 shadow-xs">
          {headerSocialPreview.map((link) => (
            <span
              key={link.id}
              title={link.label}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground"
            >
              <SocialPlatformIcon platform={link.platform} className="h-4 w-4" />
            </span>
          ))}
          {actionButtons
            .filter((b) => b.visible)
            .map((btn) => (
              <HeaderActionButtonView
                key={btn.id}
                button={btn}
                content={mergedContent}
                businessName={businessName}
                interactive={false}
              />
            ))}
          {headerSocialPreview.length === 0 &&
            actionButtons.filter((b) => b.visible).length === 0 && (
              <span className="text-xs text-muted-foreground">
                Sin íconos ni botones visibles arriba
              </span>
            )}
        </div>
      </div>

      {/* Bloque 1: Redes Sociales Arriba vs Pie de Página */}
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
        <div
          role="button"
          tabIndex={0}
          aria-expanded={socialSectionOpen}
          onClick={() => setSocialSectionOpen((o) => !o)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setSocialSectionOpen((o) => !o);
            }
          }}
          className="flex cursor-pointer select-none items-center justify-between gap-3 p-4 hover:bg-muted/30"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <Globe className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold text-foreground">
                Redes Sociales en Cabecera vs. Pie de Página
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {headerSocialPreview.length} arriba · {footerSocialCount} en pie de página (sin límite fijo)
              </p>
            </div>
          </div>

          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
              socialSectionOpen ? "rotate-180 text-primary" : ""
            }`}
          />
        </div>

        <AnimatePresence initial={false}>
          {socialSectionOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeInOut" }}
              className="overflow-hidden"
            >
              <div className="space-y-3 border-t border-border/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    Enciende o apaga dónde aparece cada red social y arrastra para cambiar su orden en la barra superior.
                  </span>
                  <Button asChild variant="outline" size="sm" className="h-7 gap-1 text-xs">
                    <Link to="/panel/marca">
                      Editar URLs en Marca
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  </Button>
                </div>

                {orderedSocialLinks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                    No hay redes sociales creadas todavía en{" "}
                    <Link to="/panel/marca" className="font-bold text-primary underline">
                      Marca, SEO y Temas
                    </Link>
                    .
                  </div>
                ) : (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragStart={() => {
                      justDraggedRef.current = false;
                    }}
                    onDragEnd={handleSocialDragEnd}
                    onDragCancel={markJustDragged}
                  >
                    <SortableContext
                      items={orderedSocialLinks.map((s) => s.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      <div className="space-y-2.5">
                        {orderedSocialLinks.map((link, idx) => {
                          const showInHeader = !socialConfig.customized
                            ? idx < 3
                            : socialConfig.rules[link.id]?.showInHeader !== false;
                          const showInFooter = !socialConfig.customized
                            ? true
                            : socialConfig.rules[link.id]?.showInFooter !== false;
                          const placement = getSocialPlacementSummary(
                            link.id,
                            idx,
                            mergedContent,
                          );
                          return (
                            <SortableHeaderSocialRow
                              key={link.id}
                              social={link}
                              index={idx}
                              showInHeader={showInHeader}
                              showInFooter={showInFooter}
                              placement={placement}
                              onToggleHeader={(c) => handleSocialToggleHeader(link.id, c)}
                              onToggleFooter={(c) => handleSocialToggleFooter(link.id, c)}
                            />
                          );
                        })}
                      </div>
                    </SortableContext>
                  </DndContext>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Bloque 2: Botones de Acción (Compartir, Carrito, WhatsApp y extras) */}
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
        <div
          role="button"
          tabIndex={0}
          aria-expanded={buttonsSectionOpen}
          onClick={() => setButtonsSectionOpen((o) => !o)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setButtonsSectionOpen((o) => !o);
            }
          }}
          className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-3 p-4 hover:bg-muted/30"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <MousePointerClick className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold text-foreground">
                Botones de Acción (Compartir, Carrito, WhatsApp y extras)
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {actionButtons.filter((b) => b.visible).length} de {actionButtons.length} botones visibles arriba a la derecha
              </p>
            </div>
          </div>

          <div
            className="flex items-center gap-2 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleAddButton}
              className="h-8 gap-1.5 text-xs font-bold"
            >
              <Plus className="h-3.5 w-3.5" /> Añadir botón
            </Button>
            <button
              type="button"
              onClick={() => setButtonsSectionOpen((o) => !o)}
              aria-label={buttonsSectionOpen ? "Contraer botones" : "Desplegar botones"}
              className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
            >
              <ChevronDown
                className={`h-4 w-4 transition-transform duration-200 ${
                  buttonsSectionOpen ? "rotate-180 text-primary" : ""
                }`}
              />
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {buttonsSectionOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: "easeInOut" }}
              className="overflow-hidden"
            >
              <div className="space-y-3 border-t border-border/60 p-4">
                {actionButtons.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    No hay botones configurados. Pulsa <strong>+ Añadir botón</strong> para crear uno nuevo.
                  </div>
                ) : (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragStart={() => {
                      justDraggedRef.current = false;
                    }}
                    onDragEnd={handleButtonsDragEnd}
                    onDragCancel={markJustDragged}
                  >
                    <SortableContext
                      items={actionButtons.map((b) => b.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      <div className="space-y-2.5">
                        {actionButtons.map((btn, idx) => (
                          <SortableHeaderButtonCard
                            key={btn.id}
                            button={btn}
                            index={idx}
                            palette={palette}
                            isOpen={openButtonIds.has(btn.id)}
                            canToggle={() => !justDraggedRef.current}
                            onToggleOpen={() =>
                              setOpenButtonIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(btn.id)) next.delete(btn.id);
                                else next.add(btn.id);
                                return next;
                              })
                            }
                            onUpdate={(patch) => handleUpdateButton(btn.id, patch)}
                            onDuplicate={() => handleDuplicateButton(btn.id)}
                            onRemove={() => handleRemoveButton(btn.id)}
                          />
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}
