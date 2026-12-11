import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getAuthErrorMessage } from "@/lib/auth-errors";
import { createTeamMember } from "@/lib/team.functions";
import { getNewPasswordIssue, type TeamMemberRecord, type TeamRole } from "@/lib/team-security";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type CreateTeamMemberDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (member: TeamMemberRecord) => void;
};

export function CreateTeamMemberDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateTeamMemberDialogProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [role, setRole] = useState<TeamRole>("empleado");
  const [sendSetupEmail, setSendSetupEmail] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setPassword("");
    setConfirmation("");
    setRole("empleado");
    setSendSetupEmail(true);
    setError(null);
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const issue = getNewPasswordIssue(password, confirmation);
    if (issue) {
      setError(issue);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const { member } = await createTeamMember({
        data: { email: normalizedEmail, password, role },
      });
      onCreated(member);

      if (sendSetupEmail) {
        let emailError: unknown = null;
        try {
          const { error: resetError } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
            redirectTo: `${window.location.origin}/reset-password`,
          });
          emailError = resetError;
        } catch (thrown) {
          emailError = thrown;
        }

        if (emailError) {
          toast.warning("Cuenta creada, pero el correo no salió", {
            description: `${getAuthErrorMessage(emailError)} La cuenta quedó activa: comparte la contraseña temporal manualmente o reintenta el envío más tarde desde Equipo.`,
            duration: 10000,
          });
        } else {
          toast.success("Cuenta creada y activada", {
            description: "Enviamos un correo para que la persona establezca su propia contraseña.",
          });
        }
      } else {
        toast.success("Cuenta creada y activada", {
          description: "Comparte la contraseña temporal por un canal privado.",
        });
      }
      onOpenChange(false);
    } catch (caught) {
      setError(getAuthErrorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!saving) onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto rounded-3xl border-border bg-card p-6">
        <DialogHeader>
          <DialogTitle className="text-xl font-black">Crear integrante</DialogTitle>
          <DialogDescription>
            La cuenta quedará confirmada y activa. El correo opcional permite reemplazar la clave
            temporal.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-member-email">Correo</Label>
            <Input
              id="new-member-email"
              type="email"
              required
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="persona@empresa.com"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-member-role">Rol</Label>
            <Select value={role} onValueChange={(value) => setRole(value as TeamRole)}>
              <SelectTrigger id="new-member-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="empleado">Empleado · productos y pedidos</SelectItem>
                <SelectItem value="super_admin">Super Admin · control total</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="temporary-password">Clave temporal</Label>
                <Input
                  id="temporary-password"
                  type="password"
                  required
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="temporary-password-confirmation">Repetir clave</Label>
                <Input
                  id="temporary-password-confirmation"
                  type="password"
                  required
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Entre 8 y 72 caracteres, combinando letras y números.
            </p>
          </div>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 text-sm">
            <input
              type="checkbox"
              checked={sendSetupEmail}
              onChange={(event) => setSendSetupEmail(event.target.checked)}
              className="mt-1 h-4 w-4 accent-[var(--brand-wine)]"
            />
            <span>
              <span className="block font-semibold">Enviar correo para establecer contraseña</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Usa el SMTP de Brevo configurado en la autenticación de Supabase.
              </span>
            </span>
          </label>
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? "Creando…" : "Crear y activar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
