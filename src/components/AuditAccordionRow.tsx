import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, type LucideIcon } from "lucide-react";

export type AuditAccordionRowProps = {
  id?: string;
  badgeNumber?: number;
  icon: LucideIcon;
  title: string;
  summary?: string;
  highlightSummary?: boolean;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
};

/**
 * Fila desplegable con la misma estética visual de `HomeSectionsOrder` ("Contenido del Sitio").
 * - Las filas principales muestran la insignia `#N` en color primario.
 * - Las filas de "CONFIGURACIÓN ADICIONAL" omiten `#N` y conservan ícono + título + chevron.
 */
export function AuditAccordionRow({
  id,
  badgeNumber,
  icon: Icon,
  title,
  summary,
  highlightSummary = false,
  isOpen,
  onToggle,
  children,
}: AuditAccordionRowProps) {
  return (
    <div
      id={id}
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-2xs transition hover:border-border/80"
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        className={`flex cursor-pointer select-none items-center gap-3 p-3.5 transition hover:bg-muted/30 sm:px-4 ${
          isOpen ? "border-b border-border/60 bg-muted/15" : ""
        }`}
      >
        {typeof badgeNumber === "number" && (
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-black text-primary">
            #{badgeNumber}
          </span>
        )}

        <span className="flex min-w-0 flex-1 items-center gap-2.5 text-sm font-bold text-foreground">
          <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{title}</span>
        </span>

        {summary && (
          <span
            className={`hidden shrink-0 text-xs tabular-nums sm:inline ${
              highlightSummary ? "font-semibold text-[var(--brand-orange)]" : "text-muted-foreground"
            }`}
          >
            {summary}
          </span>
        )}

        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${
            isOpen ? "rotate-180 text-primary" : ""
          }`}
        />
      </div>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            key="accordion-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="space-y-4 p-4 sm:p-5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
