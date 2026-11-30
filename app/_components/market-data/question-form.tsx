"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { AiSearch02Icon, MessageQuestionIcon } from "@hugeicons/core-free-icons";

import { Section } from "@/app/_components/section";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/components/utils";

/*
 * Formulario de la pregunta (spec agent-chat-ui, "Envío de preguntas").
 *
 * El límite es el mismo `MAX_QUESTION_CHARS` del servidor
 * (`lib/agents/market-data/config.ts`), que no se puede importar desde el
 * cliente. El servidor valida igual; acá es solo para avisar antes de enviar.
 * No se usa `maxLength` para que, al pegar un texto largo, se vea el conteo
 * excedido en lugar de cortarlo en silencio.
 */
export const MAX_QUESTION_CHARS = 500;

type QuestionFormProps = {
  busy: boolean;
  onSubmit: (question: string) => void;
};

export function QuestionForm({ busy, onSubmit }: QuestionFormProps) {
  const [question, setQuestion] = useState("");
  const length = question.length;
  const tooLong = length > MAX_QUESTION_CHARS;
  const canSubmit = !busy && !tooLong && question.trim().length > 0;

  function submit() {
    if (canSubmit) onSubmit(question.trim());
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  // Enter envía; Shift+Enter agrega una línea.
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <Section icon={MessageQuestionIcon} title="Consulta">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <label htmlFor="question" className="sr-only">
          Pregunta sobre una acción
        </label>
        <Textarea
          id="question"
          name="question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Por ejemplo: ¿cuál es el precio actual y el P/E de AAPL?"
          aria-invalid={tooLong || undefined}
          aria-describedby="question-count"
          className="min-h-20 resize-none"
        />
        <div className="flex items-center justify-between gap-3">
          <span
            id="question-count"
            className={cn(
              "font-mono text-xs tabular-nums",
              tooLong ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {length}/{MAX_QUESTION_CHARS}
            {tooLong ? " · demasiado larga" : ""}
          </span>
          <Button
            type="submit"
            size="lg"
            disabled={!canSubmit}
            className="bg-brand px-3.5 text-brand-foreground hover:bg-brand/90"
          >
            <HugeiconsIcon
              icon={AiSearch02Icon}
              strokeWidth={1.75}
              data-icon="inline-start"
              aria-hidden
            />
            {busy ? "Analizando…" : "Analizar"}
          </Button>
        </div>
      </form>
    </Section>
  );
}
