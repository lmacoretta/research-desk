import "server-only";
import { z } from "zod";

/*
 * Cuerpo del request de los endpoints de agentes: `{ question }`.
 *
 * - `.strict()`: un campo desconocido (por ejemplo, un historial `messages`)
 *   es un error, no algo que se ignora.
 * - `trim` antes de medir: una pregunta de solo espacios es vacía, y el tope
 *   de caracteres se aplica al texto que llega al modelo.
 * - El tope es de cada agente (`limits.maxQuestionChars`).
 */
export function questionRequestSchema(maxQuestionChars: number) {
  return z
    .object({
      question: z.string().trim().min(1).max(maxQuestionChars),
    })
    .strict();
}

export type QuestionRequest = z.infer<ReturnType<typeof questionRequestSchema>>;
