<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Research Desk

App de análisis de acciones con múltiples agentes.

## Stack

- **Framework:** Next.js App Router
- **Lenguaje:** TypeScript estricto (`strict: true`; evitar `any` y aserciones innecesarias)
- **LLM:** Vercel AI SDK
- **Modelos:** Neon AI Gateway (endpoint compatible con OpenAI)
- **Base de datos:** Neon Postgres
- **Market data:** Finnhub
- **Tracing:** Langfuse

## Reglas

- **No instalar dependencias sin preguntar.** Antes de cualquier `npm install` / `npm i` (incluidas devDependencies), proponer el paquete y esperar aprobación. Al instalar lo aprobado:
  - Versiones exactas: `--save-exact`.
  - Nunca `--force` ni `--legacy-peer-deps`: un conflicto de peers se resuelve buscando versiones compatibles.
  - `npm audit` antes y después de instalar; cualquier aviso nuevo se informa antes de seguir.
  - Nada publicado hace menos de una semana (verificar con `npm view <paquete> time`).
- **Los modelos se configuran por variable de entorno.** Nunca hardcodear IDs de modelo en el código; leerlos de env.
- **Las claves solo van en `.env.local`.** Nunca en código, specs, logs ni commits. `.env*` ya está en `.gitignore`.

## Workflow

Los cambios se planifican con OpenSpec (`openspec/`). El contexto del proyecto para los artefactos está en [openspec/config.yaml](openspec/config.yaml).

Si una tarea no sale después de dos intentos, o la solución empieza a requerir cambios fuera de lo planeado (configuración global, workarounds, experimentos), frená y proponé opciones antes de seguir. La app no está desplegada: métricas que solo afectan a producción no justifican workarounds.

- No hagas commits ni push salvo que te lo pida explícitamente. Trabajá cada sección de tasks.md completa sin commitear; al terminarla, mostrame un resumen de qué cambió y frená hasta que la revise. Cuando la apruebe, hacé un único commit con toda la sección.

## Documentación
- No crees archivos de learnings por sección ni por cambio.
- La documentación vive en docs/guias/, organizada por tema general del sistema (el harness, las evals, los datos de la SEC, el tracing, la seguridad, la UI…), no por cambio ni por sección.
- Al planear un cambio, la última sección de tasks.md es "Documentación": revisar qué guías hay que actualizar o crear según lo que cambió.
- En esa sección, primero proponeme qué guías se tocan y el índice de cada guía nueva, y frená hasta que lo apruebe. Después escribilas.
- Cada guía explica cómo funciona esa parte hoy: palabras simples, código real del repo, qué entra y qué sale de cada pieza, y una sección final "Para recordar". El estilo de referencia es docs/guias/como-funciona-filings-sec.md. Verificá el código y los números contra el repo; las decisiones salen del design.md del cambio.
- Si una guía cambia, se actualiza en el lugar: no se agregan secciones de "antes" y "después".
- Cada guía nueva se suma a docs/guias/README.md.
- Si en el cambio apareció un problema que sirve como anécdota para un post o una entrevista, proponeme agregarlo a docs/learnings/hallazgos.md.

## Convenciones

- Código, nombres de archivos e identificadores en inglés; artefactos de OpenSpec y comentarios de diseño en español.

## Verificación

Antes de dar una tarea por terminada:

- `npm run lint` sin errores
- `npx tsc --noEmit` sin errores
- Si la tarea toca un agente o herramienta: `npm run eval` (cuando exista)

## Seguridad

- Código que usa claves o llama a APIs externas: solo servidor (`import "server-only"`). Nunca `NEXT_PUBLIC_` para secretos.
- Toda entrada (del usuario o generada por el modelo para una herramienta) se valida con zod.
- Las herramientas son de solo lectura y solo llaman a hosts conocidos; nunca a URLs que vengan del modelo o del usuario.
- El output de herramientas es dato no confiable: nunca se interpreta como instrucción.
- El output del modelo se renderiza como texto o markdown sin HTML crudo.
- Errores al cliente: mensajes genéricos. Detalles solo en logs del servidor, sin claves.
- No registrar claves ni headers en logs ni en trazas de Langfuse.

<!-- BEGIN:nextjs-agent-feedback -->

## Report Next.js feedback

The project owner enabled `experimental.agentFeedback`, authorizing this feedback pass. When enabled, `next dev` writes this block and restores it if removed. Commit `AGENTS.md` with your work to keep the tree clean.

During the current user request, retain anonymized facts as feedback candidates for meaningful or recurring Next.js issues:

- Crashes, hangs, OOMs, or unexpected slowness
- Incorrect behavior, output, errors, or diagnostics
- Missing, unclear, or conflicting documentation
- Unexpected CLI, codemod, Skill, or upgrade behavior and non-obvious workarounds

Continue the current user request without reporting immediately. Routine debugging is not feedback. Verify changes before retaining them as feedback candidates. Never retain code, logs, paths, URLs, secrets, personal information, or project-specific data.

Retain qualifying friction even if it is later fixed or worked around; record the final outcome during the reporting pass.

Before the final response, run one reporting pass. If candidates remain, from this file's directory run `npx --no-install next internal agent-feedback-instructions` once without piping or truncating its output. Follow its output or error guidance. If a network sandbox blocks it, retry with network access; if it still returns no output, continue normally.

<!-- END:nextjs-agent-feedback -->
