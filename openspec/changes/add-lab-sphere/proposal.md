# Proposal

## Why

Más adelante, Research Desk va a tener un orquestador que coordina varios agentes. Lo queremos representar con una esfera de partículas que "piensa" mientras trabaja. Es una pieza visual delicada: el look (densidad, color, brillo, movimiento) se ajusta a ojo y necesita iteración en vivo antes de integrarla. Por eso primero la construimos aislada, en una página de laboratorio con controles. Al mismo tiempo, la app pasa a un tema oscuro único, que es el fondo sobre el que la esfera tiene sentido.

## What Changes

- **BREAKING (visual):** toda la app pasa a un único tema oscuro (fondo casi negro, alrededor de `#080808`, y acentos en la paleta cálida amarillo → ámbar → naranja). No hay selector de tema ni `next-themes`: la clase `dark` va fija en `<html>`, con `color-scheme: dark`, y se usan las variables CSS de shadcn. El modo claro actual desaparece.
- Revisión de contraste (WCAG AA en texto) de los componentes actuales sobre el tema nuevo: `MarketDataDesk`, `AgentTrace`, `AnswerCard`, `QuestionForm`, `ErrorNotice`, inputs y botones.
- Nuevo componente reutilizable `OrchestratorSphere` (props `state`, `steps`, `config`; sin lógica propia):
  - Cáscara: malla pareja de partículas sobre la superficie, prácticamente estática, con contorno iluminado (blanco con tinte amarillo arriba a la izquierda, naranja/rojo abajo a la derecha), halo en el borde superior y polvo de fondo.
  - Nube interior: un cúmulo volumétrico separado de la cáscara, con color según la posición horizontal en pantalla y movimiento por un campo de flujo suave.
  - Estados `idle`, `thinking`, `working` y `done`, con transiciones graduales.
  - Tarjetas de pasos efímeras que nacen de la esfera por un tentáculo de partículas.
  - Accesibilidad (`prefers-reduced-motion`, región `aria-live`), fallback sin WebGL y presupuesto de rendimiento.
- Nueva página `/lab/sphere`, solo en desarrollo (404 en producción), con la esfera cargada de forma diferida y un panel de controles: parámetros de cada capa, dirección de la luz, cambio de estado, simulación de pasos y exportación/importación de la configuración en JSON validado con zod.
- Nuevas dependencias de render 3D (Three.js y React Three Fiber) y, según lo que se decida, una para el panel de controles. Todas quedan como **decisión pendiente** en el design y se instalan solo con aprobación explícita.
- Este cambio no toca los agentes, la API, el tracing ni las evals.

## Capabilities

### New Capabilities
- `app-theme`: el tema visual único de la app (oscuro, paleta cálida de acentos) y los requisitos de contraste que deben cumplir todos los componentes.
- `orchestrator-sphere`: el componente visual del orquestador: capas de partículas, estados y sus transiciones, tarjetas de pasos, accesibilidad, fallback y rendimiento. Se controla solo por props, para reutilizarlo en la app sin cambios.
- `sphere-lab`: la página de laboratorio solo para desarrollo: el panel de controles, la simulación de estados y pasos, y la exportación/importación validada de la configuración.

### Modified Capabilities

Ninguna. `agent-chat-ui` no cambia de comportamiento: los componentes se ven distinto por el tema nuevo, pero sus requisitos siguen iguales. El contraste queda cubierto por `app-theme`.

## Impact

- **Código modificado:** `app/globals.css` (tokens del tema oscuro y variante `dark`) y `app/layout.tsx` (clase `dark` y `color-scheme`). Si la revisión de contraste lo exige, también ajustes chicos de clases en los componentes de `app/_components/` y `components/ui/`.
- **Código nuevo:** el componente de la esfera (shaders, geometrías, estados, tarjetas) en una carpeta propia, independiente del lab, y la ruta `app/lab/sphere/` con el panel.
- **Dependencias:** `three`, `@react-three/fiber` y `@types/three`. Opcionalmente, `@react-three/drei` y una librería de panel (`leva` o `lil-gui`), o ninguna si el panel se arma con shadcn. Todo sujeto a aprobación (ver design).
- **Bundle:** Three.js se carga solo en `/lab/sphere`, con carga diferida. La página principal no carga código de render 3D. Su JavaScript crece un poco (~3.5 %) por cómo Turbopack reparte zod, y se acepta (ver la Decisión 3 del design).
- **Sistemas externos:** ninguno. El lab no hace requests de red, no envía telemetría y no carga assets remotos.
- **Fuera de alcance:** integrar la esfera en la pantalla principal o conectarla al orquestador real; el orquestador en sí; tema claro o selector de tema; persistir la configuración en el servidor.
