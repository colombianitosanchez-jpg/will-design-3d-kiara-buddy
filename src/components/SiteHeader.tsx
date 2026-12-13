import { useState } from "react";
import { Link, useMatches } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Menu, MessageCircle, ChevronDown, ShoppingCart } from "lucide-react";
import { siteContentQuery, getContactInfo, waLink } from "@/lib/catalog";
import { resolveSiteSocialLinks, type ContactSocialLink } from "@/lib/contact-config";
import { openExternalUrl } from "@/lib/whatsapp";
import { useCart } from "@/lib/cart";
import { ShareButton, DEFAULT_SHARE_TEXT } from "@/components/ShareButton";
import { SOCIAL_PLATFORM_LABELS, SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { menuItemsQuery, menuHref, menuLeafHref, type MenuNodeData } from "@/lib/menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

const NAV_AFTER = [
  { to: "/galeria", label: "Galería" },
  { to: "/nosotros", label: "Nosotros" },
  { to: "/contacto", label: "Contacto" },
] as const;

const linkClass =
  "whitespace-nowrap rounded-full px-3 py-2 text-sm font-medium text-foreground/80 transition hover:bg-muted hover:text-foreground";
const activeLinkClass =
  "whitespace-nowrap rounded-full px-3 py-2 text-sm font-semibold bg-muted text-foreground";

/** Submenú recursivo (escritorio). Se abre al pasar el cursor. */
function MenuNode({ node, onNavigate }: { node: MenuNodeData; onNavigate?: () => void }) {
  const href = menuHref(node);

  if (node.children.length > 0) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger
          className="text-sm font-medium"
          onClick={() => {
            if (href) {
              onNavigate?.();
              window.location.href = href;
            }
          }}
        >
          <span>{node.label}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-48">
          {node.children.map((child) => (
            <MenuNode key={child.id} node={child} onNavigate={onNavigate} />
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }

  return (
    <DropdownMenuItem asChild className="text-sm">
      <a href={menuLeafHref(node)} onClick={onNavigate}>
        {node.label}
      </a>
    </DropdownMenuItem>
  );
}

function DesktopRoot({ node }: { node: MenuNodeData }) {
  const [open, setOpen] = useState(false);
  const href = menuHref(node);

  if (node.children.length === 0) {
    return (
      <a href={menuLeafHref(node)} className={linkClass}>
        {node.label}
      </a>
    );
  }

  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`${linkClass} inline-flex cursor-pointer items-center gap-1 outline-none`}
            onClick={() => {
              if (href) {
                setOpen(false);
                window.location.href = href;
              }
            }}
          >
            <span>{node.label}</span>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={4}
          className="min-w-52 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {node.children.map((child) => (
            <MenuNode key={child.id} node={child} onNavigate={() => setOpen(false)} />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Acordeón recursivo (móvil): el texto navega, el chevron despliega. */
function MobileNode({
  node,
  depth = 0,
  onNavigate,
}: {
  node: MenuNodeData;
  depth?: number;
  onNavigate: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const href = menuHref(node);
  const pad = { paddingLeft: `${12 + depth * 14}px` };

  if (node.children.length > 0) {
    return (
      <div>
        <div className="flex items-center rounded-lg hover:bg-muted">
          {href ? (
            <a
              href={href}
              onClick={onNavigate}
              style={pad}
              className="flex-1 py-2 pr-2 text-left text-sm font-medium"
            >
              {node.label}
            </a>
          ) : (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={pad}
              className="flex-1 py-2 pr-2 text-left text-sm font-medium"
            >
              {node.label}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={`Desplegar ${node.label}`}
            className="px-3 py-2"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          </button>
        </div>
        {expanded && (
          <div className="flex flex-col gap-1">
            {node.children.map((child) => (
              <MobileNode key={child.id} node={child} depth={depth + 1} onNavigate={onNavigate} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <a
      href={menuLeafHref(node)}
      onClick={onNavigate}
      style={pad}
      className="block rounded-lg py-2 pr-3 text-sm font-medium hover:bg-muted"
    >
      {node.label}
    </a>
  );
}


function CartLink({ className }: { className?: string }) {
  const { count: cartCount } = useCart();
  return (
    <Link
      to="/carrito"
      aria-label={`Carrito (${cartCount})`}
      className={`relative rounded-full border border-border p-2 hover:bg-muted ${className ?? ""}`}
    >
      <ShoppingCart className="h-5 w-5" />
      {cartCount > 0 && (
        <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-[var(--brand-orange)] px-1 text-[10px] font-bold text-white">
          {cartCount}
        </span>
      )}
    </Link>
  );
}

function WhatsAppLink({
  url,
  className,
}: {
  url: string;
  className?: string;
}) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        if (typeof window !== "undefined" && window.self !== window.top) {
          e.preventDefault();
          openExternalUrl(url);
        }
      }}
      className={`btn-primary text-sm ${className ?? ""}`}
    >
      <MessageCircle className="h-4 w-4" />
      WhatsApp
    </a>
  );
}

function MobileNav({
  roots,
  whatsappUrl,
  socialLinks,
  businessName,
}: {
  roots: MenuNodeData[];
  whatsappUrl: string;
  socialLinks: ContactSocialLink[];
  businessName: string;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          aria-label="Abrir menú"
          className="flex lg:hidden rounded-full border border-border p-2"
        >
          <Menu className="h-5 w-5" />
        </button>
      </SheetTrigger>
      <SheetContent side="right" className="flex w-3/4 max-w-sm flex-col">
        <SheetHeader className="text-left">
          <SheetTitle className="text-base font-black tracking-tight">
            {businessName}
          </SheetTitle>
        </SheetHeader>
        <nav className="mt-6 flex flex-1 flex-col gap-1 overflow-y-auto">
          {roots.map((node) => (
            <MobileNode key={node.id} node={node} onNavigate={close} />
          ))}
          {NAV_AFTER.map((l) => (
            <Link
              key={l.to}
              to={l.to}
              onClick={close}
              className="rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              {l.label}
            </Link>
          ))}
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              close();
              if (typeof window !== "undefined" && window.self !== window.top) {
                e.preventDefault();
                openExternalUrl(whatsappUrl);
              }
            }}
            className="btn-primary mt-4 text-sm"
          >
            <MessageCircle className="h-4 w-4" />
            WhatsApp
          </a>
          <div onClick={close} className="mt-2">
            <ShareButton
              title={businessName}
              text={DEFAULT_SHARE_TEXT}
              label="Compartir esta página"
              className="w-full justify-start rounded-lg px-3 text-sm font-medium"
            />
          </div>
        </nav>

        {socialLinks.length > 0 && (
          <div className="mt-auto border-t border-border pt-4">
            <p className="mb-2.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Redes sociales
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {socialLinks.map((link) => {
                const label = link.label || SOCIAL_PLATFORM_LABELS[link.platform] || link.platform;
                return (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={close}
                    aria-label={label}
                    title={label}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <SocialPlatformIcon platform={link.platform} className="h-4 w-4" />
                  </a>
                );
              })}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function SiteHeader() {
  const matches = useMatches() as any[];
  const rootLoaderData = matches.find((m) => m.routeId === "__root__")?.loaderData;
  const { data: content } = useQuery({
    ...siteContentQuery(),
    initialData: rootLoaderData?.siteContent,
  });
  const { data: menu } = useQuery({
    ...menuItemsQuery(),
    initialData: rootLoaderData?.menuItems,
  });
  const contact = getContactInfo(content);
  const socialLinks = resolveSiteSocialLinks(content);
  const desktopSocialLinks = socialLinks.slice(0, 3);
  const logoUrl = content?.site_logo_url?.trim();
  const businessName = content?.site_business_name?.trim() || "Will Design 3D";
  const subtitle = content?.site_subtitle?.trim() || "";
  const WHATSAPP_URL = waLink(contact.whatsapp, `Hola ${businessName}`) || "#";
  const roots = menu ?? [];

  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link
          to="/"
          className="flex flex-shrink-0 min-w-max items-center gap-3 whitespace-nowrap"
        >
          {logoUrl && (
            <img
              src={logoUrl}
              alt={businessName}
              width={44}
              height={44}
              loading="eager"
              decoding="async"
              className="h-11 w-11 shrink-0 rounded-lg object-cover"
            />
          )}
          <div className="leading-tight">
            <p className="text-base font-black tracking-tight sm:text-lg">
              {businessName}
            </p>
            {subtitle && (
              <p className="hidden text-[11px] text-muted-foreground sm:block">
                {subtitle}
              </p>
            )}
          </div>
        </Link>

        <nav className="hidden items-center gap-3 xl:gap-5 lg:flex">
          {roots.map((node) => (
            <DesktopRoot key={node.id} node={node} />
          ))}

          {NAV_AFTER.map((l) => (
            <Link
              key={l.to}
              to={l.to}
              className={linkClass}
              activeProps={{ className: activeLinkClass }}
            >
              {l.label}
            </Link>
          ))}

          {desktopSocialLinks.length > 0 && (
            <div
              className="flex shrink-0 items-center gap-1"
              aria-label="Redes sociales"
            >
              {desktopSocialLinks.map((link) => {
                const label = link.label || SOCIAL_PLATFORM_LABELS[link.platform] || link.platform;
                return (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={label}
                    title={label}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <SocialPlatformIcon platform={link.platform} className="h-4 w-4" />
                  </a>
                );
              })}
            </div>
          )}

          <ShareButton
            title={businessName}
            text={DEFAULT_SHARE_TEXT}
            className="ml-1 shrink-0 rounded-full border border-border text-foreground/80 hover:bg-muted"
          />
          <CartLink className="ml-1 shrink-0" />
          <WhatsAppLink url={WHATSAPP_URL} className="ml-2 shrink-0 whitespace-nowrap" />
        </nav>

        <div className="flex items-center gap-2 lg:hidden">
          <ShareButton
            title={businessName}
            text={DEFAULT_SHARE_TEXT}
            className="rounded-full border border-border"
          />
          <CartLink />
          <a
            href={WHATSAPP_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="WhatsApp"
            onClick={(e) => {
              if (typeof window !== "undefined" && window.self !== window.top) {
                e.preventDefault();
                openExternalUrl(WHATSAPP_URL);
              }
            }}
            className="btn-primary inline-flex h-9 w-9 items-center justify-center rounded-full p-0 sm:hidden"
          >
            <MessageCircle className="h-4 w-4" />
          </a>
          <WhatsAppLink url={WHATSAPP_URL} className="hidden sm:flex" />
          <MobileNav
            roots={roots}
            whatsappUrl={WHATSAPP_URL}
            socialLinks={socialLinks}
            businessName={businessName}
          />
        </div>
      </div>
    </header>
  );
}
