import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/media/$bucket/$")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const { servePublicMedia } = await import("@/lib/public-media.server");
        return servePublicMedia(params.bucket, params._splat ?? "");
      },
    },
  },
});
