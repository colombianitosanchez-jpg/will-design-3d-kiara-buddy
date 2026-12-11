import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import type { AuthError, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { getAuthErrorMessage } from "@/lib/auth-errors";
import { getNewPasswordIssue, parseRecoveryLink } from "@/lib/team-security";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Nueva contraseña · Will Design 3D" },
      {
        name: "description",
        content: "Establece una contraseña nueva para tu cuenta privada del equipo.",
      },
      { name: "robots", content: "noindex, nofollow" },
      { property: "og:title", content: "Nueva contraseña · Will Design 3D" },
      {
        property: "og:description",
        content: "Completa de forma segura la recuperación de tu cuenta.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ResetPasswordPage,
});

type ResetStatus = "checking" | "ready" | "invalid" | "success";

function ResetPasswordPage() {
  const [status, setStatus] = useState<ResetStatus>("checking");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let verified = false;

    const parsedLink = parseRecoveryLink(window.location.search, window.location.hash);
    if (parsedLink.kind === "invalid" && parsedLink.errorMessage) {
      setError(getAuthErrorMessage(parsedLink.errorMessage));
      setStatus("invalid");
      return;
    }

    const timer = window.setTimeout(() => {
      if (active && !verified) setStatus("invalid");
    }, 5000);

    const markReady = () => {
      if (!active) return;
      verified = true;
      window.clearTimeout(timer);
      setError(null);
      setStatus("ready");
    };

    const failInvalid = (rawError?: unknown) => {
      if (!active || verified) return;
      window.clearTimeout(timer);
      if (rawError) setError(getAuthErrorMessage(rawError));
      setStatus("invalid");
    };

    const { data: authListener } = supabase.auth.onAuthStateChange(
      (event: string, session: Session | null) => {
        if (
          session &&
          (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN" || event === "INITIAL_SESSION")
        ) {
          markReady();
        }
      },
    );

    async function verifySession() {
      if (parsedLink.kind === "pkce") {
        const { data: current } = await supabase.auth.getSession();
        if (!active) return;
        if (current.session) {
          markReady();
          return;
        }

        if (typeof supabase.auth.exchangeCodeForSession === "function") {
          const { data: exchanged, error: exchangeError } =
            await supabase.auth.exchangeCodeForSession(parsedLink.code);
          if (!active) return;
          if (exchanged?.session) {
            markReady();
            return;
          }
          if (exchangeError) {
            const { data: fallbackSession } = await supabase.auth.getSession();
            if (!active) return;
            if (fallbackSession.session) {
              markReady();
            } else {
              failInvalid(exchangeError);
            }
            return;
          }
        }
      }

      const { data, error: sessionError } = (await supabase.auth.getSession()) as {
        data: { session: Session | null };
        error: AuthError | null;
      };
      if (!active) return;
      if (data.session) {
        markReady();
      } else if (sessionError) {
        failInvalid(sessionError);
      }
    }

    void verifySession();

    return () => {
      active = false;
      window.clearTimeout(timer);
      authListener.subscription.unsubscribe();
    };
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const issue = getNewPasswordIssue(password, confirmation);
    if (issue) {
      setError(issue);
      return;
    }

    setSaving(true);
    setError(null);
    const { error: updateError } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (updateError) {
      setError(getAuthErrorMessage(updateError));
      return;
    }
    setStatus("success");
  }

  if (status === "checking") {
    return (
      <div className="mx-auto flex min-h-[75vh] w-full max-w-md items-center px-4 py-10">
        <Card className="w-full rounded-3xl">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-[var(--brand-orange)]" />
            <p className="text-sm font-medium text-muted-foreground">
              Verificando el enlace de recuperación…
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[75vh] w-full max-w-md items-center px-4 py-10">
      <Card className="w-full rounded-3xl">
        <CardHeader
          className={status === "invalid" || status === "success" ? "text-center" : undefined}
        >
          {status === "invalid" && (
            <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
              <AlertTriangle className="h-7 w-7" />
            </div>
          )}
          <CardTitle className="text-2xl font-black">
            {status === "success"
              ? "Contraseña actualizada"
              : status === "invalid"
                ? "Enlace expirado o inválido"
                : "Crear contraseña nueva"}
          </CardTitle>
          <CardDescription>
            {status === "invalid"
              ? "El enlace de recuperación expiró, ya fue utilizado o no es válido."
              : status === "success"
                ? "Tu cuenta ya está protegida con la contraseña nueva. Ya puedes ingresar al panel."
                : "Escribe y confirma tu nueva contraseña para terminar."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {status === "success" ? (
            <div className="space-y-5 text-center" role="status">
              <CheckCircle2 className="mx-auto h-12 w-12 text-[var(--brand-teal-deep)]" />
              <Button asChild className="w-full">
                <Link to="/login">Iniciar sesión en el panel</Link>
              </Button>
            </div>
          ) : status === "invalid" ? (
            <div className="space-y-3">
              {error && (
                <p
                  role="alert"
                  className="rounded-xl bg-destructive/10 p-3 text-center text-sm text-destructive"
                >
                  {error}
                </p>
              )}
              <Button asChild variant="secondary" className="w-full font-semibold">
                <Link to="/recuperar-contrasena">Solicitar nuevo enlace</Link>
              </Button>
              <Button asChild variant="ghost" className="w-full">
                <Link to="/login">Volver al acceso</Link>
              </Button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="reset-new-password">Contraseña nueva</Label>
                <Input
                  id="reset-new-password"
                  type="password"
                  required
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Entre 8 y 72 caracteres, combinando letras y números.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reset-password-confirmation">Repite la contraseña nueva</Label>
                <Input
                  id="reset-password-confirmation"
                  type="password"
                  required
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </div>
              {error && (
                <p
                  role="alert"
                  className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive"
                >
                  {error}
                </p>
              )}
              <Button type="submit" disabled={saving} className="w-full">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {saving ? "Guardando…" : "Guardar contraseña nueva"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
