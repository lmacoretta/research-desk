import type { ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Analytics01Icon,
  InformationCircleIcon,
} from "@hugeicons/core-free-icons";

import { Section } from "@/app/_components/section";
import type {
  MarketDataAnswer,
  VerifiedDataPoint,
} from "@/lib/agents/market-data/output-schema";

import { formatProvider, formatTime, formatValue } from "./format";

/*
 * Respuesta final verificada (Decisión 8 del design).
 *
 * Todo lo que viene del modelo (resumen, etiquetas, motivos) se renderiza
 * como nodo de texto de React: sin HTML, markdown, links ni imágenes.
 */

function sourceLine(point: VerifiedDataPoint): string {
  const { provider, endpoint, fetchedAt } = point.source;
  const time = formatTime(fetchedAt);
  return [formatProvider(provider), endpoint, ...(time ? [time] : [])].join(" · ");
}

function Metric({ point }: { point: VerifiedDataPoint }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="flex min-w-0 items-baseline gap-1.5 text-sm text-muted-foreground">
        <span className="font-mono text-xs text-foreground">{point.ticker}</span>
        <span className="min-w-0 truncate" title={point.label}>
          {point.label}
        </span>
      </dt>
      <dd className="flex flex-col gap-1">
        <span className="font-mono text-2xl font-medium tracking-tight tabular-nums">
          {formatValue(point.value, point.unit)}
        </span>
        <span className="text-xs text-muted-foreground/80">{sourceLine(point)}</span>
      </dd>
    </div>
  );
}

type AnswerCardProps = {
  answer: MarketDataAnswer;
  /** Pie de la tarjeta: los pasos colapsados. */
  footer?: ReactNode;
};

export function AnswerCard({ answer, footer }: AnswerCardProps) {
  const { summary, dataPoints, unavailable, isPartial } = answer;

  return (
    <Section icon={Analytics01Icon} title="Respuesta">
      <div className="flex flex-col gap-6">
        {isPartial ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <HugeiconsIcon icon={InformationCircleIcon} size={14} strokeWidth={1.75} aria-hidden />
            Respuesta parcial: el agente llegó al límite de pasos y puede faltar
            información.
          </p>
        ) : null}

        <p className="text-base leading-relaxed whitespace-pre-wrap">{summary}</p>

        {dataPoints.length > 0 ? (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            {dataPoints.map((point) => (
              <Metric key={`${point.toolCallId}:${point.label}`} point={point} />
            ))}
          </dl>
        ) : null}

        {unavailable.length > 0 ? (
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">No disponible: </span>
            {unavailable
              .map((item) => `${item.label} (${item.reason})`)
              .join("; ")}
          </p>
        ) : null}

        {footer ? <div className="border-t pt-4">{footer}</div> : null}
      </div>
    </Section>
  );
}
