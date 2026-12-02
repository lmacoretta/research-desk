import { Alert02Icon } from "@hugeicons/core-free-icons";

import { Section } from "@/app/_components/section";

/*
 * Error del sistema (spec agent-chat-ui, "Error de consulta").
 *
 * Nunca se muestra `error.message` crudo: solo un texto fijo y, si el mensaje
 * del servidor la trae, la referencia (`correlationId`) para buscar el
 * detalle en los logs.
 */

const REFERENCE_PATTERN =
  /Referencia:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** Extrae el `correlationId` del mensaje genérico del endpoint. */
export function referenceFrom(error: Error | undefined): string | null {
  return error?.message.match(REFERENCE_PATTERN)?.[1] ?? null;
}

export function ErrorNotice({ reference }: { reference: string | null }) {
  return (
    <Section icon={Alert02Icon} title="Error">
      <div role="alert" className="flex flex-col gap-1 text-sm">
        <p className="text-destructive">
          No pudimos completar la consulta. Probá de nuevo en unos minutos.
        </p>
        {reference ? (
          <p className="text-muted-foreground">
            Referencia: <span className="font-mono text-xs">{reference}</span>
          </p>
        ) : null}
      </div>
    </Section>
  );
}
