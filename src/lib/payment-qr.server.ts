import { paymentQrPath } from "./payment-qr";

const LEADING_UUID_PREFIX_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-)+/i;
const MAX_QR_FILENAME_LENGTH = 80;

/** Generate a fresh `qr/<uuid>-<filename>` path without accumulating prior UUID prefixes. */
export function buildRotatedQrPath(oldPath: string): string {
  const rawName = oldPath.split("/").pop()?.trim() || "qr.png";
  const withoutUuids = rawName.replace(LEADING_UUID_PREFIX_RE, "");
  const cleanName = !withoutUuids || withoutUuids.startsWith(".")
    ? `qr${withoutUuids || ".png"}`
    : withoutUuids;
  let boundedName = cleanName;
  if (cleanName.length > MAX_QR_FILENAME_LENGTH) {
    const dotIdx = cleanName.lastIndexOf(".");
    const hasExt = dotIdx > 0 && cleanName.length - dotIdx <= 10;
    const ext = hasExt ? cleanName.slice(dotIdx) : "";
    const stem = hasExt ? cleanName.slice(0, dotIdx) : cleanName;
    boundedName = `${stem.slice(0, MAX_QR_FILENAME_LENGTH - ext.length)}${ext}`;
  }
  return `qr/${crypto.randomUUID()}-${boundedName}`;
}

/** Copy before retiring the old object, preserving the QR for reactivation. */
export async function rotatePaymentQr(raw: string | null): Promise<string | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const backendUrl = process.env["SUPABASE_URL"] || import.meta.env.VITE_SUPABASE_URL;
  const oldPath = paymentQrPath(raw, backendUrl);
  if (!oldPath) return raw;
  const storage = supabaseAdmin.storage.from("site-media");
  const newPath = buildRotatedQrPath(oldPath);
  const { error: copyError } = await storage.copy(oldPath, newPath);
  if (copyError) throw new Error("No pudimos renovar el QR. Intenta de nuevo.");
  // Persist only the path-bearing reference. Private previews require a fresh role check.
  return storage.getPublicUrl(newPath).data.publicUrl;
}

export async function removePaymentQr(raw: string | null, excludedMethodId?: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const backendUrl = process.env["SUPABASE_URL"] || import.meta.env.VITE_SUPABASE_URL;
  const path = paymentQrPath(raw, backendUrl);
  if (!path) return;
  // A QR may have been reused by several methods. Move their references before
  // removing the old object, otherwise disabling one would break the others.
  const { data: methods, error: listError } = await supabaseAdmin.from("payment_methods").select("id, qr_image_url");
  if (listError) throw new Error("No pudimos comprobar los métodos que usan este QR.");
  const shared = (methods ?? []).filter((method) => method.id !== excludedMethodId && paymentQrPath(method.qr_image_url, backendUrl) === path);
  if (shared.length) {
    const replacement = await rotatePaymentQr(raw);
    const { error: updateError } = await supabaseAdmin.from("payment_methods")
      .update({ qr_image_url: replacement }).in("id", shared.map((method) => method.id));
    if (updateError) throw new Error("No pudimos conservar el QR en los otros métodos.");
  }
  const { error } = await supabaseAdmin.storage.from("site-media").remove([path]);
  if (error) throw new Error("El método cambió, pero no pudimos retirar el QR anterior. Reintenta la operación.");
}

/** Active-method check on every request; no redirect and no signed URL exposed. */
export async function servePaymentQr(id: string): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: method, error } = await supabaseAdmin.from("payment_methods")
    .select("qr_image_url").eq("id", id).eq("is_active", true).maybeSingle();
  if (error) return new Response("No disponible", { status: 503, headers });
  const path = paymentQrPath(method?.qr_image_url, process.env["SUPABASE_URL"] || import.meta.env.VITE_SUPABASE_URL);
  if (!path) return new Response("No disponible", { status: 404, headers });
  const { data: image, error: downloadError } = await supabaseAdmin.storage.from("site-media").download(path);
  if (downloadError || !image) return new Response("No disponible", { status: 404, headers });
  if (!image.type.startsWith("image/")) return new Response("No disponible", { status: 415, headers });
  return new Response(image, { headers: { ...headers, "Content-Type": image.type, "Content-Disposition": "attachment; filename=\"qr\"" } });
}