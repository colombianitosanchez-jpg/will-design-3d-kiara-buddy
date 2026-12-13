import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";

const mockSiteContent: Record<string, string> = {
  site_business_name: "Will Design 3D",
  contact_whatsapp: "573156724474",
  contact_whatsapp_display: "+57 315 672 4474",
  contact_location_short: "Bogotá, Colombia",
  contact_social_links: JSON.stringify([
    {
      id: "legacy-instagram",
      platform: "instagram",
      label: "@will_design2020",
      url: "https://www.instagram.com/will_design2020/",
    },
    {
      id: "social-fb",
      platform: "facebook",
      label: "Will Design",
      url: "https://share.google/libEY9KYSQgYirKkF",
    },
    {
      id: "social-tt",
      platform: "tiktok",
      label: "willdesign2020",
      url: "https://www.tiktok.com/@willdesign202",
    },
    {
      id: "social-yt",
      platform: "youtube",
      label: "Will Design 3D YT",
      url: "https://youtube.com/@willdesign3d",
    },
  ]),
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  isRedirect: () => false,
  useRouter: () => ({}),
  Link: ({
    to,
    children,
    activeProps: _activeProps,
    ...rest
  }: {
    to?: string;
    children?: React.ReactNode;
    activeProps?: unknown;
    [key: string]: unknown;
  }) => (
    <a href={typeof to === "string" ? to : "/"} {...rest}>
      {children}
    </a>
  ),
  useMatches: () => [
    {
      routeId: "__root__",
      loaderData: {
        siteContent: mockSiteContent,
        menuItems: [],
        categories: [],
        siteServices: [],
      },
    },
  ],
}));

vi.mock("@/routes/servicios", () => ({
  siteServicesQuery: () => ({
    queryKey: ["site-services-public"],
    queryFn: async () => [],
  }),
}));

vi.mock("@/lib/cart", () => ({
  useCart: () => ({ count: 0 }),
}));

describe("Renderizado público de redes sociales", () => {
  it("SiteFooter renderiza todas las redes sociales dinámicas configuradas", async () => {
    const { SiteFooter } = await import("@/components/SiteFooter");
    const qc = new QueryClient();
    const html = renderToString(
      <QueryClientProvider client={qc}>
        <SiteFooter />
      </QueryClientProvider>,
    );

    expect(html).toContain("https://www.instagram.com/will_design2020/");
    expect(html).toContain("@will_design2020");
    expect(html).toContain("https://share.google/libEY9KYSQgYirKkF");
    expect(html).toContain("Will Design");
    expect(html).toContain("https://www.tiktok.com/@willdesign202");
    expect(html).toContain("willdesign2020");
    expect(html).toContain("https://youtube.com/@willdesign3d");
    expect(html).toContain("Will Design 3D YT");
  });

  it("SiteHeader muestra hasta 3 accesos rápidos de redes sociales en la barra superior", async () => {
    const { SiteHeader } = await import("@/components/SiteHeader");
    const qc = new QueryClient();
    const html = renderToString(
      <QueryClientProvider client={qc}>
        <SiteHeader />
      </QueryClientProvider>,
    );

    expect(html).toContain("https://www.instagram.com/will_design2020/");
    expect(html).toContain("https://share.google/libEY9KYSQgYirKkF");
    expect(html).toContain("https://www.tiktok.com/@willdesign202");
    // La cuarta red se reserva para el menú móvil, el footer y /contacto
    expect(html).not.toContain("https://youtube.com/@willdesign3d");
  });

  it("SiteFooter sincroniza enlaces personalizados del menú de navegación", async () => {
    const { SiteFooter } = await import("@/components/SiteFooter");
    const qc = new QueryClient();
    qc.setQueryData(
      ["menu_items"],
      [
        {
          id: "m-cotizador",
          parent_id: null,
          label: "Cotizador 3D",
          slug: "cotizador",
          display_order: 1,
          target_kind: "page",
          category_id: null,
          brand_id: null,
          attribute_value_id: null,
          service_anchor: null,
          custom_url: null,
          site_page: "/contacto#cotizador",
          children: [],
        },
        {
          id: "m-ext",
          parent_id: null,
          label: "Guía PDF",
          slug: "guia-pdf",
          display_order: 2,
          target_kind: "url",
          category_id: null,
          brand_id: null,
          attribute_value_id: null,
          service_anchor: null,
          custom_url: "https://ejemplo.com/guia",
          site_page: null,
          children: [],
        },
      ],
    );

    const html = renderToString(
      <QueryClientProvider client={qc}>
        <SiteFooter />
      </QueryClientProvider>,
    );

    expect(html).toContain("Explorar");
    expect(html).toContain('href="/cotizador"');
    expect(html).toContain("Cotizador 3D");
    expect(html).toContain('href="https://ejemplo.com/guia"');
    expect(html).toContain("Guía PDF");
  });

  it("SiteFooter muestra todos los canales directos con su etiqueta y SiteHeader usa solo el de pedidos rápidos", async () => {
    const { SiteFooter } = await import("@/components/SiteFooter");
    const { SiteHeader } = await import("@/components/SiteHeader");
    const multiChannelContent: Record<string, string> = {
      ...mockSiteContent,
      contact_channels: JSON.stringify([
        {
          id: "wa-1",
          type: "whatsapp",
          label: "WhatsApp",
          value: "573156724474",
          displayValue: "+57 315 672 4474",
          isPrimaryOrder: false,
        },
        {
          id: "wa-2",
          type: "whatsapp",
          label: "WhatsApp Taller",
          value: "573004150204",
          displayValue: "+573004150204",
          isPrimaryOrder: true,
        },
        {
          id: "tel-1",
          type: "phone",
          label: "Teléfono Fijo",
          value: "+576012345678",
          displayValue: "(601) 234 5678",
        },
        {
          id: "mail-1",
          type: "email",
          label: "Correo",
          value: "hola@willdesign3d.com",
          displayValue: "hola@willdesign3d.com",
        },
      ]),
    };

    const qcFooter = new QueryClient();
    qcFooter.setQueryData(["site_content"], multiChannelContent);
    const footerHtml = renderToString(
      <QueryClientProvider client={qcFooter}>
        <SiteFooter />
      </QueryClientProvider>,
    );

    expect(footerHtml).toContain("WhatsApp");
    expect(footerHtml).toContain("+57 315 672 4474");
    expect(footerHtml).toContain("https://wa.me/573156724474");
    expect(footerHtml).toContain("WhatsApp Taller");
    expect(footerHtml).toContain("+573004150204");
    expect(footerHtml).toContain("https://wa.me/573004150204");
    expect(footerHtml).toContain("Teléfono Fijo");
    expect(footerHtml).toContain('href="tel:+576012345678"');
    expect(footerHtml).toContain("Correo");
    expect(footerHtml).toContain('href="mailto:hola@willdesign3d.com"');

    const qcHeader = new QueryClient();
    qcHeader.setQueryData(["site_content"], multiChannelContent);
    const headerHtml = renderToString(
      <QueryClientProvider client={qcHeader}>
        <SiteHeader />
      </QueryClientProvider>,
    );

    expect(headerHtml).toContain("https://wa.me/573004150204");
    expect(headerHtml).not.toContain("https://wa.me/573156724474");
  });

  it("SiteHeader y SiteFooter respetan visibilidad independiente de redes y botones personalizados con fondo animado sin conflicto con tema", async () => {
    const { SiteFooter } = await import("@/components/SiteFooter");
    const { SiteHeader } = await import("@/components/SiteHeader");

    const customContent: Record<string, string> = {
      ...mockSiteContent,
      active_theme_id: "cyberpunk",
      header_social_config: JSON.stringify({
        customized: true,
        headerOrder: ["social-yt", "legacy-instagram", "social-tt", "social-fb"],
        rules: {
          "legacy-instagram": { showInHeader: true, showInFooter: true },
          "social-fb": { showInHeader: false, showInFooter: true },
          "social-tt": { showInHeader: true, showInFooter: true },
          "social-yt": { showInHeader: true, showInFooter: false },
        },
      }),
      header_action_buttons: JSON.stringify([
        {
          id: "header_share",
          kind: "share",
          visible: false,
          display_style: "circle",
          label: "Compartir",
        },
        {
          id: "header_cart",
          kind: "cart",
          visible: true,
          display_style: "circle",
          label: "Carrito",
        },
        {
          id: "header_custom_cta",
          kind: "cotizador",
          visible: true,
          display_style: "pill",
          label: "Cotiza Ya",
          appearance_mode: "custom",
          custom_hex: "#16a34a",
          media_url: "https://cdn.example.com/fondo-animado.webp",
          icon_url: "https://cdn.example.com/icono-animado.gif",
          icon_position: "left",
        },
      ]),
    };

    const qcHeader = new QueryClient();
    qcHeader.setQueryData(["site_content"], customContent);
    const headerHtml = renderToString(
      <QueryClientProvider client={qcHeader}>
        <SiteHeader />
      </QueryClientProvider>,
    );

    // YouTube visible arriba, Facebook oculto arriba
    expect(headerHtml).toContain("https://youtube.com/@willdesign3d");
    expect(headerHtml).not.toContain("https://share.google/libEY9KYSQgYirKkF");
    // Botón Compartir oculto, Carrito visible, botón personalizado con fondo e ícono propio
    expect(headerHtml).not.toContain('aria-label="Compartir"');
    expect(headerHtml).toContain('href="/carrito"');
    expect(headerHtml).toContain("Cotiza Ya");
    expect(headerHtml).toContain("https://cdn.example.com/fondo-animado.webp");
    expect(headerHtml).toContain("https://cdn.example.com/icono-animado.gif");

    const qcFooter = new QueryClient();
    qcFooter.setQueryData(["site_content"], customContent);
    const footerHtml = renderToString(
      <QueryClientProvider client={qcFooter}>
        <SiteFooter />
      </QueryClientProvider>,
    );

    // Facebook visible en el pie, YouTube oculto en el pie
    expect(footerHtml).toContain("https://share.google/libEY9KYSQgYirKkF");
    expect(footerHtml).not.toContain("https://youtube.com/@willdesign3d");
  });
});

