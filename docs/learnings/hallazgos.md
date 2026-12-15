# Hallazgos: trampas que no eran obvias

Trampas que encontré trabajando en el proyecto y que pueden volver a aparecer en otro cambio. Cada una dice qué pasa, cómo se nota y cómo se resuelve. El detalle está en el doc de la sección donde apareció.

## AI SDK

### El input inválido nunca llega a `execute`

- **Qué pasa:** el AI SDK valida el input con `inputSchema` antes de llamar a `execute`. Si no valida, la llamada termina en un `tool-error` y `execute` no corre.
- **Cómo se nota:** un test que llama a `execute` con un input inválido no prueba lo que pasa de verdad. Además, TypeScript no deja pasarle un input sin validar, porque el tipo es el de salida del esquema.
- **Cómo se resuelve:** probar el esquema con `safeParse` + `toolErrorFromInputIssues` (lo mismo que hace el redactor de la UI) y, de punta a punta, con un `MockLanguageModelV4` de `ai/test` que emite la llamada. Contar los pedidos a la fuente para comprobar que no hubo ninguno.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### `tool.description` no siempre es un string

- **Qué pasa:** en esta versión el tipo es `string | (options) => string`.
- **Cómo se resuelve:** comprobar `typeof description === "string"` antes de usarla.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### El harness manda al modelo todo el output de la herramienta

- **Qué pasa:** `citable` (en `lib/agents/core/agent.ts`) reemplaza el `toModelOutput` de cada herramienta por `{ toolCallId, result }` con el output completo.
- **Cómo se nota:** con los facts de la SEC, un pedido grande de `getFinancials` pesa unos 136 KB (unos 40.000 tokens).
- **Cómo se resuelve:** una proyección para el modelo (`toModelView`), separada del resultado completo que usa la verificación. Desde la sección 6, la definición de cada agente la declara en `modelViews` y `citable` la aplica; sin vista, el modelo recibe el output entero, como antes.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md) y [sección 6](add-filings-agent/6-agente-filings.md).

### Sin integración de telemetría, el AI SDK no emite spans en los tests

- **Qué pasa:** con un `NodeTracerProvider` en memoria y un modelo simulado, solo aparece la observación raíz del harness. El AI SDK no crea spans propios si no hay una integración de telemetría registrada.
- **Cómo se nota:** un test que busca el `functionId` del agente en los spans no encuentra ninguno.
- **Cómo se resuelve:** probar el trace con la observación raíz (nombre, tags y metadata) y el `functionId` en los settings del `ToolLoopAgent` (`createAgentSettings(...).telemetry`).
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### `toModelOutput` puede devolver una promesa

- **Qué pasa:** el tipo de retorno es `ToolResultOutput | PromiseLike<ToolResultOutput>`, y `ToolResultOutput` es una unión (`text`, `json`, `execution-denied`, …).
- **Cómo se nota:** `tsc` no deja leer `.type` ni `.value` directo en un test.
- **Cómo se resuelve:** hacer `await` del resultado y comprobar `type === "text"` antes de leer `value`.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### El stream de UI lleva metadata del proveedor

- **Qué pasa:** los chunks `tool-input-*` que salen al cliente traen `providerMetadata` del gateway (por ejemplo, un `itemId` de OpenAI). El filtro de `core/ui-stream.ts` quita el texto y redacta los errores, pero no toca esa metadata.
- **Cómo se nota:** aparece en un `curl` al endpoint. Hoy no lleva claves ni datos del usuario.
- **Cómo se resuelve:** por ahora, nada. Si algún proveedor empieza a mandar algo sensible ahí, se filtra en `finishAgentUIStream`, que ya ve todos los chunks.
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#cómo-un-agente-se-expone-como-endpoint).

## Agentes y prompts

### "Billones" no es "billions"

- **Qué pasa:** en español, "billones" es un millón de millones. Un modelo que escribe en español a partir de datos en inglés puede traducir "billions" por "billones" y multiplicar la cifra por mil.
- **Cómo se resuelve:** el prompt de Filings pide montos en "millones" o "miles de millones" y prohíbe "billones" (con un test). Además, la etiqueta y el valor exacto los pone el servidor, así que el error solo podría estar en el resumen.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### Una respuesta estructurada cortada por el tope de tokens falla entera

- **Qué pasa:** si el modelo llega a `maxOutputTokens` a mitad del JSON, no hay objeto válido y la consulta termina en error, no en una respuesta parcial.
- **Cómo se resuelve:** dimensionar el tope por el peor caso de la respuesta (en Filings, 36 datos citados entran en la mitad de 4096) y dejar lugar para el razonamiento del modelo.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### El modelo mezcla el formato de números en español e inglés

- **Qué pasa:** aunque el prompt pide formato en español, el `summary` de Filings sale a veces con separadores en inglés: "13,377 millones" o "44.68%". En la misma corrida, otra respuesta escribió "13.377 millones" bien. Varía entre consultas.
- **Cómo se nota:** en las corridas del script (sección 7), con fixtures y en vivo. Los datos verificados no se ven afectados, porque los escribe el servidor.
- **Cómo se resuelve:** lo mide el check de formato del `summary` (tarea 8.2b). Si falla en las evals, la corrección se propone antes de tocar el prompt (Decisión 13).
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md) y [guía del harness](../guias/como-funciona-el-harness.md#probar-un-agente-sin-el-endpoint-scriptstry-filings-agentts).

## Herramientas y caché

### Una caché dentro de la herramienta dura una sola consulta

- **Qué pasa:** el harness crea las herramientas (`createTools`) en cada consulta.
- **Cómo se nota:** la segunda pregunta por la misma empresa vuelve a pedir companyfacts.
- **Cómo se resuelve:** la caché del proceso vive en `globalThis` con una clave `Symbol.for(...)`, como el limitador de la SEC, y se inyecta una propia en tests y evals.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### No todo error es pasajero

- **Qué pasa:** "la empresa no presenta 10-K/10-Q" (NU) es un dato de la empresa, no una falla.
- **Cómo se resuelve:** se cachea como cualquier dato, mientras que 429, timeouts y cuerpos rotos no se cachean. Si la caché solo guarda resultados `ok`, el caso se representa como un `ok` con su propio estado.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### Un código de error nuevo rompe la UI (a propósito)

- **Qué pasa:** `app/_components/market-data/client-schemas.ts` y `describe-step.ts` tienen mapas que cubren todos los `ToolErrorCode`.
- **Cómo se nota:** `npx tsc --noEmit` falla al sumar un código en `lib/tools/errors.ts`.
- **Cómo se resuelve:** agregar la entrada en los dos mapas, aunque ese agente nunca emita el código.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

## Datos de la SEC

### El número del año fiscal no alcanza para saber si cae en la ventana

- **Qué pasa:** el año fiscal se nombra por el año en que cierra. Con cierres a principios de enero, un "FY2021" puede terminar en 2022.
- **Cómo se resuelve:** el esquema solo rechaza lo imposible, y el caso dudoso se decide con el dataset, que conoce el cierre real de cada año.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

## Next.js

### Un route handler no se puede testear directo si usa `after`

- **Qué pasa:** un archivo `route.ts` de `app/` solo puede exportar los métodos HTTP y su configuración. Además, `after` de `next/server` lanza "`after` was called outside a request scope" si se llama fuera de un request, como en un test con `node:test`.
- **Cómo se nota:** un test que importa el `POST` de `app/api/.../route.ts` y le manda un `Request` falla antes de llegar al handler.
- **Cómo se resuelve:** el handler se arma con una fábrica en `lib/` (`createFilingsRoute`) que acepta `run` y `scheduleAfterResponse`. La ruta queda en `export const POST = createFilingsRoute()`, y los tests usan la fábrica con sus reemplazos.
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#el-archivo-de-la-ruta-es-una-línea).

## Entorno

### `FILINGS_SOURCE` sin definir es `live`

- **Qué pasa:** el valor por defecto de `FILINGS_SOURCE` es `live`. Si `.env.local` no lo define, `next dev` le pregunta a la SEC en cada consulta al endpoint de Filings.
- **Cómo se resuelve:** para probar sin red, `FILINGS_SOURCE=fixtures` en `.env.local`. Para una corrida puntual en vivo, la variable del shell (ver el hallazgo siguiente).
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#el-stream-qué-ve-el-cliente).

### `--env-file` no pisa las variables del shell

- **Qué pasa:** con `node --env-file=.env.local` (o `tsx`, que lo pasa), una variable que ya está en el entorno del proceso gana sobre la del archivo.
- **Cómo se nota:** `FILINGS_SOURCE=live npx tsx --env-file=.env.local ...` corre en vivo aunque `.env.local` diga `fixtures`.
- **Cómo se resuelve:** se usa a propósito para cambiar una variable en una sola corrida sin editar `.env.local`. Al revés, si una variable "no toma" el valor del archivo, revisar si está exportada en el shell.
- **Dónde:** [guía del harness, script](../guias/como-funciona-el-harness.md#probar-un-agente-sin-el-endpoint-scriptstry-filings-agentts).

### `tsx` con `await` de nivel superior

- **Qué pasa:** sin `"type": "module"` en `package.json`, un `.ts` suelto compila a CommonJS y falla con "Top-level await is currently not supported".
- **Cómo se resuelve:** usar la extensión `.mts` para scripts temporales, o envolver el código en una función `async`.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).
