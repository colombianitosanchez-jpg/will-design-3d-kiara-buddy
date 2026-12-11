function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const raw = (error as { message?: unknown }).message;
    if (typeof raw === "string" && raw.trim()) return raw;
  }
  return String(error ?? "Error desconocido");
}

export function getAuthErrorMessage(error: unknown): string {
  const message = extractErrorMessage(error);
  const normalized = message.toLowerCase();

  if (normalized.includes("invalid login credentials")) {
    return "Correo o contraseña incorrectos.";
  }
  if (normalized.includes("email not confirmed")) {
    return "Tu correo aún no está confirmado. Revisa la bandeja de entrada y el correo no deseado.";
  }
  if (normalized.includes("current password") || normalized.includes("invalid current")) {
    return "La contraseña actual no es correcta.";
  }
  if (
    normalized.includes("same password") ||
    normalized.includes("different from the old password") ||
    normalized.includes("new password should be different")
  ) {
    return "La contraseña nueva debe ser diferente de la anterior.";
  }
  if (
    normalized.includes("rate limit") ||
    normalized.includes("too many") ||
    normalized.includes("quota") ||
    normalized.includes("daily limit")
  ) {
    return "Se alcanzó el límite temporal o cuota de envío de correos. Espera unos minutos antes de reintentar.";
  }
  if (
    normalized.includes("error sending") ||
    normalized.includes("smtp") ||
    normalized.includes("brevo") ||
    normalized.includes("535") ||
    normalized.includes("550") ||
    normalized.includes("sender") ||
    normalized.includes("authentication failed")
  ) {
    return "No pudimos enviar el correo. Revisa el remitente y la configuración SMTP de Brevo en Supabase.";
  }
  if (
    normalized.includes("otp_expired") ||
    normalized.includes("expired") ||
    normalized.includes("invalid token") ||
    normalized.includes("code verifier") ||
    normalized.includes("flow state")
  ) {
    return "El enlace de recuperación expiró, ya fue usado o se abrió en un navegador distinto. Solicita uno nuevo.";
  }
  if (normalized.includes("already registered") || normalized.includes("already exists")) {
    return "Ya existe una cuenta registrada con ese correo.";
  }

  return message;
}
