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
- **Cómo se resuelve:** una proyección para el modelo (`toModelView`), separada del resultado completo que usa la verificación. Conectarla en el harness es la tarea 6.3.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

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

## Entorno

### `tsx` con `await` de nivel superior

- **Qué pasa:** sin `"type": "module"` en `package.json`, un `.ts` suelto compila a CommonJS y falla con "Top-level await is currently not supported".
- **Cómo se resuelve:** usar la extensión `.mts` para scripts temporales, o envolver el código en una función `async`.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).
