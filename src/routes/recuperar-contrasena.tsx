import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, MailCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { getAuthErrorMessage } from "@/lib/auth-errors";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/recuperar-contrasena")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Recuperar contraseña · Will Design 3D" },
      { name: "description", content: "Solicita un enlace privado para recuperar el acceso al panel del equipo." },
      { name: "robots", content: "noindex, nofollow" },
      { property: "og:title", content: "Recuperar contraseña · Will Design 3D" },
      { property: "og:description", content: "Recupera de forma segura el acceso al panel del equipo." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: RecoveryPage,
});

function RecoveryPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setLoading(false);
    if (resetError) {
      setError(getAuthErrorMessage(resetError));
      return;
    }
    setSent(true);
  }

  return (
    <div className="mx-auto flex min-h-[75vh] w-full max-w-md items-center px-4 py-10">
      <Card className="w-full rounded-3xl">
        <CardHeader>
          <CardTitle className="text-2xl font-black">Recuperar contraseña</CardTitle>
          <CardDescription>
            Te enviaremos un enlace para crear una contraseña nueva y volver al panel.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sent ? (
            <div className="space-y-5 text-center" role="status">
              <MailCheck className="mx-auto h-12 w-12 text-[var(--brand-teal-deep)]" />
              <div className="space-y-2">
                <h2 className="text-lg font-bold">Revisa tu correo</h2>
                <p className="text-sm text-muted-foreground">
                  Si la cuenta existe, recibirás el enlace en unos minutos. Revisa también el correo no deseado.
                </p>
              </div>
              <Button asChild className="w-full">
                <Link to="/login">Volver a iniciar sesión</Link>
              </Button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="recovery-email">Correo de la cuenta</Label>
                <Input
                  id="recovery-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="tu-correo@empresa.com"
                />
              </div>
              {error && (
                <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" disabled={loading} className="w-full">
                {loading ? "Enviando…" : "Enviar enlace de recuperación"}
              </Button>
            </form>
          )}
          <Button asChild variant="ghost" className="mt-4 w-full">
            <Link to="/login">
              <ArrowLeft /> Volver al acceso
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
