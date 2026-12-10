import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import type { AuthError, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { getAuthErrorMessage } from "@/lib/auth-errors";
import { getNewPasswordIssue } from "@/lib/team-security";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Nueva contraseña · Will Design 3D" },
      { name: "description", content: "Establece una contraseña nueva para tu cuenta privada del equipo." },
      { name: "robots", content: "noindex, nofollow" },
      { property: "og:title", content: "Nueva contraseña · Will Design 3D" },
      { property: "og:description", content: "Completa de forma segura la recuperación de tu cuenta." },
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
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (params.get("type") !== "recovery") {
      setStatus("invalid");
      return;
    }

    const timer = window.setTimeout(() => {
      if (active && !verified) setStatus("invalid");
    }, 6000);

    const markReady = () => {
      if (!active) return;
      verified = true;
      window.clearTimeout(timer);
      setStatus("ready");
    };

    const { data: authListener } = supabase.auth.onAuthStateChange((event: string, session: Session | null) => {
      if (
        session &&
        (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN" || event === "INITIAL_SESSION")
      ) {
        markReady();
      }
    });

    void supabase.auth.getSession().then(({ data, error: sessionError }: { data: { session: Session | null }; error: AuthError | null }) => {
      if (!active) return;
      if (data.session) markReady();
      else if (sessionError) {
        window.clearTimeout(timer);
        setError(getAuthErrorMessage(sessionError));
        setStatus("invalid");
      }
    });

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
      <div className="mx-auto flex min-h-[70vh] max-w-md items-center justify-center px-4 text-sm text-muted-foreground">
        Verificando el enlace de recuperación…
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[75vh] w-full max-w-md items-center px-4 py-10">
      <Card className="w-full rounded-3xl">
        <CardHeader>
          <CardTitle className="text-2xl font-black">
            {status === "success" ? "Contraseña actualizada" : "Crear contraseña nueva"}
          </CardTitle>
          <CardDescription>
            {status === "invalid"
              ? "Este enlace no es válido, ya fue utilizado o caducó."
              : status === "success"
                ? "Tu cuenta ya está protegida con la contraseña nueva."
                : "Escribe y confirma tu nueva contraseña para terminar."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {status === "success" ? (
            <div className="space-y-5 text-center" role="status">
              <CheckCircle2 className="mx-auto h-12 w-12 text-[var(--brand-teal-deep)]" />
              <Button asChild className="w-full">
                <Link to="/panel">Entrar al panel</Link>
              </Button>
            </div>
          ) : status === "invalid" ? (
            <div className="space-y-3">
              {error && (
                <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button asChild className="w-full">
                <Link to="/recuperar-contrasena">Solicitar otro enlace</Link>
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
                <p className="text-xs text-muted-foreground">Entre 8 y 72 caracteres.</p>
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
                <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" disabled={saving} className="w-full">
                {saving ? "Guardando…" : "Guardar contraseña nueva"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
