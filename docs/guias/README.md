# Guías

Acá van las guías de cómo funciona cada parte del sistema, escritas en palabras simples y con código real del repo.

Cada guía explica una parte del sistema tal como está hoy: se actualiza cuando esa parte cambia.

- [Cómo funciona el harness](como-funciona-el-harness.md): el recorrido de una consulta a un agente, qué pone el core y qué aporta cada agente, cómo se verifica que el modelo no invente datos y cómo se expone un agente como endpoint.
- [Cómo funcionan las evals](como-funcionan-las-evals.md): qué es un caso y un check, cómo se corren con el modelo real sobre fixtures, por qué se miran 3 corridas y la trampa que cubre cada caso de Filings.
- [Cómo funciona Market Data](como-funciona-market-data.md): Finnhub y sus rarezas, la fuente y los fixtures, las tres herramientas, las citas con ruta de campo, la verificación y las variaciones con marcadores.
- [Cómo funciona el tracing](como-funciona-el-tracing.md): spans y traces, `setupTracing` y el estado en `globalThis`, los SpanProcessor, la máscara de secretos, `after()` para el flush y el costo en Langfuse.
- [Configuración, secretos y seguridad](configuracion-y-seguridad.md): `env.ts` y `EnvError`, qué es secreto, la clave en el header, SSRF y path traversal, `turbopackIgnore`, `server-only` y `--conditions=react-server`.
- [Cómo funciona la UI del chat](como-funciona-la-ui-del-chat.md): `useChat`, las partes del mensaje, `AgentTrace` genérico, `describe-step`, los errores en pantalla y el render sin HTML.
- [Cómo funciona Filings (los datos de la SEC)](como-funciona-filings-sec.md): la SEC y XBRL, cómo se traen los datos (mapa de tickers, CIK, limitador y caché), los fixtures con señuelos, la normalización como planilla, las trampas con sus números reales, la tool `getFinancials`, la verificación por celda y cómo se eligió el modelo.
