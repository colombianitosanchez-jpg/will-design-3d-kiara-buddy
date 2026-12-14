import { createFileRoute } from "@tanstack/react-router";
import { processPaymentWebhook } from "@/lib/payment-webhook.server";

export const Route = createFileRoute("/api/public/hooks/payment-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env["PAYMENT_WEBHOOK_SECRET"];
        const rawBody = await request.text();
        const signature = request.headers.get("x-payment-signature");

        const [{ supabaseAdmin }, { notifyTelegramPaymentConfirmed, notifyTelegramPaymentRejected }] = await Promise.all([
          import("@/integrations/supabase/client.server"),
          import("@/lib/telegram.server"),
        ]);

        const result = await processPaymentWebhook({
          rawBody,
          signature,
          secret,
          supabaseAdmin: supabaseAdmin as never,
          notifyTelegram: notifyTelegramPaymentConfirmed,
          notifyRejected: notifyTelegramPaymentRejected,
        });

        if (typeof result.body === "string") {
          return new Response(result.body, { status: result.status });
        }
        return Response.json(result.body, { status: result.status });
      },
    },
  },
});

