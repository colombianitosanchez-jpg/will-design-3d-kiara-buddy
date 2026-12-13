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
});

