import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/auth")({
  ssr: false,
  beforeLoad: () => {
    throw redirect({ to: "/login" });
  },
  head: () => ({
    meta: [
      { title: "Acceso al panel · Will Design 3D" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: () => null,
});
