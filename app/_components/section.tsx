import type { ReactNode } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

import { cn } from "@/components/utils";

/*
 * Contenedor de sección (Decisión 8 del design): fondo gris con un encabezado
 * chico en mayúsculas (ícono + título) y una tarjeta blanca de borde fino
 * adentro, sin sombras fuertes.
 */

type SectionProps = {
  icon: IconSvgElement;
  title: string;
  /** Acción o dato a la derecha del encabezado. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
};

export function Section({
  icon,
  title,
  aside,
  children,
  className,
  contentClassName,
}: SectionProps) {
  return (
    <section className={cn("rounded-2xl border bg-section p-1", className)}>
      <header className="flex items-center gap-2 px-3 pt-2 pb-2.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        <HugeiconsIcon icon={icon} size={16} strokeWidth={1.75} aria-hidden />
        <h2 className="min-w-0 flex-1 truncate">{title}</h2>
        {aside}
      </header>
      <div
        className={cn(
          "rounded-xl border bg-card p-4 text-card-foreground sm:p-5",
          contentClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}
