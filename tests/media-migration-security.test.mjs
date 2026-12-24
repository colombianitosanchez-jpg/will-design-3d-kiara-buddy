import { describe, expect, it } from "vitest";
import { MEDIA_COLUMNS, readBoundedMedia, validateMediaSource } from "../selfhost/media-migration-security.mjs";
const origin = "https://source-project.supabase.co";
describe("selfhost media migration confinement", () => {
  it("never scans customer submissions as migration instructions", () => {
    expect(MEDIA_COLUMNS.orders).toBeUndefined();
    expect(MEDIA_COLUMNS.quotes).toBeUndefined();
    expect(MEDIA_COLUMNS.payment_methods).toBeUndefined();
    expect(MEDIA_COLUMNS.products).not.toContain("description");
  });
  it("accepts only the explicitly selected source and media buckets", () => {
    expect(validateMediaSource(`${origin}/storage/v1/object/sign/product-images/folder/file.png?token=old`, origin))
      .toEqual({ bucket: "product-images", path: "folder/file.png" });
    expect(validateMediaSource(`https://attacker.supabase.co/storage/v1/object/public/site-media/file.png`, origin)).toBeNull();
    expect(validateMediaSource(`${origin}/storage/v1/object/public/quote-files/private.stl`, origin)).toBeNull();
    expect(validateMediaSource(`${origin}/storage/v1/object/public/site-media/qr/private.png`, origin)).toBeNull();
  });
  it("rejects encoded traversal and ambiguous paths", () => {
    for (const path of ["folder/%2e%2e%2ffile.png", "%252e%252e/file.png", "folder//file.png", "folder/%5cfile.png", "folder/%00file.png"]) {
      expect(validateMediaSource(`${origin}/storage/v1/object/public/site-media/${path}`, origin)).toBeNull();
    }
  });
  it("rejects nonmedia content and oversized streaming downloads", async () => {
    await expect(readBoundedMedia(new Response("script", { headers: { "content-type": "text/html" } }))).rejects.toThrow(/Tipo/);
    await expect(readBoundedMedia(new Response("123456", { headers: { "content-type": "image/png" } }), 5)).rejects.toThrow(/grande/);
    expect((await readBoundedMedia(new Response("image", { headers: { "content-type": "image/png" } }))).size).toBe(5);
  });
});