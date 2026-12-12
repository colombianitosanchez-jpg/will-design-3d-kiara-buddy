import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

export const Route = createFileRoute("/api/public/payment-qr/$id")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!z.string().uuid().safeParse(params.id).success) {
          return new Response("No disponible", { status: 404, headers: { "Cache-Control": "no-store" } });
        }
        const { servePaymentQr } = await import("@/lib/payment-qr.server");
        return servePaymentQr(params.id);
      },
    },
  },
});