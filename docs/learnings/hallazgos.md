# Hallazgos: trampas que no eran obvias

Trampas que encontré trabajando en el proyecto y que pueden volver a aparecer en otro cambio. Cada una dice qué pasa, cómo se nota y cómo se resuelve. La línea "Dónde" lleva a la guía o al archivo que lo explica.

## AI SDK

### El input inválido nunca llega a `execute`

- **Qué pasa:** el AI SDK valida el input con `inputSchema` antes de llamar a `execute`. Si no valida, la llamada termina en un `tool-error` y `execute` no corre.
- **Cómo se nota:** un test que llama a `execute` con un input inválido no prueba lo que pasa de verdad. Además, TypeScript no deja pasarle un input sin validar, porque el tipo es el de salida del esquema.
- **Cómo se resuelve:** probar el esquema con `safeParse` + `toolErrorFromInputIssues` (lo mismo que hace el redactor de la UI) y, de punta a punta, con un `MockLanguageModelV4` de `ai/test` que emite la llamada. Contar los pedidos a la fuente para comprobar que no hubo ninguno.
- **Dónde:** [guía de Filings, la tool](../guias/como-funciona-filings-sec.md#6-la-tool-getfinancials-y-la-vista-del-modelo) y [guía de Market Data](../guias/como-funciona-market-data.md#5-un-input-inválido-no-llega-a-execute).

### `tool.description` no siempre es un string

- **Qué pasa:** en esta versión el tipo es `string | (options) => string`.
- **Cómo se resuelve:** comprobar `typeof description === "string"` antes de usarla.
- **Dónde:** `lib/filings/tools.test.ts`.

### El harness manda al modelo todo el output de la herramienta

- **Qué pasa:** `citable` (en `lib/agents/core/agent.ts`) reemplaza el `toModelOutput` de cada herramienta por `{ toolCallId, result }` con el output completo.
- **Cómo se nota:** con los facts de la SEC, un pedido grande de `getFinancials` pesa unos 136 KB (unos 40.000 tokens).
- **Cómo se resuelve:** una proyección para el modelo (`toModelView`), separada del resultado completo que usa la verificación. Desde la sección 6, la definición de cada agente la declara en `modelViews` y `citable` la aplica; sin vista, el modelo recibe el output entero, como antes.
- **Dónde:** [guía del harness, lo que ve el modelo](../guias/como-funciona-el-harness.md#lo-que-ve-el-modelo-vs-lo-que-guarda-el-servidor).

### Sin integración de telemetría, el AI SDK no emite spans en los tests

- **Qué pasa:** con un `NodeTracerProvider` en memoria y un modelo simulado, solo aparece la observación raíz del harness. El AI SDK no crea spans propios si no hay una integración de telemetría registrada.
- **Cómo se nota:** un test que busca el `functionId` del agente en los spans no encuentra ninguno.
- **Cómo se resuelve:** probar el trace con la observación raíz (nombre, tags y metadata) y el `functionId` en los settings del `ToolLoopAgent` (`createAgentSettings(...).telemetry`).
- **Dónde:** [guía de tracing](../guias/como-funciona-el-tracing.md#2-quién-emite-los-spans).

### `toModelOutput` puede devolver una promesa

- **Qué pasa:** el tipo de retorno es `ToolResultOutput | PromiseLike<ToolResultOutput>`, y `ToolResultOutput` es una unión (`text`, `json`, `execution-denied`, …).
- **Cómo se nota:** `tsc` no deja leer `.type` ni `.value` directo en un test.
- **Cómo se resuelve:** hacer `await` del resultado y comprobar `type === "text"` antes de leer `value`.
- **Dónde:** `lib/agents/core/agent.test.ts`.

### El stream de UI lleva metadata del proveedor

- **Qué pasa:** los chunks `tool-input-*` que salen al cliente traen `providerMetadata` del gateway (por ejemplo, un `itemId` de OpenAI). El filtro de `core/ui-stream.ts` quita el texto y redacta los errores, pero no toca esa metadata.
- **Cómo se nota:** aparece en un `curl` al endpoint. Hoy no lleva claves ni datos del usuario.
- **Cómo se resuelve:** por ahora, nada. Si algún proveedor empieza a mandar algo sensible ahí, se filtra en `finishAgentUIStream`, que ya ve todos los chunks.
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#cómo-un-agente-se-expone-como-endpoint).

### El log "duplicado" era el único con detalle

- **Qué pasa:** cada error del gateway salía dos veces en el log: una con el formato propio y el `correlationId`, y otra como un dump entero del `APICallError` sin referencia, del `onError` por defecto de `ToolLoopAgent`.
- **Cómo se nota:** antes de silenciarlo se probó qué recibe quien espera `completion`: un `NoOutputGeneratedError` sin `cause`. Las evals no leen el stream, así que ese log era su única fuente de detalle.
- **Cómo se resuelve:** el `onError` del agente registra el error con el `correlationId`, y el stream de UI no lo vuelve a registrar. Un test comprueba que sale una sola línea. Antes de borrar un log "duplicado", ver quién más depende de él.
- **Dónde:** `lib/agents/core/run.ts`.

### Cuando los tipos se resisten, tres líneas por caso

- **Qué pasa:** el plan era un `createAgent(definición)` genérico que devolviera el `ToolLoopAgent` armado. No compiló: el tipo de los settings del SDK depende de las herramientas de una forma que TypeScript no resuelve cuando son genéricas.
- **Cómo se nota:** dos intentos sin salir, y las alternativas eran castear con `as` o perder la inferencia del mensaje de UI.
- **Cómo se resuelve:** el harness arma todo menos las herramientas (`createAgentSettings`) y las herramientas aparte (`createAgentTools`); cada agente junta las dos en tres líneas. A veces es más sano repetir tres líneas que forzar una abstracción con aserciones.
- **Dónde:** [guía del harness](../guias/como-funciona-el-harness.md#2-la-fábrica-construye-un-agente-nuevo-en-cada-consulta).

## Agentes y prompts

### "Billones" no es "billions"

- **Qué pasa:** en español, "billones" es un millón de millones. Un modelo que escribe en español a partir de datos en inglés puede traducir "billions" por "billones" y multiplicar la cifra por mil.
- **Cómo se resuelve:** desde la 8.3, los números del resumen de Filings los escribe el servidor (marcadores `{d1}`), siempre en "millones". El check de formato del `summary` sigue rechazando "billones" como red de seguridad.
- **Dónde:** [guía de Filings, los marcadores](../guias/como-funciona-filings-sec.md#los-marcadores-del-resumen).

### Una respuesta estructurada cortada por el tope de tokens falla entera

- **Qué pasa:** si el modelo llega a `maxOutputTokens` a mitad del JSON, no hay objeto válido y la consulta termina en error, no en una respuesta parcial.
- **Cómo se resuelve:** dimensionar el tope por el peor caso de la respuesta (en Filings, 36 datos citados entran en la mitad de 4096) y dejar lugar para el razonamiento del modelo.
- **Dónde:** `lib/agents/filings/config.ts`.

### El modelo mezcla el formato de números en español e inglés

- **Qué pasa:** aunque el prompt pide formato en español, el `summary` de Filings sale a veces con separadores en inglés: "13,377 millones" o "44.68%". En la misma corrida, otra respuesta escribió "13.377 millones" bien. Varía entre consultas.
- **Cómo se nota:** en las corridas del script (sección 7), con fixtures y en vivo. Los datos verificados no se ven afectados, porque los escribe el servidor.
- **Cómo se nota:** en la primera corrida de evals, 11 de 14 casos fallaron el check de formato del `summary`.
- **Cómo se resuelve:** el modelo ya no escribe los dígitos. Pone un marcador por dato (`{d1}`, `{d1.current}`), y el servidor lo reemplaza por el valor verificado, formateado en español (`formatSpanishValue`). Pedirlo mejor en el prompt no alcanzaba: era probabilístico.
- **Dónde:** [guía de Filings, los marcadores](../guias/como-funciona-filings-sec.md#los-marcadores-del-resumen), [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 18 del design.

### El modelo usa el año calendario como año fiscal

- **Qué pasa:** ante "julio a septiembre de 2026" de una empresa cuyo año fiscal cierra en marzo, el modelo pide `fiscalYear: 2026` y cita el Q2 de ese año fiscal (julio a septiembre de 2025).
- **Cómo se nota:** con la regla ya escrita en el prompt, `elf-fiscal-quarter` siguió fallando.
- **Cómo se resuelve:** la regla se escribe donde el modelo decide: en la descripción del parámetro `fiscalYear`, con el ejemplo de un año que cierra en marzo y la sugerencia de pedir con `null` y `limit` y elegir por `start` y `end`. Con eso pasó 3 de 3.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 18 del design.

### Un modelo chico agrega "contexto" que nadie pidió

- **Qué pasa:** ante una pregunta solo de métricas no-GAAP o por segmento, `gpt-5-4-mini` lista bien lo que no está, pero igual pide y cita los ingresos totales "como contexto".
- **Cómo se nota:** `non-gaap-segment` falló 0 de 3 después de tres redacciones (prompt, descripción de la herramienta, descripción de `dataPoints`).
- **Cómo se resuelve:** antes de una cuarta redacción, comparar modelos con las mismas evals, pasando `MODEL_FILINGS` en el shell. `gpt-5-4`, `gpt-6-sol` y `gpt-6-1-terra` pasaron 3 de 3 sin tocar el prompt.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 15 del design.

### Un check que pasa no garantiza el término

- **Qué pasa:** el prompt prohíbe "ingreso neto", pero en una corrida `gpt-6-sol` escribió "La ganancia neta (ingreso neto)": usó el término prohibido como aclaración.
- **Cómo se nota:** el check de `sofi-net-income-term` pasó, porque mira la cita (`netIncome`), no las palabras del resumen. Solo la revisión a mano de las 3 corridas lo encontró.
- **Cómo se resuelve:** por ahora, la revisión a mano que pide la 8.3. Un check determinista que busque "ingreso neto" en el `summary` lo atraparía siempre.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 15 del design.

### Un test del prompt no prueba que el modelo cumpla la regla

- **Qué pasa:** varios escenarios del spec de Filings son de comportamiento del modelo: no llamar herramientas fuera de dominio, no calcular un crecimiento compuesto, explicar los períodos anteriores al historial, listar un crecimiento sobre una pérdida, reintentar una sola vez un input rechazado. Para cada uno hay un test que comprueba que **la regla está escrita** en el prompt y, a veces, uno con modelo simulado que comprueba que el harness lo permite. Ninguno tiene un caso de eval con el modelo real.
- **Cómo se nota:** en la revisión de specs de la 9.4. `elf-fiscal-quarter` y `non-gaap-segment` mostraron que una regla escrita en el prompt puede no cumplirse 0 de 3 veces.
- **Cómo se resuelve:** si una regla importa, que tenga su caso de eval. Un test del prompt solo cuida que nadie la borre.
- **Dónde:** [guía de Filings](../guias/como-funciona-filings-sec.md) y la tarea 9.4 de `add-filings-agent`.

### Lo que cambia en el prompt va al final

- **Qué pasa:** la caché de prompts del proveedor reutiliza solo el **prefijo** idéntico. Una línea que cambia (la fecha de referencia) arriba de todo invalida todo lo que viene después.
- **Cómo se resuelve:** en Filings, la línea de la fecha va al final de las instrucciones y un test comprueba que todo lo anterior es igual para cualquier día. La fecha es solo día (sin hora), así que cambia una vez por día. En las evals no se nota, porque la fecha es fija.
- **Dónde:** `lib/agents/filings/prompt.ts`. Market Data todavía la tiene arriba.

### El modelo inventaba el `toolCallId` que tenía que citar

- **Qué pasa:** la verificación pide que el modelo cite el `toolCallId` de la llamada de donde sale cada dato. Pero el ID real no le llegaba como texto que pudiera copiar, y el modelo citaba cosas como `getQuote:AAPL`.
- **Cómo se nota:** en la primera corrida con el modelo real, el loop funcionó, pero todos los datos quedaron como "no verificado". Con un modelo simulado no se ve, porque el guion trae los IDs correctos.
- **Cómo se resuelve:** `citable` envuelve cada herramienta con `toModelOutput` para que el modelo lea `{ toolCallId, result }`. Solo cambia lo que ve el modelo; la UI y la verificación usan el resultado original. Un mecanismo de verificación hay que probarlo con el modelo real desde temprano.
- **Dónde:** [guía del harness](../guias/como-funciona-el-harness.md#citable-mostrarle-el-id-al-modelo).

### Una coincidencia pasó como dato verificado

- **Qué pasa:** el modelo calculó mal una variación (−13,27 % en vez de −13,19 %), y ese número existía en el resultado de la herramienta como la variación entre otros dos cierres. La verificación buscaba "el valor en algún lugar del resultado" y lo dejó pasar.
- **Cómo se nota:** solo lo detectó el número esperado de la eval; la cita era real.
- **Cómo se resuelve:** cada dato nombra la ruta exacta del campo (`field`, y `date` en las velas) y el servidor lee esa celda. Además, las variaciones las calcula el servidor: el modelo solo elige los dos cierres.
- **Dónde:** [guía de Market Data](../guias/como-funciona-market-data.md#6-citas-con-ruta-de-campo).

### Un valor de relleno con una cita real

- **Qué pasa:** con una métrica en `null`, el modelo puso −1 o 0 como valor y citó la llamada correcta. La cita existía y era del mismo ticker, así que la verificación lo aceptaba.
- **Cómo se nota:** en la primera corrida de evals, el caso `missing-metric` falló con un número que no existe.
- **Cómo se resuelve:** si el campo citado vino en `null`, el servidor saca el dato y lo lista como no disponible ("el proveedor no informa este dato"). En el esquema, `value` no es nullable: un dato que falta se omite.
- **Dónde:** [guía de Market Data](../guias/como-funciona-market-data.md#7-verifysources-el-servidor-comprueba).

### El límite era el modelo, no el prompt

- **Qué pasa:** con `gpt-5-4-nano`, `unknown-ticker` falló 3 de 3: el modelo decidía que "ZZZZ" no tenía formato válido y no consultaba, aunque el prompt se lo prohibía.
- **Cómo se nota:** un A/B con nano, cambiando solo el texto del prompt, dio 1/5 con el anterior y 3/5 con el actual. Ningún prompt lo resolvía.
- **Cómo se resuelve:** `gpt-5-4-mini` pasó 3 de 3, a unas 2,6 veces el costo. La otra enseñanza: una regla en el prompt no garantiza un comportamiento; el esquema sí. La fecha de las velas dejó de faltar cuando el esquema la exigió.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md#market-data-de-nano-a-mini).

## Herramientas y caché

### Una caché dentro de la herramienta dura una sola consulta

- **Qué pasa:** el harness crea las herramientas (`createTools`) en cada consulta.
- **Cómo se nota:** la segunda pregunta por la misma empresa vuelve a pedir companyfacts.
- **Cómo se resuelve:** la caché del proceso vive en `globalThis` con una clave `Symbol.for(...)`, como el limitador de la SEC, y se inyecta una propia en tests y evals.
- **Dónde:** [guía de Filings, la caché](../guias/como-funciona-filings-sec.md#la-caché-ttl-lru-y-single-flight).

### No todo error es pasajero

- **Qué pasa:** "la empresa no presenta 10-K/10-Q" (NU) es un dato de la empresa, no una falla.
- **Cómo se resuelve:** se cachea como cualquier dato, mientras que 429, timeouts y cuerpos rotos no se cachean. Si la caché solo guarda resultados `ok`, el caso se representa como un `ok` con su propio estado.
- **Dónde:** [guía de Filings, la tool](../guias/como-funciona-filings-sec.md#6-la-tool-getfinancials-y-la-vista-del-modelo).

### Un código de error nuevo rompe la UI (a propósito)

- **Qué pasa:** `app/_components/market-data/client-schemas.ts` y `describe-step.ts` tienen mapas que cubren todos los `ToolErrorCode`.
- **Cómo se nota:** `npx tsc --noEmit` falla al sumar un código en `lib/tools/errors.ts`.
- **Cómo se resuelve:** agregar la entrada en los dos mapas, aunque ese agente nunca emita el código.
- **Dónde:** [guía de la UI, describe-step](../guias/como-funciona-la-ui-del-chat.md#5-describe-step-de-una-parte-a-un-paso).

## Datos de la SEC

### El número del año fiscal no alcanza para saber si cae en la ventana

- **Qué pasa:** el año fiscal se nombra por el año en que cierra. Con cierres a principios de enero, un "FY2021" puede terminar en 2022.
- **Cómo se resuelve:** el esquema solo rechaza lo imposible, y el caso dudoso se decide con el dataset, que conoce el cierre real de cada año.
- **Dónde:** [guía de Filings, la ventana](../guias/como-funciona-filings-sec.md#la-ventana-de-historial).

### Un fixture recortado puede borrar la trampa que se quiere probar

- **Qué pasa:** al recortar los JSON de la SEC, la tentación es dejar solo lo que se usa. Pero entonces los señuelos desaparecen, y un test de "se ignoran los `DEF 14A`" sobre un fixture sin `DEF 14A` pasa siempre, aunque el filtro no exista.
- **Cómo se nota:** no se nota: el test pasa. Apareció al buscar el señuelo en AMD, que no tiene ningún `DEF 14A`; SOFI y ELF sí, con la misma ganancia neta anual que el 10-K y presentada después.
- **Cómo se resuelve:** el script de recorte conserva una lista de señuelos y falla si falta alguno, y `fixtures.test.ts` la vuelve a verificar sobre los archivos del repo.
- **Dónde:** [guía de Filings, fixtures y señuelos](../guias/como-funciona-filings-sec.md#3-fixtures-y-señuelos).

### Los errores de etiqueta no se ven en los tests

- **Qué pasa:** todos los tests pasaban, y los ingresos de OSCR (una aseguradora) daban 6,3 M en vez de 5.139,3 M: la etiqueta de contratos con clientes solo trae sus comisiones.
- **Cómo se nota:** recién al correr la normalización en vivo sobre diez empresas que no estaban en los fixtures y poner al lado las etiquetas no elegidas. Esa misma validación encontró el `>` que tenía que ser `>=` en la carátula de JPM y el CIK que NU manda como texto.
- **Cómo se resuelve:** `Revenues` pasa primero en la plantilla `standard`. En general: probar la normalización con datos que no se usaron para escribirla.
- **Dónde:** [guía de Filings, las trampas](../guias/como-funciona-filings-sec.md#5-las-trampas-con-sus-números-reales) y la Decisión 17 del design de `add-filings-agent`.

### Un limitador se juzga por el peor segundo

- **Qué pasa:** la SEC pide no pasar de 10 pedidos por segundo. Un token bucket de capacidad 5 que se rellena a 5 por segundo promedia 5, pero después de un rato quieto salen 5 de golpe y, antes de que pase un segundo, 4 o 5 más del relleno: 9 o 10.
- **Cómo se resuelve:** capacidad 1. Nunca salen más de 5 en un segundo, y los pedidos simultáneos salen en fila, cada 200 ms.
- **Dónde:** [guía de Filings, el limitador](../guias/como-funciona-filings-sec.md#el-limitador-un-balde-de-fichas).

## Tracing y dependencias

### Con varios bundles, solo `globalThis` es único

- **Qué pasa:** Next compila `instrumentation.ts` y cada route en bundles distintos, así que `tracing.ts` puede evaluarse dos veces y cada copia tiene sus propias variables de módulo. `registerTelemetry` hace `push` sin deduplicar.
- **Cómo se nota:** cada span saldría duplicado en Langfuse.
- **Cómo se resuelve:** el estado vive en `globalThis` con una clave `Symbol.for(...)` y `setupTracing()` es idempotente. Antes de decir "se registra una sola vez", mirar dónde vive el estado.
- **Dónde:** [guía de tracing](../guias/como-funciona-el-tracing.md#4-estado-en-globalthis).

### El nombre de una observación es una API

- **Qué pasa:** el AI SDK nombra los spans `invoke_agent gpt-5-4-nano` y `chat gpt-5-4-nano`. El modelo se cambia por variable de entorno.
- **Cómo se nota:** cualquier filtro, dashboard o evaluador de Langfuse que apunte a ese nombre se rompe en silencio al cambiar el modelo.
- **Cómo se resuelve:** un `SpanProcessor` que corre antes que el de Langfuse reemplaza el modelo por el id del agente. El modelo ya es un atributo de cada generation.
- **Dónde:** [guía de tracing](../guias/como-funciona-el-tracing.md#5-los-spanprocessor).

### Dos copias del mismo paquete

- **Qué pasa:** un paquete fija una dependencia con versión exacta (`@opentelemetry/sdk-trace-node` → `core` 2.12.0) y otro la pide como peer con rango (`@langfuse/otel`, que npm resolvió a 2.12.1). npm instala las dos.
- **Cómo se nota:** todo funciona, y `tsc` no se queja. El riesgo aparece en runtime: un `instanceof` entre copias da `false` y el estado de módulo no se comparte. Se ve con `npm ls`.
- **Cómo se resuelve:** alinear versiones (subir `sdk-trace-node` a la misma patch). Para un conflicto de peers, buscar la intersección de rangos de todos los paquetes que comparten la dependencia; `--legacy-peer-deps` esconde el conflicto y deja un árbol inválido.
- **Dónde:** [guía de tracing](../guias/como-funciona-el-tracing.md#10-una-sola-copia-de-opentelemetry).

### Pasar un `resource` reemplaza al de por defecto

- **Qué pasa:** `NodeTracerProvider` no lee `OTEL_SERVICE_NAME`. Y si se le pasa un `resource`, reemplaza al default en lugar de combinarse.
- **Cómo se nota:** `service.name` sale como `unknown_service:<ruta de node>`, o se pierden los atributos `telemetry.sdk.*`.
- **Cómo se resuelve:** `defaultResource().merge(resourceFromAttributes({ "service.name": … }))`.
- **Dónde:** [guía de tracing](../guias/como-funciona-el-tracing.md#3-setuptracing-e-instrumentationts).

## Next.js

### Un route handler no se puede testear directo si usa `after`

- **Qué pasa:** un archivo `route.ts` de `app/` solo puede exportar los métodos HTTP y su configuración. Además, `after` de `next/server` lanza "`after` was called outside a request scope" si se llama fuera de un request, como en un test con `node:test`.
- **Cómo se nota:** un test que importa el `POST` de `app/api/.../route.ts` y le manda un `Request` falla antes de llegar al handler.
- **Cómo se resuelve:** el handler se arma con una fábrica en `lib/` (`createFilingsRoute`) que acepta `run` y `scheduleAfterResponse`. La ruta queda en `export const POST = createFilingsRoute()`, y los tests usan la fábrica con sus reemplazos.
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#el-archivo-de-la-ruta-es-una-línea).

### El build iba a meter `.env.local` en el deploy

- **Qué pasa:** la fuente de fixtures arma su directorio con `path.resolve(options.rootDir ?? …)`. Como esa ruta puede ser cualquier cosa, Turbopack no puede acotar qué archivos lee y traza todo el proyecto, `.env.local` incluido, en el output del servidor.
- **Cómo se nota:** un aviso de `npm run build`, que apareció recién cuando el route importó la fuente. El `.nft.json` del route lo confirma.
- **Cómo se resuelve:** `/*turbopackIgnore: true*/` en esa expresión. Los JSON de la ruta por defecto siguen en el trace porque la ruta es estática. Los avisos del build sobre el trace no son ruido.
- **Dónde:** [guía de configuración y seguridad](../guias/configuracion-y-seguridad.md#7-turbopackignore-y-el-trace-del-build).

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
- **Dónde:** cualquier `.ts` suelto de `scripts/` que se corre con `tsx`.

## Evals, gateway y Langfuse

### Un refactor "sin cambios" se prueba con una línea de base por caso

- **Qué pasa:** al llevar Market Data al harness compartido, "las evals siguen dando 10/10" no alcanzaba: un caso puede bajar y otro subir con el mismo total.
- **Cómo se resuelve:** antes del refactor, tres corridas de evals guardadas en una tabla **por caso**. Después, las mismas tres corridas comparadas caso por caso, los tests existentes sin tocar ningún valor esperado (solo imports) y tests nuevos para lo que no estaba cubierto, corridos primero contra el código viejo.
- **Dónde:** [guía del harness](../guias/como-funciona-el-harness.md) y la tarea 2 de `add-filings-agent`.

### Las evals con fixtures no prueban el plan del proveedor

- **Qué pasa:** las evals de Market Data daban 10/10 con fixtures, incluidas las preguntas de precios históricos.
- **Cómo se nota:** la primera prueba en vivo mostró que Finnhub responde 403 a `/stock/candle` con el plan gratuito. El agente lo manejó bien (no inventó cierres y lo reportó como no disponible), pero en vivo no hay históricos.
- **Cómo se resuelve:** al menos un recorrido en vivo por el endpoint antes de cerrar un cambio. Para tener históricos reales hay que cambiar de plan o de proveedor.
- **Dónde:** [guía de Market Data](../guias/como-funciona-market-data.md#2-finnhub-y-sus-rarezas).

### Langfuse Cloud ya no tiene `GET /api/public/traces`

- **Qué pasa:** el endpoint de traces devuelve 410 desde el 2026-11-16.
- **Cómo se resuelve:** usar `GET /api/public/v2/observations`, con `fields` (`core,basic,io,usage,model`), `fromStartTime`, `toStartTime` y `environment=eval`. La traza de una consulta es su observación raíz (`answer-filings-question`), y cada llamada al modelo es una observación `GENERATION` con su uso de tokens.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### Una traza de eval no dice nada del User-Agent de la SEC

- **Qué pasa:** las evals usan fixtures, así que nunca se lee `SEC_USER_AGENT` ni sale un pedido a la SEC. Que no aparezca en sus trazas es trivial. Además, `scripts/try-filings-agent.ts` no configura el tracing (solo lo hacen `scripts/eval.ts` e `instrumentation.ts`), así que las consultas en vivo del script no llegan a Langfuse.
- **Cómo se nota:** en la 9.3 no había ninguna traza de Filings con `dataSource: sec`: todas eran del entorno `eval`.
- **Cómo se resuelve:** para revisar una traza en vivo, hacer la consulta por `next dev` con `FILINGS_SOURCE=live`. Lo que sí garantiza hoy que el User-Agent no se filtra son los tests de `sec.test.ts` (ni en el log ni en el resultado) y la máscara de `SECRET_ENV_VARS` en el tracing.
- **Dónde:** tarea 9.3 de `add-filings-agent`.

### La API de observaciones corta en `limit` sin avisar

- **Qué pasa:** `GET /api/public/v2/observations` devuelve como mucho `limit` resultados, del más nuevo al más viejo, y el resto queda en otra página.
- **Cómo se nota:** con `limit=100` y una ventana de una semana, las 100 raíces eran de las evals de ese día, y parecía que no había trazas de otros entornos.
- **Cómo se resuelve:** acotar la ventana (`fromStartTime`, `toStartTime`), filtrar por `environment` o seguir la paginación de `meta`. Para contar o sumar costos, verificar que el total de resultados sea menor que `limit`.
- **Dónde:** tarea 9.3 de `add-filings-agent`.

### El gateway nombra el modelo con el prefijo `system.ai.`

- **Qué pasa:** en Langfuse, las generaciones llegan como `system.ai.gpt-6-sol`, no como `gpt-6-sol`. Un modelo cargado con el patrón `(?i)^(gpt-6-sol)$` no coincide, y el costo queda en 0.
- **Cómo se nota:** la generación tiene uso de tokens pero `costDetails` vacío.
- **Cómo se resuelve:** un patrón que acepte el prefijo, como el que ya funciona para el mini: `(?i)^(system\.ai\.)?gpt-6-sol$`. Langfuse calcula el costo al recibir la generación: cambiar el modelo no corrige las anteriores.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### Cada modelo informa tipos de uso distintos

- **Qué pasa:** `gpt-6-sol` informa `input`, `input_cached_tokens`, `input_cache_creation` (lo que escribe en la caché) y `output`, pero no `output_reasoning_tokens`. `gpt-5-4` y el mini no informan `input_cache_creation`.
- **Cómo se nota:** un precio sin `input_cache_creation` cobra 0 por cerca del 11 % de la entrada de una corrida.
- **Cómo se resuelve:** antes de cargar el precio, mirar qué claves trae `usageDetails` en una generación real del modelo y ponerle precio a cada una.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### La caché de una corrida "fría" es más baja

- **Qué pasa:** la primera corrida después de un rato (o de cambiar el prompt) escribe la caché; las siguientes la leen.
- **Cómo se nota:** con `gpt-6-sol`, la primera de tres corridas seguidas leyó de la caché el 88,5 % de la entrada, y la segunda y la tercera, el 91,6 % y el 92,3 %.
- **Cómo se resuelve:** comparar una corrida fría con otra fría, no con el promedio de varias seguidas.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### Un ID de modelo mal escrito falla en todos los casos, sin tokens

- **Qué pasa:** `MODEL_FILINGS` con un ID que el gateway no conoce pasa la validación de `lib/env.ts` (solo exige que no esté vacío). El gateway responde 400 `unknown model`.
- **Cómo se nota:** la corrida da 0/14 con 0 tokens, y cada caso dice `AI_NoOutputGeneratedError`. La causa real está más arriba en el log, en la etapa `model`.
- **Cómo se resuelve:** corregir el ID. Para confirmarlo, listar los modelos con `GET <gateway>/v1/models`.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

## TypeScript y JavaScript

### Sin grupos con nombre en las regex

- **Qué pasa:** el `tsconfig` tiene `target: ES2017`, y los grupos con nombre (`(?<name>...)`) son de ES2018.
- **Cómo se nota:** `tsc` falla con TS1503.
- **Cómo se resuelve:** grupos posicionales. Los lookbehind (`(?<!...)`) sí andan, porque son del motor y no de la sintaxis que chequea `tsc`.
- **Dónde:** `evals/filings/summary-checks.ts`.

### Un mapa de conjuntos genéricos necesita funciones

- **Qué pasa:** `{ "market-data": suiteA, filings: suiteB }` tiene tipo `EvalSuite<A> | EvalSuite<B>`, y `runSuite(SUITES[agent])` no compila, porque TypeScript no infiere un genérico desde una unión.
- **Cómo se resuelve:** guardar funciones que ya llaman con su tipo: `{ filings: () => runSuite(filingsEvalSuite) }`.
- **Dónde:** `scripts/eval.ts`.

### `String.replace` interpreta `$` en el reemplazo

- **Qué pasa:** en el texto de reemplazo, `$&`, `` $` `` y `$'` insertan partes del texto original. Un reemplazo con código Markdown (comillas invertidas después de un `$`) corrompió un archivo.
- **Cómo se resuelve:** `split(a).join(b)` o una función como reemplazo (`replace(a, () => b)`), que no interpreta `$`.
- **Dónde:** edición de `design.md` en la 8.3.

### `Intl.NumberFormat("es-ES")` no agrupa los números de 4 cifras

- **Qué pasa:** en español, la convención es no separar los miles con 4 cifras (`1385`), y `Intl` la sigue.
- **Cómo se nota:** "1385,1 millones" en vez de "1.385,1 millones".
- **Cómo se resuelve:** `formatSpanishValue` agrupa a mano, siempre de a tres.
- **Dónde:** `lib/agents/filings/format.ts` y la Decisión 18 del design.
