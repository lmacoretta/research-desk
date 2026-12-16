# Guías

Acá van las guías de cómo funciona cada parte del sistema, escritas en palabras simples y con código real del repo.

A diferencia de `docs/learnings/`, que cuenta qué se hizo en cada sección de un cambio, una guía explica una parte del sistema tal como está hoy: se actualiza cuando esa parte cambia.

- [Cómo funciona el harness](como-funciona-el-harness.md): el recorrido de una consulta a un agente, qué pone el core y qué aporta cada agente, cómo se verifica que el modelo no invente datos y cómo se expone un agente como endpoint.
- [Cómo funcionan las evals](como-funcionan-las-evals.md): qué es un caso y un check, cómo se corren con el modelo real sobre fixtures, por qué se miran 3 corridas y la trampa que cubre cada caso de Filings.
