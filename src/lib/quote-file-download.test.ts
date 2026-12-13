import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ download: vi.fn(), from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { storage: { from: mocks.from } },
}));

import { fetchQuoteFile, saveQuoteFile } from "./quote-file-download";

describe("authenticated quote attachments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.from.mockReturnValue({ download: mocks.download });
  });

  it("downloads through the current session without generating bearer links or using cache", async () => {
    const file = new Blob(["customer design"], { type: "application/octet-stream" });
    mocks.download.mockResolvedValue({ data: file, error: null });
    expect(await fetchQuoteFile("quote/design.stl")).toBe(file);
    expect(mocks.from).toHaveBeenCalledWith("quote-files");
    expect(mocks.download).toHaveBeenCalledWith("quote/design.stl", {}, { cache: "no-store" });
  });

  it("requests authorization again after removal instead of reusing the previous file link", async () => {
    mocks.download.mockResolvedValueOnce({ data: new Blob(["design"]), error: null });
    await fetchQuoteFile("quote/design.stl");
    mocks.download.mockResolvedValueOnce({ data: null, error: { message: "access denied" } });
    await expect(fetchQuoteFile("quote/design.stl")).rejects.toThrow("conservas acceso");
    expect(mocks.download).toHaveBeenCalledTimes(2);
  });

  it("does not reveal provider errors or return files on failed authorization", async () => {
    mocks.download.mockResolvedValue({ data: null, error: { message: "private schema details" } });
    await expect(fetchQuoteFile("quote/design.stl")).rejects.toThrow(
      "No se pudo descargar el archivo. Comprueba que conservas acceso al equipo.",
    );
  });

  it("delivers received bytes as a local download and revokes the local URL", async () => {
    vi.useFakeTimers();
    const link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { appendChild: vi.fn() } });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-file");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    try {
      const blob = new Blob(["design"]);
      await saveQuoteFile(blob, "design.stl");
      expect(create).toHaveBeenCalledWith(blob);
      expect(link.href).toBe("blob:local-file");
      expect(link.download).toBe("design.stl");
      expect(link.click).toHaveBeenCalledOnce();
      expect(revoke).not.toHaveBeenCalled();
      vi.advanceTimersByTime(30_000);
      expect(revoke).toHaveBeenCalledWith("blob:local-file");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});