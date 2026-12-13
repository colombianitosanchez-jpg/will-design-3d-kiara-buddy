import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/pedidos")({
  beforeLoad: () => {
    throw redirect({ to: "/panel/pedidos", replace: true });
  },
});

