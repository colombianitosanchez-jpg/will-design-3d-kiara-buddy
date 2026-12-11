import { describe, expect, test } from "vitest";
import { getAuthErrorMessage } from "./auth-errors";
import { canManageTeam, getNewPasswordIssue, parseRecoveryLink } from "./team-security";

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
  test("acepta una contraseña alfanumérica de 8 o más caracteres y su confirmación", () => {
    expect(getNewPasswordIssue("Taller3D", "Taller3D")).toBeNull();
    expect(getNewPasswordIssue("Diseño3D26", "Diseño3D26")).toBeNull();
  });

  test("rechaza una contraseña de menos de 8 caracteres", () => {
    expect(getNewPasswordIssue("Abc1234", "Abc1234")).toBe(
      "La contraseña debe tener al menos 8 caracteres.",
    );
  });

  test("rechaza una contraseña sin combinación alfanumérica (solo números o solo letras)", () => {
    expect(getNewPasswordIssue("12345678", "12345678")).toBe(
      "La contraseña debe combinar letras y números.",
    );
    expect(getNewPasswordIssue("abcdefgh", "abcdefgh")).toBe(
      "La contraseña debe combinar letras y números.",
    );
  });

  test("rechaza una contraseña de más de 72 caracteres", () => {
    const password = `A1${"a".repeat(71)}`;
    expect(getNewPasswordIssue(password, password)).toBe(
      "La contraseña no puede superar 72 caracteres.",
    );
  });

  test("rechaza confirmaciones diferentes", () => {
    expect(getNewPasswordIssue("Taller3D2026", "OtraClave99")).toBe(
      "Las contraseñas no coinciden.",
    );
  });

  test("rechaza que la contraseña nueva sea idéntica a la actual", () => {
    expect(getNewPasswordIssue("Taller3D2026", "Taller3D2026", "Taller3D2026")).toBe(
      "La contraseña nueva debe ser diferente de la actual.",
    );
  });
});

describe("detección de enlaces de recuperación (Hash y PKCE)", () => {
  test("detecta flujo PKCE válido con ?code=", () => {
    expect(parseRecoveryLink("?code=pkce-code-123", "")).toEqual({
      kind: "pkce",
      code: "pkce-code-123",
    });
  });

  test("detecta flujo implícito válido con #type=recovery", () => {
    expect(parseRecoveryLink("", "#access_token=jwt123&type=recovery")).toEqual({
      kind: "hash",
    });
  });

  test("marca como inválido un enlace vacío o de otro tipo", () => {
    expect(parseRecoveryLink("", "")).toEqual({ kind: "invalid" });
    expect(parseRecoveryLink("", "#access_token=jwt123&type=signup")).toEqual({
      kind: "invalid",
    });
  });

  test("captura errores explícitos en query o hash como enlace inválido", () => {
    expect(
      parseRecoveryLink(
        "",
        "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
      ),
    ).toEqual({
      kind: "invalid",
      errorMessage: "Email link is invalid or has expired",
    });
  });
});

describe("traducción de errores de Brevo/SMTP y autenticación", () => {
  test("traduce errores de envío SMTP / Brevo tanto en Error como en objetos planos", () => {
    expect(getAuthErrorMessage(new Error("Error sending recovery email"))).toBe(
      "No pudimos enviar el correo. Revisa el remitente y la configuración SMTP de Brevo en Supabase.",
    );
    expect(
      getAuthErrorMessage({ message: "535 Authentication failed on smtp-relay.brevo.com" }),
    ).toBe(
      "No pudimos enviar el correo. Revisa el remitente y la configuración SMTP de Brevo en Supabase.",
    );
  });

  test("traduce errores de cuota y límite de envío", () => {
    expect(getAuthErrorMessage(new Error("Email rate limit exceeded"))).toBe(
      "Se alcanzó el límite temporal o cuota de envío de correos. Espera unos minutos antes de reintentar.",
    );
    expect(getAuthErrorMessage(new Error("SMTP daily quota exceeded"))).toBe(
      "Se alcanzó el límite temporal o cuota de envío de correos. Espera unos minutos antes de reintentar.",
    );
  });

  test("traduce enlaces expirados, PKCE sin verificador y contraseñas repetidas", () => {
    expect(getAuthErrorMessage(new Error("Email link is invalid or has expired"))).toBe(
      "El enlace de recuperación expiró, ya fue usado o se abrió en un navegador distinto. Solicita uno nuevo.",
    );
    expect(
      getAuthErrorMessage(new Error("both auth code and code verifier should be non-empty")),
    ).toBe(
      "El enlace de recuperación expiró, ya fue usado o se abrió en un navegador distinto. Solicita uno nuevo.",
    );
    expect(
      getAuthErrorMessage(new Error("New password should be different from the old password")),
    ).toBe("La contraseña nueva debe ser diferente de la anterior.");
  });
});
