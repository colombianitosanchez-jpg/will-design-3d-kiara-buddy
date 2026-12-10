export function getAuthErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "Error desconocido");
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
  if (normalized.includes("same password")) {
    return "La contraseña nueva debe ser diferente de la anterior.";
  }
  if (normalized.includes("error sending") || normalized.includes("smtp")) {
    return "No pudimos enviar el correo. Revisa el remitente y la configuración SMTP de Brevo en Supabase.";
  }
  if (normalized.includes("rate limit") || normalized.includes("too many")) {
    return "Se alcanzó el límite temporal de intentos o correos. Espera unos minutos antes de reintentar.";
  }

  return message;
}
