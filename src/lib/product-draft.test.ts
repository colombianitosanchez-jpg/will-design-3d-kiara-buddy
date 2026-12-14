import { describe, expect, it } from "vitest";
import {
  EDIT_PRODUCT_DRAFT_PREFIX,
  NEW_PRODUCT_DRAFT_KEY,
  clearProductDraft,
  getProductDraftKey,
  readProductDraft,
  sanitizeProductDraft,
  writeProductDraft,
} from "./product-draft";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("product draft isolation", () => {
  it("separates draft keys for new creation and per-product edits", () => {
    expect(getProductDraftKey()).toBe(NEW_PRODUCT_DRAFT_KEY);
    expect(getProductDraftKey(undefined)).toBe(NEW_PRODUCT_DRAFT_KEY);
    expect(getProductDraftKey("   ")).toBe(NEW_PRODUCT_DRAFT_KEY);
    expect(getProductDraftKey("prod-123")).toBe(`${EDIT_PRODUCT_DRAFT_PREFIX}prod-123`);
  });

  it("strips any leaked product id from new product drafts", () => {
    const sanitized = sanitizeProductDraft({ id: "prod-123", name: "Filamento" }, null);
    expect(sanitized.id).toBeUndefined();
    expect(sanitized.name).toBe("Filamento");

    const editSanitized = sanitizeProductDraft({ id: "old", name: "Editado" }, "prod-456");
    expect(editSanitized.id).toBe("prod-456");
  });

  it("prevents editing prod-123 from overwriting or leaking id into new product creation", () => {
    const storage = createMemoryStorage();

    const editKey = writeProductDraft(storage, { id: "prod-123", name: "Impresora K1" }, "prod-123");
    expect(editKey).toBe("will3d.product.draft.edit.prod-123");

    // Simulate opening "+ Nuevo Producto" immediately after editing prod-123
    const newDraftBeforeWrite = readProductDraft<{ id?: string; name?: string }>(storage, null);
    expect(newDraftBeforeWrite).toBeNull();

    // Even if a corrupted new draft had an id stored, readProductDraft forces id: undefined
    storage.setItem(NEW_PRODUCT_DRAFT_KEY, JSON.stringify({ id: "prod-123", name: "Nuevo" }));
    const sanitizedNewRead = readProductDraft<{ id?: string; name?: string }>(storage, undefined);
    expect(sanitizedNewRead?.id).toBeUndefined();
    expect(sanitizedNewRead?.name).toBe("Nuevo");

    // Clearing the new draft leaves prod-123 edit draft intact
    clearProductDraft(storage, null);
    expect(storage.getItem(NEW_PRODUCT_DRAFT_KEY)).toBeNull();
    const preservedEdit = readProductDraft<{ id?: string; name?: string }>(storage, "prod-123");
    expect(preservedEdit?.id).toBe("prod-123");
    expect(preservedEdit?.name).toBe("Impresora K1");

    clearProductDraft(storage, "prod-123");
    expect(storage.getItem("will3d.product.draft.edit.prod-123")).toBeNull();
  });
});
