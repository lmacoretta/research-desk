# 1. Preparación: decisiones, dependencias y línea de base

## Qué se hizo

- Cerré las cuatro decisiones pendientes del design: corte del harness, caché, herramientas y exposición.
- Sumé el crecimiento al alcance del cambio, y una regla para los años fiscales que cruzan el inicio de la ventana.
- Actualicé `cross-spawn` de 7.0.6 a 7.1.2. Solo cambió `package-lock.json`.
- Corrí 3 veces las evals de Market Data sobre el código actual, como línea de base para la migración al harness de la sección 2.

Archivos: `openspec/changes/add-filings-agent/{design,tasks,proposal}.md`, las specs del cambio y `package-lock.json`.

## Conceptos clave

- **Dependencia transitiva:** un paquete que no está en mi `package.json` pero que traen otros. `cross-spawn` lo piden `eslint`, `shadcn` (vía `execa`) y `@ai-sdk/mcp`, todos con `^7`. Como el rango ya acepta 7.1.2, alcanza con mover la versión dentro del lockfile, sin tocar `package.json`.
- **`npm update <paquete>`:** sube un paquete a la versión más alta que permiten los rangos que ya están declarados, y no toca nada más. Es lo opuesto a `npm audit fix --force`, que puede saltar a una versión mayor.
- **Línea de base:** una medición del comportamiento antes de un refactor, contra la que comparar después. Acá es por caso: no alcanza con que el total sea igual, cada caso tiene que mantenerse.

## Decisiones

| Decisión | Elegida | Por qué |
|---|---|---|
| Corte del harness (D2) | B: cada agente es una definición, y el harness pone el resto | Menos código duplicado sin cambiar el esquema de Market Data |
| Caché (D6) | En memoria, con el dataset normalizado y 12 h de TTL | Sin dependencias nuevas mientras la app no está desplegada |
| Herramientas (D10) | Una sola, `getFinancials` | Varias métricas en un paso |
| Exposición (D14) | Endpoint + script + evals | Nada que tirar cuando llegue el router |

- **Crecimiento:** entra al alcance porque es la pregunta más común. Lo calcula el código, igual que los `changes` de Market Data. Si falta un operando o la base es cero o negativa, queda no calculable, nunca 0 %.
- **Ventana y años fiscales:** el FY2022 de ELF empieza en abril 2021, así que sus Q1–Q3 quedan antes de 2022. En lugar de mover la ventana por empresa, la herramienta informa `outsideWindow` con esos trimestres. Así el modelo puede decir que están fuera del historial, no que faltan datos.
- **`cross-spawn` 7.1.2 y no 8.0.0:** la 8 es una versión mayor que no pide ningún paquete, y se publicó hace menos tiempo. 7.1.2 se publicó el 2026-11-29: más de una semana antes, como pide AGENTS.md.

## Problemas

- **`npm update` dijo "removed 18 packages", pero el lockfile solo cambió en las 3 líneas de `cross-spawn`.** Lo revisé con `git diff`: eran paquetes que estaban en `node_modules` sin estar en el lockfile, probablemente de otra rama, y npm los limpió al reconciliar. `package.json` no cambió.
- **`npm audit` sigue mostrando un aviso bajo de `minimatch`,** en paquetes de tooling. No es parte de este cambio y no lo toqué. No apareció ningún aviso nuevo.
- **No hay `gh` en el entorno,** así que el issue #1 lo interpreté con `npm audit`. Después confirmé que era `cross-spawn`.

## Línea de base de Market Data

Fuente de fixtures, fecha de referencia 2025-01-31, 0 requests a `finnhub.io` en las tres corridas.

| Caso | Corrida 1 | Corrida 2 | Corrida 3 |
|---|---|---|---|
| close-on-date | pasa | pasa | pasa |
| yesterday-close | pasa | pasa | pasa |
| range-change | pasa | pasa | pasa |
| pe-ratio | pasa | pasa | pasa |
| margins | pasa | pasa | pasa |
| quote-plus-metric | pasa | pasa | pasa |
| compare-two-tickers | pasa | pasa | pasa |
| unknown-ticker | pasa | pasa | pasa |
| inverted-range | pasa | pasa | pasa |
| missing-metric | pasa | pasa | pasa |
| **Total** | 10/10 | 10/10 | 10/10 |

Todos los casos pasan 3/3, así que después de la migración ninguno puede bajar sin explicación. Cada corrida usó unos 50.000 tokens, casi todos de entrada.

## Para recordar

- Antes de un refactor, medir por caso y guardar la tabla: es lo único que permite decir "no cambió nada" con evidencia.
- Una vulnerabilidad en una dependencia transitiva casi siempre se arregla moviendo el lockfile dentro de los rangos que ya existen, sin `--force` ni versiones mayores.
