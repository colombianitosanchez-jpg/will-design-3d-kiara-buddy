import { supabase } from "@/integrations/supabase/client";

/** Uses the caller's session: storage checks active membership on every request. */
export async function fetchQuoteFile(path: string): Promise<Blob> {
  const { data, error } = await supabase.storage
    .from("quote-files")
    .download(path, {}, { cache: "no-store" });
  if (error || !data) {
    throw new Error("No se pudo descargar el archivo. Comprueba que conservas acceso al equipo.");
  }
  return data;
}

/** Local file delivery only; no reusable storage credential leaves the request. */
export async function saveQuoteFile(blob: Blob, filename: string): Promise<void> {
  const file = new File([blob], filename, { type: blob.type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}