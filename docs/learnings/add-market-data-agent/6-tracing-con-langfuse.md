# 6. Tracing con Langfuse

## Qué se hizo
- `lib/observability/tracing.ts`: `setupTracing()` arma el `LangfuseSpanProcessor` (con máscara), lo registra en un `NodeTracerProvider` con `service.name = research-desk` y registra la integración de Langfuse en el AI SDK. También exporta `forceFlush()`, `createMask()`, `createTracingResource()` y `describeExportError()`.
- Dependencias: subí `@opentelemetry/sdk-trace-node` a 2.12.1 y agregué `@opentelemetry/resources` 2.12.1 (los dos con aprobación).
- `lib/observability/agent-span-names.ts`: un `SpanProcessor` que saca el ID del modelo de los nombres de los spans del agente.
- `instrumentation.ts`: en el runtime `nodejs` llama a `setupTracing()` al arrancar el servidor, y avisa si faltan variables.
- `app/api/agents/market-data/route.ts`: `after(forceFlush)`.
- `lib/env.ts`: `LANGFUSE_TRACING_ENVIRONMENT` (opcional) y `getSecretValues()` para la máscara.
- En Langfuse: una definición de modelo con los precios del gateway, documentada en el README.
- Tests de la máscara, del filtro por defecto con spans reales, del renombrado, del setup idempotente y del log de errores de exportación.
- Verifiqué con consultas reales contra `next dev`: el árbol del trace, la auditoría contra la guía de buenas prácticas, el costo, la búsqueda de secretos en el export, y qué pasa con Langfuse caído o sin configurar.

## Conceptos clave
- **Span y trace (OpenTelemetry):** un span es una operación con inicio, fin y atributos; los spans se anidan por contexto y comparten un `traceId`. Langfuse los muestra como observaciones de un trace.
- **`SpanProcessor`:** recibe cada span en `onStart` y en `onEnd`. El de Langfuse filtra, enmascara y exporta en lote. El mío solo renombra en `onStart`. El proveedor los llama en el orden del array.
- **`NodeTracerProvider.register()`:** lo deja como proveedor global de `@opentelemetry/api` e instala el context manager de AsyncLocalStorage. Gracias a eso, los spans que crea el AI SDK dentro de `startActiveObservation` quedan como hijos de la observación raíz, sin pasar el contexto a mano.
- **`registerTelemetry` (AI SDK 7):** la telemetría pasó a ser un sistema de integraciones. Sin una integración registrada, el SDK no emite spans. `LangfuseVercelAiSdkIntegration` delega en `OpenTelemetry` de `@ai-sdk/otel`, que emite spans con las convenciones GenAI (`gen_ai.*`).
- **Tipos de observación:** Langfuse los deduce de `gen_ai.operation.name`: `invoke_agent` → agent, `chat` → generation, `execute_tool` → tool, `agent_step` → span.
- **Filtro por defecto:** exporta solo spans de Langfuse, con atributos `gen_ai.*` o de instrumentadores LLM conocidos. Los spans HTTP de Next.js quedan afuera, y con ellos las URLs y los headers.
- **`after()` de Next:** corre un callback cuando la respuesta terminó (en un stream, cuando se cerró). Es el lugar para el flush: no demora al usuario y llega después de que se cerró la observación raíz.
- **Resource (OpenTelemetry):** los atributos del proceso que acompañan a todos los spans (`service.name`, `telemetry.sdk.*`). Langfuse los muestra en la metadata como `resourceAttributes.*`.
- **Versión exacta vs. rango en peers:** si un paquete fija una dependencia con versión exacta (`2.12.0`) y otro la pide como peer con rango (`^2.0.1`), npm resuelve el rango a la última versión. Si las dos no coinciden, instala dos copias.
- **Definición de modelo en Langfuse:** un `matchPattern` (regex sobre el modelo de la generation) y precios por clave de uso. El costo se calcula al ingerir.

## Decisiones
- **Estado en `globalThis` y `setupTracing()` idempotente.** Next compila `instrumentation.ts` y el route en bundles distintos, así que el módulo puede evaluarse dos veces. `registerTelemetry` hace `push` sin deduplicar, y dos registros duplicarían cada span. Por eso tampoco importo el procesador desde `instrumentation.ts`, como hace el ejemplo de la guía: crearía otra instancia.
- **Credenciales desde `lib/env.ts` y no desde `process.env` dentro de Langfuse.** Es la misma idea que con `createNeon`: una sola fuente de configuración, validada.
- **`NodeTracerProvider` y no `NodeSDK`.** La guía de AI SDK 7 muestra `NodeSDK`, pero pide `@opentelemetry/sdk-node <0.300.0`, que no está instalado. La variante para Next.js con `NodeTracerProvider` no tiene restricción de versión.
- **Renombrar con un `SpanProcessor` en lugar de cambiar de integración.** Registrar `OpenTelemetry` de `@ai-sdk/otel` con `agentSpanName: "functionId"` arreglaba solo el span del agente, no los `chat`, y hacía depender el código de un paquete transitivo. El procesador no toca atributos ni tipos, solo el nombre.
- **El `chat` hereda el agente por la cadena de padres.** Ese span no trae `gen_ai.agent.name`, así que guardo `spanId → agente` para el agente y sus steps, y lo borro en `onEnd`.
- **La definición de modelo usa solo los precios que informa el gateway** (`input`, `output`, `input_cached_tokens`), con las mismas claves de uso que llegan a la generation. No inventé un precio para la escritura de caché.
- **Una sola versión de OpenTelemetry en lugar de convivir con dos.** Funcionaban juntas, pero dos copias de `core` pueden fallar recién en runtime (un `instanceof` o estado de módulo entre copias). Alcanzó con subir `sdk-trace-node` una patch, a la misma versión que npm elegía para los peers de Langfuse. No migré a `@opentelemetry/sdk-trace` (el reemplazo del paquete deprecado): era otro cambio de dependencia y no hacía falta para esto.
- **`service.name` fijo en el código (`research-desk`) y no por env.** No es un secreto ni un ID de modelo, y no cambia entre entornos: el entorno ya va en `LANGFUSE_TRACING_ENVIRONMENT`.
- **El log de un flush fallido lleva nombre, mensaje, código y causa, pasados por la máscara, y no `data`.** El error del exportador OTLP guarda en `data` el cuerpo de la respuesta.

## Problemas
- **Dos versiones de OpenTelemetry.** Quedaron `sdk-trace-base`/`core` 2.12.0 (de `sdk-trace-node`, que las fija exactas) y 2.12.1 (los peers de `@langfuse/otel`, resueltos a la última). Funcionaban: `@opentelemetry/api` era una sola y `tsc` aceptó el procesador sin casts. Igual las unifiqué subiendo `sdk-trace-node` a 2.12.1. Lo comprobé con `npm ls` y mirando `node_modules`: no quedó ninguna copia anidada.
- **`service.name` salía como `unknown_service:<ruta de node>`.** `NodeTracerProvider` usa `defaultResource()`, que no lee `OTEL_SERVICE_NAME` (eso lo hace el `envDetector` de `NodeSDK`). Y si le paso un `resource`, reemplaza al default en lugar de combinarse: lo leí en el código del proveedor antes de escribirlo. Por eso hago `defaultResource().merge(...)`, que conserva `telemetry.sdk.*`.
- **La raíz del trace tenía un padre que no estaba en el trace.** Es el span HTTP de Next.js, que el filtro descarta. Langfuse igual la trata como raíz lógica; mi script de árbol tuvo que hacer lo mismo.
- **Nombres con el modelo.** La auditoría encontró `invoke_agent gpt-5-4-nano` y `chat gpt-5-4-nano`. Como el modelo se cambia por variable de entorno, cualquier filtro o evaluador por nombre se rompería al cambiarlo.
- **Costo vacío aunque Langfuse conoce `gpt-5.4-nano`.** El modelo que registra la generation sale de `gen_ai.response.model`, y el gateway lo devuelve como `system.ai.gpt-5-4-nano`. El patrón administrado no acepta ese prefijo. Además, el costo no se recalcula: tuve que mandar otra consulta para verlo.
- **El primer log de Langfuse caído decía solo `{ error: 'Error' }`.** Había sido demasiado conservador. Ahora dice `getaddrinfo ENOTFOUND …`.
- **Cerrar `npx` no cierra Next** (como en la sección 4). Para reiniciar el servidor con otras variables, cerré el proceso que tenía el puerto, después de comprobar que era el `start-server.js` de este proyecto.
- **El export de Langfuse trunca la metadata a 200 caracteres.** Para buscar secretos la expandí; si no, un valor podía quedar en la parte cortada y el "0 coincidencias" no valdría.

## Para recordar
- Antes de decir que algo "se registró una sola vez" o que "es un singleton", hay que ver dónde vive el estado: con varios bundles, solo `globalThis` es único.
- Dos copias de un paquete casi siempre vienen de una versión exacta que choca con un rango: se arregla alineando versiones, no con casts.
- El nombre de una observación es una API: si lleva algo que cambia por configuración (el modelo), se rompe en silencio todo lo que lo filtra.
