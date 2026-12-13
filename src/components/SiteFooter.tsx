import { useState, useEffect } from "react";
import { Link, useMatches } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { MessageCircle, MapPin, Phone, Mail } from "lucide-react";
import { toast } from "sonner";
import { ShareButton } from "@/components/ShareButton";
import { SOCIAL_PLATFORM_LABELS, SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { siteContentQuery, categoriesQuery, getContactInfo, waLink, type Category } from "@/lib/catalog";
import { parseContactChannels, resolveFooterSocialLinks } from "@/lib/contact-config";
import { menuItemsQuery, selectFooterMenuLinks, type MenuNodeData } from "@/lib/menu";
import { openExternalUrl } from "@/lib/whatsapp";
import { siteServicesQuery } from "@/routes/servicios";

type FooterServiceItem = {
  id?: string;
  slug?: string | null;
  title?: string | null;
  is_active?: boolean | null;
};

type RootLoaderData = {
  siteContent?: Record<string, string>;
  siteServices?: FooterServiceItem[];
  categories?: Category[];
  menuItems?: MenuNodeData[];
};

export function SiteFooter() {
  const [year, setYear] = useState(2026);

  useEffect(() => {
    setYear(new Date().getFullYear());
  }, []);
  const matches = useMatches() as Array<{ routeId?: string; loaderData?: RootLoaderData }>;
  const rootLoaderData = matches.find((m) => m.routeId === "__root__")?.loaderData;
  const { data: content } = useQuery({
    ...siteContentQuery(),
    initialData: rootLoaderData?.siteContent,
  });
  const { data: dbServices = [] } = useQuery({
    ...siteServicesQuery(),
    initialData: rootLoaderData?.siteServices,
  });
  const { data: allCategories = [] } = useQuery({
    ...categoriesQuery(),
    initialData: rootLoaderData?.categories,
  });
  const { data: menuItems = [] } = useQuery({
    ...menuItemsQuery(),
    initialData: rootLoaderData?.menuItems,
  });

  const contact = getContactInfo(content);
  const contactChannels = parseContactChannels(content?.contact_channels, content);
  const socialLinks = resolveFooterSocialLinks(content);
  const logoUrl = content?.site_logo_url?.trim();
  const businessName = content?.site_business_name?.trim() || "Will Design 3D";
  const footerDesc = content?.site_description?.trim() || "";

  const publishedServices = (dbServices as FooterServiceItem[])
    .filter((s) => s.is_active !== false)
    .slice(0, 6);
  const publishedCategories = allCategories
    .filter((c) => c.is_active && !c.parent_id)
    .sort((a, b) => a.sort_order - b.sort_order)
    .slice(0, 6);

  const footerMenuLinks = selectFooterMenuLinks(menuItems, [
    ...publishedServices.map((s) => (s.slug ? `/servicios#${s.slug}` : "/servicios")),
    ...publishedCategories.map((c) => `/tienda?categoria=${encodeURIComponent(c.slug)}`),
  ]);

  return (
    <footer className="mt-16 border-t border-border bg-card">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-2 lg:grid-flow-col lg:auto-cols-fr">
        <div>
          <div className="flex items-center gap-3">
            {logoUrl && (
              <img
                src={logoUrl}
                alt={businessName}
                width={40}
                height={40}
                loading="lazy"
                decoding="async"
                className="h-10 w-10 rounded-lg object-cover"
              />
            )}
            <p className="text-base font-black">
              {businessName}
            </p>
          </div>
          {footerDesc && (
            <p className="mt-3 text-sm text-muted-foreground">
              {footerDesc}
            </p>
          )}
          <p className="mt-4 text-sm font-medium">
            Supervisado por Kiara <span aria-hidden>🐾</span>
          </p>
        </div>

        {publishedServices.length > 0 && (
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Servicios
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {publishedServices.map((s) => (
                <li key={s.id || s.slug}>
                  <Link
                    to="/servicios"
                    hash={s.slug || undefined}
                    className="hover:underline"
                  >
                    {s.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        {publishedCategories.length > 0 && (
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Tienda
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {publishedCategories.map((c) => (
                <li key={c.id}>
                  <Link
                    to="/tienda"
                    search={{ categoria: c.slug }}
                    className="hover:underline"
                  >
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        {footerMenuLinks.length > 0 && (
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Explorar
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {footerMenuLinks.map((item) => (
                <li key={item.id}>
                  <a
                    href={item.href}
                    {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    className="hover:underline"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Contacto
          </p>
          <ul className="mt-3 space-y-3 text-sm">
            {contactChannels.map((ch) => {
              const display = ch.displayValue || ch.value;
              if (ch.type === "whatsapp") {
                const url = waLink(ch.value);
                return (
                  <li key={ch.id}>
                    <a
                      href={url || "#"}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${ch.label}: ${display}`}
                      onClick={(e) => {
                        if (!url) {
                          e.preventDefault();
                          toast.error("Configura WhatsApp en /panel/marca");
                          return;
                        }
                        if (typeof window !== "undefined" && window.self !== window.top) {
                          e.preventDefault();
                          openExternalUrl(url);
                        }
                      }}
                      className="inline-flex items-start gap-2 hover:underline"
                    >
                      <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-orange)]" aria-hidden="true" />
                      <span className="min-w-0 leading-snug">
                        <span className="block text-[11px] font-medium text-muted-foreground">{ch.label}</span>
                        <span className="block font-semibold">{display}</span>
                      </span>
                    </a>
                  </li>
                );
              }
              if (ch.type === "phone") {
                const cleanTel = ch.value.replace(/[^\d+]/g, "");
                return (
                  <li key={ch.id}>
                    <a
                      href={`tel:${cleanTel}`}
                      aria-label={`${ch.label}: ${display}`}
                      className="inline-flex items-start gap-2 hover:underline"
                    >
                      <Phone className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-teal-deep)]" aria-hidden="true" />
                      <span className="min-w-0 leading-snug">
                        <span className="block text-[11px] font-medium text-muted-foreground">{ch.label}</span>
                        <span className="block font-semibold">{display}</span>
                      </span>
                    </a>
                  </li>
                );
              }
              return (
                <li key={ch.id}>
                  <a
                    href={`mailto:${ch.value.trim()}`}
                    aria-label={`${ch.label}: ${display}`}
                    className="inline-flex items-start gap-2 hover:underline"
                  >
                    <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-wine)]" aria-hidden="true" />
                    <span className="min-w-0 leading-snug">
                      <span className="block text-[11px] font-medium text-muted-foreground">{ch.label}</span>
                      <span className="block font-semibold">{display}</span>
                    </span>
                  </a>
                </li>
              );
            })}
            {socialLinks.map((link) => {
              const label = link.label || SOCIAL_PLATFORM_LABELS[link.platform] || link.platform;
              return (
                <li key={link.id}>
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={label}
                    className="inline-flex items-center gap-2 font-semibold hover:underline"
                  >
                    <SocialPlatformIcon
                      platform={link.platform}
                      className="h-4 w-4 shrink-0 text-[var(--brand-teal-deep)]"
                    />
                    <span className="truncate">{label}</span>
                  </a>
                </li>
              );
            })}
            {contact.location_short && (
              <li className="inline-flex items-center gap-2">
                <MapPin className="h-4 w-4 shrink-0 text-[var(--brand-wine)]" aria-hidden="true" />
                <span>{contact.location_short}</span>
              </li>
            )}
            <li>
              <ShareButton
                title={businessName}
                label="Compartir esta página"
                className="h-auto gap-2 p-0 text-sm font-semibold hover:bg-transparent hover:underline"
              />
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2 px-4 py-4 text-xs text-muted-foreground sm:flex-row sm:px-6">
          <p>© {year} {businessName}. Todos los derechos reservados.</p>
          <p className="flex items-center gap-3">
            <Link to="/panel" className="hover:underline">Panel</Link>
            <span>· Hecho con 🐾 en Bogotá</span>
          </p>
        </div>
      </div>
    </footer>
  );
}
