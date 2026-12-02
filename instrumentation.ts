/*
 * Arranque del servidor de Next.js (convención `instrumentation.ts`).
 *
 * - Solo en el runtime `nodejs`: el procesador de Langfuse y el
 *   `NodeTracerProvider` usan APIs de Node (AsyncLocalStorage, http). El
 *   import es dinámico para que el bundle de Edge no los arrastre.
 * - Si faltan variables de Langfuse, avisa (solo nombres, nunca valores) y
 *   el servidor arranca igual: el tracing es opcional y no bloquea.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { setupTracing } = await import("@/lib/observability/tracing");
  const result = setupTracing();

  if (!result.enabled) {
    console.warn("[tracing] Langfuse tracing disabled", {
      problems: result.problems.map(
        ({ variable, reason }) => `${variable} (${reason})`,
      ),
    });
  }
}
