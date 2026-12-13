import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/clientes")({
  beforeLoad: () => {
    throw redirect({ to: "/panel/pedidos", replace: true });
  },
});

