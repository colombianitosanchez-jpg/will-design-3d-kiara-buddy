import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/live")({
  ssr: false,
  beforeLoad: () => {
    throw redirect({ to: "/panel/contenido" });
  },
  head: () => ({
    meta: [
      { title: "Transmisión en vivo · Panel Will Design 3D" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: () => null,
});
