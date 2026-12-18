---
name: guias
description: Cómo escribir o actualizar la documentación del sistema en docs/guias/. Usala en la sección "Documentación" de tasks.md de un cambio de OpenSpec, o cuando haya que crear o actualizar una guía.
---

# Guías de docs/guias/

La documentación vive en `docs/guias/`, organizada por tema general del sistema (el harness, las evals, los datos de la SEC, el tracing, la seguridad, la UI…), no por cambio ni por sección. No se crean archivos de learnings por sección ni por cambio.

## Pasos

1. Revisá qué cambió y qué guías hay que actualizar o crear.
2. Proponeme qué guías se tocan y el índice de cada guía nueva. Frená hasta que lo apruebe.
3. Escribí las guías aprobadas:
   - Cada guía explica cómo funciona esa parte hoy: palabras simples, código real del repo, qué entra y qué sale de cada pieza, y una sección final "Para recordar".
   - El estilo de referencia es `docs/guias/como-funciona-filings-sec.md`.
   - Verificá el código y los números contra el repo. Las decisiones salen del `design.md` del cambio.
   - Si una guía cambia, se actualiza en el lugar: sin secciones de "antes" y "después".
4. Sumá cada guía nueva a `docs/guias/README.md`.
5. Si en el cambio apareció un problema que sirve como anécdota para un post o una entrevista, proponeme agregarlo a `docs/learnings/hallazgos.md`.
