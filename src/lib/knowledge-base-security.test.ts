import { describe, expect, it } from "vitest";
import {
  canManageKnowledgeBase,
  deleteKnowledgeBaseSchema,
  normalizeKbCategory,
  saveKnowledgeBaseSchema,
  toggleKnowledgeBaseSchema,
} from "./knowledge-base-security";

describe("knowledge-base security helpers", () => {
  it("allows active empleados and super_admins to manage the knowledge base", () => {
    expect(canManageKnowledgeBase("empleado", true)).toBe(true);
    expect(canManageKnowledgeBase("super_admin", true)).toBe(true);
    expect(canManageKnowledgeBase("admin", true)).toBe(true);
  });

  it("blocks inactive accounts, pending users, and unknown roles", () => {
    expect(canManageKnowledgeBase("empleado", false)).toBe(false);
    expect(canManageKnowledgeBase("super_admin", false)).toBe(false);
    expect(canManageKnowledgeBase("pending", true)).toBe(false);
    expect(canManageKnowledgeBase(null, true)).toBe(false);
    expect(canManageKnowledgeBase(undefined, true)).toBe(false);
  });

  it("validates knowledge base document payloads strictly", () => {
    const valid = saveKnowledgeBaseSchema.parse({
      id: null,
      category: "internal_team",
      title: "  Política de envíos  ",
      content: "  Despachamos en 24 horas hábiles. ",
      is_active: true,
    });
    expect(valid.title).toBe("Política de envíos");
    expect(valid.content).toBe("Despachamos en 24 horas hábiles.");

    expect(() =>
      saveKnowledgeBaseSchema.parse({
        category: "internal_team",
        title: "A",
        content: "Contenido válido",
      }),
    ).toThrow();

    expect(() =>
      saveKnowledgeBaseSchema.parse({
        category: "invalid_scope",
        title: "Título válido",
        content: "Contenido válido",
      }),
    ).toThrow();

    expect(() =>
      saveKnowledgeBaseSchema.parse({
        id: "not-a-uuid",
        category: "all",
        title: "Título válido",
        content: "Contenido válido",
      }),
    ).toThrow();
  });

  it("validates toggle and delete schemas with UUIDs", () => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    expect(toggleKnowledgeBaseSchema.parse({ id, is_active: false })).toEqual({
      id,
      is_active: false,
    });
    expect(deleteKnowledgeBaseSchema.parse({ id })).toEqual({ id });
    expect(() => deleteKnowledgeBaseSchema.parse({ id: "123" })).toThrow();
  });

  it("normalizes unexpected category strings safely", () => {
    expect(normalizeKbCategory("public_web")).toBe("public_web");
    expect(normalizeKbCategory("all")).toBe("all");
    expect(normalizeKbCategory("internal_team")).toBe("internal_team");
    expect(normalizeKbCategory("unknown")).toBe("internal_team");
    expect(normalizeKbCategory(null)).toBe("internal_team");
  });
});
