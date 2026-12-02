"use client";

import { useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, isToolUIPart } from "ai";
import { Loading03Icon } from "@hugeicons/core-free-icons";

import { AgentTrace, AgentTraceSummary } from "@/app/_components/agent-trace/agent-trace";
import type { TraceGroup } from "@/app/_components/agent-trace/types";
import { Section } from "@/app/_components/section";
import { Trace, TraceLine, TraceTitle } from "@/components/ui/trace";
import type { MarketDataAnswer } from "@/lib/agents/market-data/output-schema";
import type { MarketDataUIMessage } from "@/lib/agents/market-data/ui-message";

import { AnswerCard } from "./answer-card";
import {
  describeMarketDataStep,
  describeMarketDataTask,
  type MarketDataToolPart,
} from "./describe-step";
import { ErrorNotice, referenceFrom } from "./error-notice";
import { formatDuration } from "./format";
import { QuestionForm } from "./question-form";

/*
 * Pantalla del agente de market data (Decisión 8 del design).
 *
 * `useChat` mantiene `messages` y `status`, y arma las partes del mensaje del
 * asistente a medida que llegan los chunks del stream:
 * - cada llamada a herramienta es una parte `tool-<nombre>` (o `dynamic-tool`
 *   si su input fue inválido) que cambia de estado en el lugar;
 * - la respuesta verificada llega al final como parte `data-answer`.
 * Este componente solo deriva la vista de esos datos.
 *
 * Cada consulta es de un solo turno (Non-Goals del design): se limpian los
 * mensajes antes de enviar, y el transport manda solo `{ question }`.
 */

const API = "/api/agents/market-data";
const AGENT_GROUP = { id: "market-data", title: "Agente de market data" };

type MessagePart = MarketDataUIMessage["parts"][number];
type AnswerPart = Extract<MessagePart, { type: "data-answer" }>;

function lastUserText(messages: MarketDataUIMessage[]): string {
  const last = messages.findLast((message) => message.role === "user");
  if (!last) return "";
  return last.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

const transport = new DefaultChatTransport<MarketDataUIMessage>({
  api: API,
  prepareSendMessagesRequest: ({ messages }) => ({
    body: { question: lastUserText(messages) },
  }),
});

function isAnswerPart(part: MessagePart): part is AnswerPart {
  return part.type === "data-answer";
}

function LiveTask({ title, group }: { title: string; group: TraceGroup }) {
  return (
    <Section icon={Loading03Icon} title="En curso">
      <div className="flex flex-col gap-3" aria-live="polite">
        <Trace>
          <TraceLine status="running" className="text-base text-foreground">
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </Trace>
        {group.steps.length > 0 ? <AgentTrace groups={[group]} /> : null}
      </div>
    </Section>
  );
}

export function MarketDataDesk() {
  const startedAt = useRef<number | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);

  const { messages, status, error, sendMessage, setMessages } =
    useChat<MarketDataUIMessage>({
      transport,
      onData: (part) => {
        if (part.type === "data-answer" && startedAt.current !== null) {
          setDurationMs(Date.now() - startedAt.current);
        }
      },
    });

  function handleSubmit(question: string) {
    startedAt.current = Date.now();
    setDurationMs(null);
    setMessages([]);
    void sendMessage({ text: question });
  }

  const busy = status === "submitted" || status === "streaming";
  const assistant = messages.findLast((message) => message.role === "assistant");
  const toolParts: MarketDataToolPart[] = assistant
    ? assistant.parts.filter((part) => isToolUIPart(part))
    : [];
  const answer: MarketDataAnswer | undefined =
    assistant?.parts.find(isAnswerPart)?.data;

  const group: TraceGroup = {
    ...AGENT_GROUP,
    steps: toolParts.map(describeMarketDataStep),
  };

  // Un stream que termina sin respuesta y sin chunk de error también es una
  // falla: no hay nada verificado para mostrar.
  const failed =
    status === "error" || (status === "ready" && assistant !== undefined && !answer);

  let result = null;
  if (failed) {
    result = <ErrorNotice reference={referenceFrom(error)} />;
  } else if (answer) {
    result = (
      <AnswerCard
        answer={answer}
        footer={
          <AgentTraceSummary
            groups={[group]}
            duration={durationMs === null ? null : formatDuration(durationMs)}
          />
        }
      />
    );
  } else if (busy) {
    result = <LiveTask title={describeMarketDataTask(toolParts)} group={group} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <QuestionForm busy={busy} onSubmit={handleSubmit} />
      {result}
    </div>
  );
}
