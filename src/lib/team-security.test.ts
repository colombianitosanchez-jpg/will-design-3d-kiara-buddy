import { describe, expect, test } from "vitest";
import { canManageTeam, getNewPasswordIssue } from "./team-security";

describe("seguridad de la gestión del equipo", () => {
  test("solo un Super Admin activo puede crear cuentas y cambiar permisos", () => {
    expect(canManageTeam("super_admin", true)).toBe(true);
  });

  test("un Super Admin inactivo no puede gestionar el equipo", () => {
    expect(canManageTeam("super_admin", false)).toBe(false);
  });

  test("un empleado activo no puede gestionar el equipo", () => {
    expect(canManageTeam("empleado", true)).toBe(false);
  });

  test("una cuenta pendiente no puede gestionar el equipo", () => {
    expect(canManageTeam("pending", false)).toBe(false);
  });
});

describe("validación de contraseñas nuevas", () => {
  test("acepta una contraseña de 8 caracteres y su confirmación", () => {
    expect(getNewPasswordIssue("12345678", "12345678")).toBeNull();
  });

  test("rechaza una contraseña de menos de 8 caracteres", () => {
    expect(getNewPasswordIssue("1234567", "1234567")).toBe(
      "La contraseña debe tener al menos 8 caracteres.",
    );
  });

  test("rechaza una contraseña de más de 72 caracteres", () => {
    const password = "a".repeat(73);
    expect(getNewPasswordIssue(password, password)).toBe(
      "La contraseña no puede superar 72 caracteres.",
    );
  });

  test("rechaza confirmaciones diferentes", () => {
    expect(getNewPasswordIssue("12345678", "87654321")).toBe("Las contraseñas no coinciden.");
  });
});
