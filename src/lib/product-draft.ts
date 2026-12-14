export const NEW_PRODUCT_DRAFT_KEY = "will3d.product.draft.new";
export const EDIT_PRODUCT_DRAFT_PREFIX = "will3d.product.draft.edit.";

export function getProductDraftKey(productId?: string | null): string {
  const trimmed = typeof productId === "string" ? productId.trim() : "";
  return trimmed ? `${EDIT_PRODUCT_DRAFT_PREFIX}${trimmed}` : NEW_PRODUCT_DRAFT_KEY;
}

export function sanitizeProductDraft<T extends { id?: string | null }>(
  draft: T,
  targetProductId?: string | null,
): T {
  const trimmed = typeof targetProductId === "string" ? targetProductId.trim() : "";
  if (!trimmed) {
    return { ...draft, id: undefined };
  }
  return { ...draft, id: trimmed };
}

export function readProductDraft<T extends { id?: string | null }>(
  storage: Pick<Storage, "getItem"> | null | undefined,
  productId?: string | null,
): Partial<T> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(getProductDraftKey(productId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return sanitizeProductDraft(parsed as Partial<T>, productId);
  } catch {
    return null;
  }
}

export function writeProductDraft<T extends { id?: string | null }>(
  storage: Pick<Storage, "setItem"> | null | undefined,
  draft: T,
  productId?: string | null,
): string | null {
  if (!storage) return null;
  const resolvedId = productId ?? draft.id ?? null;
  const key = getProductDraftKey(resolvedId);
  try {
    const payload = sanitizeProductDraft(draft, resolvedId);
    storage.setItem(key, JSON.stringify(payload));
    return key;
  } catch {
    return null;
  }
}

export function clearProductDraft(
  storage: Pick<Storage, "removeItem"> | null | undefined,
  ...productIds: Array<string | null | undefined>
): void {
  if (!storage) return;
  const keys = new Set<string>(
    productIds.length > 0
      ? productIds.map((id) => getProductDraftKey(id))
      : [NEW_PRODUCT_DRAFT_KEY],
  );
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}
