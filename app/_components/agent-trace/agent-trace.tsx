import { HugeiconsIcon } from "@hugeicons/react";
import { WorkflowSquare03Icon } from "@hugeicons/core-free-icons";

import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { cn } from "@/components/utils";

import type {
  TraceGroup,
  TraceStep,
  TraceStepDetail,
  TraceStepStatus,
} from "./types";

/*
 * Progreso de uno o más agentes, sobre el `Trace` de shadcn (Decisión 8).
 *
 * No conoce herramientas: recibe grupos de pasos ya descritos. Cada paso es
 * una línea con un punto de estado y su texto; al expandirlo muestra el
 * nombre real de la herramienta, los parámetros y el resultado crudo, como
 * texto en un `<pre>` (nunca HTML).
 */

const DOT_CLASSES: Record<TraceStepStatus, string> = {
  pending: "bg-muted-foreground/40",
  ok: "bg-success",
  error: "bg-destructive",
};

const STATUS_LABELS: Record<TraceStepStatus, string> = {
  pending: "En curso",
  ok: "Completado",
  error: "Con error",
};

export function StatusDot({ status }: { status: TraceStepStatus }) {
  return (
    <span
      data-status={status}
      className={cn("size-2 rounded-full", DOT_CLASSES[status])}
    />
  );
}

function formatJson(value: unknown): string {
  if (value === undefined) return "—";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

// Las etiquetas usan `/80` y no `/70`: sobre la tarjeta oscura, `/70` queda en
// 4.1:1 y no llega a WCAG AA (4.5:1); `/80` da 5:1 (app/theme-contrast.test.ts).
export function TraceStepDetails({ detail }: { detail: TraceStepDetail }) {
  return (
    <dl className="grid gap-2 font-mono text-xs text-muted-foreground">
      <div>
        <dt className="text-muted-foreground/80">herramienta</dt>
        <dd>{detail.toolName}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground/80">parámetros</dt>
        <dd>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">
            {formatJson(detail.input)}
          </pre>
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground/80">resultado</dt>
        <dd>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">
            {formatJson(detail.result)}
          </pre>
        </dd>
      </div>
    </dl>
  );
}

function StepRow({ step }: { step: TraceStep }) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger aria-label={`${step.text} (${STATUS_LABELS[step.status]})`}>
        <TraceLine
          status={
            step.status === "pending"
              ? "running"
              : step.status === "error"
                ? "error"
                : undefined
          }
        >
          <TraceIcon>
            <StatusDot status={step.status} />
          </TraceIcon>
          <TraceTitle>{step.text}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <TraceStepDetails detail={step.detail} />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

type AgentTraceProps = {
  groups: TraceGroup[];
  /** Muestra el título de cada grupo; con un solo agente suele sobrar. */
  showGroupTitles?: boolean;
};

export function AgentTrace({ groups, showGroupTitles = false }: AgentTraceProps) {
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.id} className="flex flex-col gap-2">
          {showGroupTitles ? (
            <p className="text-xs font-medium text-muted-foreground">
              {group.title}
            </p>
          ) : null}
          <Trace>
            {group.steps.map((step) => (
              <StepRow key={step.id} step={step} />
            ))}
          </Trace>
        </div>
      ))}
    </div>
  );
}

function countSteps(groups: TraceGroup[]): number {
  return groups.reduce((total, group) => total + group.steps.length, 0);
}

type AgentTraceSummaryProps = {
  groups: TraceGroup[];
  /** Duración ya formateada (por ejemplo, `12.4 s`); se omite si es `null`. */
  duration: string | null;
  showGroupTitles?: boolean;
};

/**
 * Línea colapsada "Cómo se obtuvo · N pasos · X s" que, al expandirse,
 * muestra los pasos. Va al pie de la respuesta final.
 */
export function AgentTraceSummary({
  groups,
  duration,
  showGroupTitles,
}: AgentTraceSummaryProps) {
  const steps = countSteps(groups);
  const parts = [
    `${steps} ${steps === 1 ? "paso" : "pasos"}`,
    ...(duration ? [duration] : []),
  ];

  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <HugeiconsIcon icon={WorkflowSquare03Icon} strokeWidth={1.75} />
          </TraceIcon>
          <TraceTitle>Cómo se obtuvo</TraceTitle>
          <TraceDescription>· {parts.join(" · ")}</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {steps === 0 ? (
          <p className="text-sm">El agente respondió sin consultar herramientas.</p>
        ) : (
          <AgentTrace groups={groups} showGroupTitles={showGroupTitles} />
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
