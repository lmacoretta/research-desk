# 1. Tema oscuro

## Qué se hizo
- Antes de tocar nada, medí la línea base del JavaScript de `/`: 7 archivos, 975 319 bytes. Es la referencia para comprobar después que Three.js no llega a la página principal.
- `app/globals.css`: reemplacé el modo claro por un único bloque `.dark` con tokens en hex: fondo `#080808`, sección `#0d0d0d`, tarjeta `#141414`, ámbar `#F5A934` como acento y anillo de foco, y cinco tokens `--accent-*` con la paleta de la esfera. Agregué `@custom-variant dark` y `color-scheme: dark`.
- `app/layout.tsx`: `<html class="dark">` con `colorScheme: "dark"`.
- `app/theme-contrast.test.ts`: lee los tokens del CSS y calcula el contraste WCAG de 25 combinaciones que usan los componentes, más un control negativo.
- Ajustes de contraste en `components/ui/trace.tsx` y `app/_components/agent-trace/agent-trace.tsx`: `/70` y `opacity-60` pasaron a `/80`.

## Conceptos clave
- **Contraste WCAG:** relación entre las luminancias relativas de dos colores, `(L1 + 0.05) / (L2 + 0.05)`. AA pide 4.5:1 para texto normal, 3:1 para texto grande y 3:1 para elementos que no son texto, como el anillo de foco. Los controles deshabilitados están exentos.
- **Composición de opacidad:** `text-muted-foreground/70` no es un color, es un color con alfa. Lo que ve el ojo es la mezcla con el fondo (`c·α + fondo·(1−α)`), y el contraste hay que medirlo sobre esa mezcla. El test lo hace.
- **`@custom-variant dark`:** en Tailwind v4, `dark:` responde por defecto a `prefers-color-scheme`. Con `@custom-variant dark (&:is(.dark *))` pasa a depender de la clase `dark`.
- **`color-scheme: dark`:** le dice al navegador que dibuje oscuros sus propios controles (scrollbars, autocompletado, selección), que no siguen nuestro CSS.

## Decisiones
- **Tokens en hex y no en oklch.** shadcn genera oklch, pero en hex el test puede leer el CSS y calcular el contraste sin convertir espacios de color. La alternativa era duplicar los valores en el test, y se desincronizarían.
- **Un solo bloque `.dark` y la clase fija en `<html>`, sin `next-themes`.** Con un solo tema, una librería de temas solo sumaría una dependencia y un script en `<head>`.
- **Control negativo automatizado:** en lugar de romper el CSS a mano y revertirlo, el test arma una copia de los tokens con `#555555` y comprueba que falla. Así el control corre siempre.
- **Página temporal para verificar:** para ver todos los estados de `AgentTrace` y `AnswerCard` sin consultar al modelo, usé una página con datos de ejemplo que borré al terminar. Sacar las capturas con `prefers-reduced-motion` frena el shimmer y permite comparar píxel a píxel.

## Problemas
- **El modo oscuro del sistema ya rompía la app.** Sin `@custom-variant`, las clases `dark:` de `button` y `textarea` se activaban con el sistema operativo en oscuro, sobre tokens claros. Quedó corregido.
- **"Analizar" no cumplía AA:** blanco sobre naranja daba 2.8:1. Con texto oscuro sobre ámbar da 10.1:1.
- **Las opacidades:** con los tokens solos, todo pasaba. Al componer `text-muted-foreground/70` sobre la tarjeta aparecía un 4.1:1, y `opacity-60` daba 3.4:1. Sin medir las combinaciones reales, esos dos casos se habrían escapado.
- **La página temporal no podía ser un Server Component:** le pasaba una función (`onSubmit`) a `QuestionForm`, que es un Client Component, y eso no se puede serializar. La marqué como `"use client"`.

## Para recordar
- El contraste se mide sobre lo que se ve: un color con opacidad se compone con su fondo antes de medir.
- Un test que lee la fuente de verdad (el CSS) evita que los valores del test se desincronicen de los reales.
