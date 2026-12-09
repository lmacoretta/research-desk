# Design

## Context

- Motivación: ver proposal.md (Why). Requisitos: ver `specs/app-theme`, `specs/orchestrator-sphere` y `specs/sphere-lab`.
- Next.js 16.4.6 (App Router, `cacheComponents: true`), React 19.3.0, Tailwind v4, shadcn con estilo `radix-nova`, color base `neutral` y `cssVariables: true`. Antes de usar `next/dynamic`, `notFound()` o `metadata`, se contrasta cada API con `node_modules/next/dist/docs/`: la guía `lazy-loading.md` ya confirma que `ssr: false` solo se permite dentro de un Client Component.
- **Tema actual:** `app/globals.css` define en `:root` solo el modo claro y no declara `@custom-variant dark`. En Tailwind v4, la variante `dark:` responde por defecto a `prefers-color-scheme`. Por eso, si el sistema operativo está en modo oscuro, hoy se aplican las clases `dark:` de `button.tsx` y `textarea.tsx`, y el shimmer de `shadcn/tailwind.css`, sobre tokens claros. Es un bug latente que este cambio cierra.
- **Contraste actual:** el botón principal ("Analizar") usa `bg-brand` (naranja `oklch(0.705 0.191 47.6)`) con texto blanco, lo que da unos **2.8:1**. No cumple AA hoy, y el tema nuevo lo corrige. `trace.tsx` atenúa los pasos `pending` con `opacity-60`. Sobre el fondo oscuro, eso deja el texto en unos 3.4:1, así que hay que revisarlo.
- Los componentes de `app/_components/` y `components/ui/` usan tokens (`bg-card`, `text-muted-foreground`, `bg-brand`, `bg-section`) y no colores sueltos. Cambiar los tokens alcanza para la mayor parte del tema.
- **Tests:** `node:test` + `tsx`, y `npm run test:ui` corre `app/**/*.test.ts(x)`. No hay test runner de navegador. La verificación visual del cambio anterior se hizo con Edge headless manejado por CDP desde un script de Node, sin dependencias, y se repite acá.
- **Dependencias:** AGENTS.md exige aprobación antes de instalar, y desde este cambio también `--save-exact`, nada de `--force` ni `--legacy-peer-deps`, `npm audit` antes y después, y nada publicado hace menos de una semana. Esas reglas se agregaron en un commit aparte, antes de la implementación.
- **Three.js eliminó el soporte de WebGL 1 en r163.** El requisito real es WebGL 2, y la detección del fallback tiene que probar `webgl2`.

## Goals / Non-Goals

**Goals:**
- Que el componente de la esfera dependa solo de sus props y de su propio código, sin nada del lab, para que la integración futura sea importar y pasar `state`/`steps`/`config`.
- Que toda la lógica no visual (configuración, interpolación de estados, diff de pasos, ubicación de tarjetas, texto accesible y geometría) sean funciones puras con tests en `node:test`.
- Nada de render 3D en `/`: Three.js y R3F solo en un chunk que carga el lab. (El objetivo inicial era "cero peso extra"; ver la Decisión 3.)
- Que el look se ajuste en vivo y quede guardado en un JSON versionado.

**Non-Goals:**
- Simulación de fluidos real. Alcanza con que la nube "parezca" humo.
- Interacción con el puntero, controles de cámara u órbita.
- Tests automáticos de píxeles en CI. La verificación visual es manual o con scripts ad hoc de CDP, sin commitear.
- Soporte de WebGL 1. Sin WebGL 2 se usa el fallback.
- Postprocesado (bloom u otros pases). El brillo sale de la mezcla aditiva y de los shaders de cada capa.

## Decisions

### 1. Estructura de módulos

```
app/
  _components/
    orchestrator-sphere/              # reutilizable; no importa nada de app/lab
      index.ts                        # export OrchestratorSphere + tipos + config
      types.ts                        # SphereState, SphereStep, StepStatus
      config.ts                       # esquema zod, DEFAULT_SPHERE_CONFIG, parseSphereConfig
      palette.ts                      # hex de la paleta cálida (fuente única para los shaders)
      state-params.ts                 # parámetros por estado + interpolación (puro)
      step-events.ts                  # diff de pasos por id → aparece / avanza / termina (puro)
      card-layout.ts                  # ubicación sin superposición, PRNG con seed (puro)
      describe.ts                     # texto de la región aria-live (puro)
      geometry.ts                     # puntos de cáscara, nube, halo y polvo (puro, con seed)
      orchestrator-sphere.tsx         # "use client": contenedor, aria-live, detección de WebGL 2,
                                      # movimiento reducido, fallback y carga diferida de la escena
      step-cards.tsx                  # tarjetas en DOM superpuestas al canvas
      sphere-fallback.tsx             # SVG estático generado con geometry.ts
      scene/                          # todo lo que importa three / R3F; solo se carga con dynamic()
        sphere-canvas.tsx             # <Canvas>: dpr, frameloop, visibilidad, contexto perdido
        layers/{shell,ambient,cloud,rise,bursts,tentacles}.ts
        shaders/{noise,shell,ambient,cloud,rise,bursts,tentacles}.ts   # GLSL como strings TS
  lab/
    sphere/
      page.tsx                        # Server Component: notFound() en producción
      sphere-lab.tsx                  # "use client": estado del lab + <OrchestratorSphere>
      control-panel.tsx               # panel (según la Decisión 9)
      config-io.tsx                   # exportar / importar / reset
      sample-steps.ts                 # textos fijos de pasos simulados
```

- Va en `app/_components/` y no en `lib/`, porque `lib/` es solo servidor (`server-only`) desde el cambio anterior.
- Los shaders van como strings en archivos `.ts`, no como `.glsl`. Así no hace falta configurar un loader en Turbopack ni sumar dependencias (`glslify`, `raw-loader`).
- **Alternativa descartada:** poner el componente dentro de `app/lab/sphere/`. La integración tendría que importar desde la carpeta del lab o mover archivos, y eso contradice "reutilizarlo sin cambios".

### 2. Tema oscuro único

- `app/layout.tsx`: `<html className="dark …" style={{ colorScheme: "dark" }}>`. Además, `color-scheme: dark` en `:root` dentro de `globals.css`, para que valga antes de hidratar.
- `globals.css`: `@custom-variant dark (&:is(.dark *));`, como en la plantilla de shadcn. Así `dark:` deja de depender del sistema operativo. Los tokens van en un solo bloque `.dark` (convención de shadcn) y se elimina el bloque claro.
- Los valores de los tokens se escriben en **hex**, no en `oklch` como genera shadcn. Así un test (`app/theme-contrast.test.ts`) puede leer el bloque `.dark` y calcular el contraste WCAG de cada par texto/fondo sin convertir espacios de color.

| Token | Valor propuesto | Contraste relevante |
|---|---|---|
| `--background` | `#080808` | — |
| `--section` | `#0d0d0d` | — |
| `--card`, `--popover` | `#141414` | — |
| `--foreground`, `--card-foreground` | `#ededed` | 17.1:1 sobre fondo, 15.7:1 sobre tarjeta |
| `--muted` | `#1a1a1a` | — |
| `--muted-foreground` | `#a1a1a1` | 7.7:1 sobre fondo, 7.1:1 sobre tarjeta, 6.7:1 sobre `muted` |
| `--primary` / `--primary-foreground` | `#ededed` / `#141414` | 15.7:1 |
| `--brand` / `--brand-foreground` | `#F5A934` (ámbar) / `#080808` | 10.1:1 (hoy: 2.8:1) |
| `--ring` | `#F5A934` | 10.1:1 sobre fondo (foco ≥ 3:1) |
| `--destructive` | `#ff6467` | 6.4:1 sobre tarjeta |
| `--success` | `#22c55e` | 8.1:1 sobre tarjeta |
| `--border` / `--input` | blanco al 10 % / 15 % | no es texto; separa las superficies |

- Tokens de acento nuevos para la paleta, uno por hex (`--accent-yellow` `#F9D74F`, `--accent-gold` `#F6C93A`, `--accent-amber` `#F5A934`, `--accent-orange` `#EC7A2B`, `--accent-red` `#E4572A`). Hoy los usa solo la esfera. `palette.ts` repite los hex para los shaders, y un test comprueba que coinciden con los de `globals.css`.
- Pasos `pending` de `trace.tsx`: se reemplaza `opacity-60` por un color que mantenga 4.5:1 (por ejemplo, `text-muted-foreground` sin opacidad y el punto de estado atenuado). Es un cambio chico en un componente generado por shadcn y queda comentado.
- **Alternativa descartada:** `next-themes` con un tema forzado. Suma una dependencia y un script en `<head>` para un problema que no existe con un solo tema.

### 3. Página solo en desarrollo

`app/lab/sphere/page.tsx` es un Server Component que hace `if (process.env.NODE_ENV === "production") notFound();` antes de renderizar. `NODE_ENV` se reemplaza en el build, así que en producción la ruta se prerenderiza como 404. Ningún archivo de la app enlaza al lab.

**Alternativa considerada:** usar `pageExtensions` en `next.config.ts` para que `page.dev.tsx` solo exista en desarrollo. Saca la ruta del build entero, pero cambia una convención global (hay que listar todas las extensiones) por una sola página. El chunk del lab queda en el build de producción aunque nadie lo pueda pedir. Se acepta, porque `/` no lo referencia y eso se verifica.

**Medición en la tarea 2.6 y ajuste aprobado por el usuario (2026-12-04):** `/` no referencia el chunk del lab ni Three.js, pero su JavaScript pasó de **975 333 a 1 009 198 bytes (+3.47 %)**, y la spec pedía como máximo un 2 %.
- **Causa:** zod ahora lo usan `/` y el lab (`config.ts`). Turbopack lo separa en un chunk compartido, y `/` pierde parte del tree-shaking que tenía cuando zod estaba en su propio chunk. Por eso carga código del AI SDK que antes se descartaba.
- **Variantes probadas para evitarlo:**
  - Un `import()` del lab dentro de la rama de desarrollo deja `/` idéntico a la línea base, pero en `next dev` la validación de Cache Components falla en cada request ("module factory is not available").
  - El import estático con el único uso dentro de un `else` no sirve: Turbopack conserva la referencia al Client Component.
  - `pageExtensions` por fase funcionaría, pero cambia una convención global y dejó tipos generados viejos en `.next` al pasar de una variante a otra.
- **Decisión:** se mantiene `notFound()`. Cierra la ruta en producción, aunque no saca el código del lab del build. Se acepta el crecimiento: la app no se va a desplegar por ahora, `/` sigue sin cargar render 3D (verificado), y la integración de la esfera en `/`, en un cambio posterior, va a sumar zod y la esfera a `/` de todas formas. El escenario de la spec queda en "sin código de render 3D en `/`", sin el tope del 2 %.

### 4. Carga diferida del render 3D

- `OrchestratorSphere` es liviano: DOM, tarjetas, región `aria-live`, fallback SVG y detección. Importa la escena con `dynamic(() => import("./scene/sphere-canvas"), { ssr: false, loading: () => <SphereFallback … /> })`, así `three` y `@react-three/fiber` quedan en un chunk aparte.
- Antes de pedir ese chunk, detecta WebGL 2 creando un `<canvas>` y llamando a `getContext("webgl2")`. Si falla, no descarga Three.js y muestra el fallback.
- El fallback SVG también hace de placeholder mientras carga el chunk, así no hay un salto de "vacío" a "esfera".
- **Verificación:** se mide el JavaScript que carga `/` antes y después del cambio (suma de los `<script>` del HTML prerenderizado) y se busca un identificador propio de Three.js (`WebGLRenderer`) en esos archivos. La medición se anota; no tiene tope (ver la Decisión 3).

### 5. Escena: capas, objetos y ciclo de render

- **Seis capas, un objeto `THREE.Points` y un draw call cada una:** cáscara, ambiente (halo + polvo, distinguidos por un atributo), nube, partículas que suben, ráfagas y tentáculos. Las ráfagas y los tentáculos usan un *pool* fijo de partículas cada uno.
- Los objetos se crean de forma imperativa (`useMemo` → `new THREE.Points(geometry, new THREE.ShaderMaterial(...))`), se montan con `<primitive object>` y se liberan con `dispose()` en el cleanup del efecto. **Por qué:** el dispose queda explícito (requisito de liberación de recursos), se usan los tipos de `three` en lugar de los elementos JSX intrínsecos de R3F, y se evitan falsos positivos de `react/no-unknown-property` en lint.
- Cámara en perspectiva fija, sin controles. La esfera ocupa alrededor del **68 %** del lado menor del contenedor. (El valor inicial era 40 %, para dejar lugar a las tarjetas; el usuario lo subió el 2026-12-04 después de compararlo con la referencia, en la que la esfera domina la pantalla. Dónde van las tarjetas se resuelve en la tarea 6.2.)
- **Reloj propio:** cada cuadro suma `phase += flowSpeed * min(delta, 1/30)`. La fase se acumula en la CPU y se pasa como uniform, en lugar de usar `time * speed` en el shader. Así, cambiar la velocidad (por estado o desde el panel) no produce saltos, y volver de una pestaña oculta tampoco.
- **Pausa:** `frameloop` pasa a `"never"` con `document.visibilityState === "hidden"`, y vuelve a `"always"` al recuperar la visibilidad. Con movimiento reducido es `"demand"`, con un `invalidate()` por cada cambio de props.
- `dpr={[1, config.render.maxDpr]}` (R3F recorta al `devicePixelRatio` real). Opciones de WebGL: `antialias: false` (los puntos son redondos por shader), `alpha: true` y `powerPreference: "default"`.
- Partículas redondas: en el fragment shader, `discard` fuera del círculo de `gl_PointCoord` y un borde suave con `smoothstep`. Tamaño con atenuación por distancia y tope en píxeles.
- Mezcla aditiva (`THREE.AdditiveBlending`), `depthWrite: false` y `transparent: true` en todas las capas.

### 6. Cáscara, contorno, halo y polvo

- **Distribución:** red de Fibonacci (espiral áurea) sobre la esfera, con jitter tangencial chico generado con un PRNG con seed (`config.seed`). Distribuye los puntos de forma pareja, sin los polos densos de una grilla de latitud y longitud.
- **Contorno (en el vertex shader):** se calcula la normal en espacio de vista `n` y un término de Fresnel `rim = pow(1 - |dot(n, v)|, k)`, con `v` la dirección del punto hacia la cámara. (Al implementarlo se usó `v` en lugar de `n.z`: con perspectiva, el contorno visible no está exactamente en `n.z = 0`.) El color mezcla dos tonos según `dot(n.xy, lightDir)`: hacia la luz (arriba a la izquierda por defecto), blanco con tinte amarillo; del lado opuesto, naranja/rojo anaranjado. El brillo es `base + rim * rimIntensity`. Las partículas del hemisferio trasero se atenúan, para que el interior se vea tenue y el borde, brillante.
- **Halo:** partículas sueltas y finas alrededor de todo el contorno, en una banda de 1.02 a `config.shell.haloReach` (por defecto 1.4) veces el radio, más densas cerca del borde y que se desvanecen al alejarse. La densidad la fija `config.shell.haloDensity`. Que sea más denso del lado de la luz lo decide el shader: cada partícula tiene un umbral aleatorio y se ve si queda por debajo de la densidad de su lado. Así sigue a la luz sin rearmar la geometría. (Ajustado dos veces el 2026-12-04 a pedido del usuario: la primera versión era una mancha arriba, y la segunda cubría solo el arco superior.)
- **Variación por partícula:** cada punto de la cáscara lleva dos números aleatorios con seed (atributo `aRandom`), para el tamaño y el brillo. Cuánto se nota lo deciden `shell.sizeVariation` y `shell.brightnessVariation` (uniforms). El brillo usa `mix(1, 3·r², v)`: media 1, la mayoría tenue y unos pocos muy brillantes ("chispean").
- **Contorno, ancho y caída:** el exponente del Fresnel es `shell.rimPower`, y el brillo cae hacia el lado opuesto a la luz hasta `light.shadeLevel`, con un `smoothstep`.
- **Jitter:** el tangencial llega a `jitter · R` y rompe el patrón en espiral de la red; el radial queda en `jitter/4 · R`, para no desdibujar el contorno. **Polvo:** puntos muy tenues distribuidos en un volumen detrás de la esfera.
- La cáscara no rota.

### 7. Nube interior: campo de flujo — **APROBADA: opción A** (usuario, 2026-12-04)

En las dos opciones, la nube nace de una distribución volumétrica con seed (por ejemplo, una gaussiana achatada) recortada a `cloud.radius` veces el radio de la cáscara. `cloud.radius` tiene un tope de 0.6, así que el volumen base siempre queda dentro del 75 %. El color y la luz se calculan en el shader según la posición en la vista. La posición final (base más desplazamiento) pasa por un recorte suave al 75 % del radio: así el requisito de la spec se cumple con cualquier combinación válida de `cloud.radius` y `cloud.amplitude`, y el margen entre 0.6 y 0.75 evita que las partículas se amontonen contra el borde del recorte.

**Opción A: curl noise en el vertex shader (todo en GPU, sin estado).** Cada vértice calcula `p = base + curl(base * noiseScale + driftOffset, phase) * amplitude`, con `amplitude = cloud.amplitude` (en fracciones del radio de la cáscara). `phase` y `driftOffset` los acumula la CPU. La deriva desplaza el campo de ruido hacia la derecha, no las partículas, así la nube se mantiene centrada pero sus formas viajan hacia la derecha.
- *Costo:* por vértice y por cuadro, tres evaluaciones de simplex 3D con gradiente analítico (para el curl). Con alrededor de 10 000 partículas son unas 30 000 evaluaciones por cuadro, despreciable en cualquier GPU. No hace falta memoria extra, render targets ni extensiones. Es compatible con cualquier WebGL 2, no hay estado que perder si se pierde el contexto y es determinista, así que el movimiento reducido solo congela `phase`.
- *Límite:* es un desplazamiento, no una advección. Las partículas no "viajan" por el campo, así que no se forman filamentos largos ni remolinos que se enrosquen sobre sí mismos. La forma cambia como humo, pero dentro de una envolvente fija.

**Opción B: simulación en GPU con texturas (GPGPU / FBO ping-pong).** Las posiciones viven en dos texturas float (por ejemplo, 128×128 = 16 384 partículas). Un pase de simulación integra la velocidad de curl en cada cuadro y el shader de render lee la posición de la textura. Se puede usar `GPUComputationRenderer` de `three/examples/jsm` (MIT, viene con `three`).
- *Costo:* dos render targets `RGBA32F` (o `16F`) de 256 KB cada uno, más un pase extra por cuadro. Requiere `EXT_color_buffer_float`, que está en todo navegador de escritorio actual pero no en algunos móviles, donde hay que caer a half-float con menos precisión. Hace falta lógica de contención (una fuerza que devuelva las partículas al 75 % del radio) y de respawn. Si se pierde el contexto, se pierde el estado (aceptable: se reinicia). El movimiento reducido necesita pausar la simulación. Es más difícil de testear (estado en GPU) y requiere unas 2 a 3 veces más código.
- *Ventaja:* advección real, con filamentos, remolinos y estelas que se acumulan en el tiempo. Se parece más a un fluido.

**Recomendación: A. Aprobada por el usuario el 2026-12-04.** La referencia (trazos diagonales → remolino en ciclos de pocos segundos) se logra con desplazamiento por curl si la escala del ruido y la amplitud se ajustan en el lab, que es justamente el objetivo de esta página. A es más simple, más robusta (fallback, contexto perdido, movimiento reducido) y no cambia las props. Si en el lab A no alcanza, B reemplaza solo `layers/cloud.ts` sin tocar el resto. Ese pasaje quedaría como tarea condicional.

**Fuentes (licencia abierta, se citan en el código):**
- Simplex noise 3D y su variante con gradiente: *webgl-noise*, Ashima Arts y Stefan Gustavson, licencia MIT (`github.com/stegu/webgl-noise`). Se copia el archivo con su cabecera de licencia en `shaders/noise.ts`.
- Curl noise como técnica: R. Bridson, J. Hourihan, M. Nordenstam, *"Curl-Noise for Procedural Fluid Flow"*, SIGGRAPH 2007. Del paper se toma solo la idea, no hay código.
- Red de Fibonacci: Á. González, *"Measurement of Areas on a Sphere Using Fibonacci and Latitude–Longitude Lattices"*, Mathematical Geosciences, 2010. Es una fórmula matemática.
- No se usa ni se mira código de motion.dev ni de otros sitios. La captura de referencia se usa solo como objetivo visual.

### 8. Estados, transiciones y efectos

`state-params.ts` define, por estado, multiplicadores sobre la configuración base:

| Estado | Flujo | Deriva | Brillo de la nube | Destellos | Partículas que suben | Ráfaga por avance de paso |
|---|---|---|---|---|---|---|
| `idle` | 0.15 | 0.1 | 0.85 | 0 | 0 | no |
| `thinking` | 1 | 1 | 1 | ~0.3/s | sí | no |
| `working` | 1 | 1 | 1 | ~0.3/s | sí | sí |
| `done` | = `idle` | = `idle` | = `idle` | 0 | 0 | no |

Los valores son iniciales y se ajustan en el lab. La tabla de multiplicadores queda en código, no en `config`, para que la configuración exportable no crezca con detalles de estado; si al ajustar hace falta tocarlos, se suman a la config.

- **Interpolación:** cada parámetro tiende a su objetivo con suavizado exponencial por cuadro, `current += (target - current) * (1 - exp(-dt / τ))`, con `τ ≈ 0.4 s` (alrededor del 95 % en 1.2 s). Parte siempre del valor actual, así que un cambio en medio de una transición no salta. Con movimiento reducido no se interpola: el valor objetivo se aplica directo (excepción de la spec, Decisión 12). Converge de forma monótona, así que pasar a `done` nunca sube el brillo (no hay flash). Es una función pura con tests de continuidad, monotonía y cambio en medio de una transición.
- **Destellos:** sin estado, en el shader de la nube. Un hash de `(seed de la partícula, floor(phase * rate))` elige unas pocas partículas que suben de brillo durante unos 300 ms.
- **Partículas que suben:** capa propia, sin estado. Cada partícula tiene un ciclo de vida periódico (`age = fract(t / life + seed)`), nace en el casquete superior, sube y se desvanece. Su intensidad global es un uniform que vale 0 en `idle`.
- **Ráfagas:** pool circular. Cuando `step-events.ts` detecta "aparece" (cualquier estado) o "avanza" (solo `working`), la CPU escribe en el pool un rango de partículas (origen, velocidad, momento de nacimiento) y lo marca con `addUpdateRange`. El shader calcula la posición y el desvanecimiento según la edad. La CPU no toca el buffer en cada cuadro.

### 9. Panel de controles — **APROBADA: opción C** (usuario, 2026-12-04)

| | A. `leva` 0.10.1 | B. `lil-gui` 0.21.0 | C. Sin dependencia nueva (shadcn) |
|---|---|---|---|
| Publicada | 2025-10-31 | 2025-10-12 | — |
| Licencia | MIT | MIT | — |
| Dependencias propias | 11 (`@stitches/react`, `zustand@3`, `react-dropzone`, `@radix-ui/react-portal`/`-tooltip`, …) | 0 | 0 (`radix-ui` 1.8.1, ya instalado, trae Slider 1.6.1) |
| Tamaño desempaquetado | ~677 KB más dependencias | ~226 KB | `shadcn add slider` (+ `label`/`switch` si hacen falta) |
| Encaje con React | hooks (`useControls`) | imperativo (`useEffect` + `onChange` → `setState`; `controller.updateDisplay()` al importar) | nativo: el estado vive en React |
| Estilo | propio (no sigue shadcn) | propio, oscuro | el tema de la app |
| Importar y reset | `set()` sobre el store de leva: hay dos fuentes de estado | `gui.load()` o recorrer los controllers | `setConfig(parsed)` |
| Riesgos | `@stitches/react` sin mantenimiento desde 2023; `zustand@3` duplicado con el `zustand@5` de R3F | ninguno relevante | más código propio (~200 líneas) |

**Recomendación: C. Aprobada por el usuario el 2026-12-04.** Los controles se generan desde una tabla de descriptores (`key`, etiqueta, `min`, `max`, `step`) que vive junto al esquema zod: una sola fuente de verdad para los rangos del panel y de la importación. Los sliders de Radix son accesibles con teclado y el panel hereda el tema oscuro. Además, no se suma ninguna dependencia, porque el CLI de shadcn genera componentes sobre `radix-ui`, que ya está instalado (se verifica que `shadcn add` no instale `lucide-react`, igual que en el cambio anterior). **Segunda opción: B**, si se prefiere menos código propio. A no se recomienda, por las dependencias sin mantenimiento y el estado duplicado.

### 10. Dependencias — **APROBADA** (usuario, 2026-12-04)

Aprobado: `three`, `@react-three/fiber` y `@types/three` con las versiones de la tabla, sin drei y sin librería de panel. El día de la instalación se vuelven a consultar versiones y fechas (tarea 2.1). Si algo cambió, se le muestra al usuario antes de instalar.

Consultado en el registro de npm el 2026-12-04:

| Paquete | Versión | Publicada | Licencia | Notas |
|---|---|---|---|---|
| `three` | 0.187.0 | 2026-10-30 | MIT | `latest`; requiere WebGL 2 desde r163 |
| `@types/three` (dev) | 0.187.0 | 2026-10-30 | MIT | misma minor que `three` |
| `@react-three/fiber` | 9.8.2 | 2026-10-14 | MIT | peers: `react`/`react-dom` `>=19 <19.4` (hoy hay 19.3.0 ✓), `three >=0.156` ✓; los peers de Expo y React Native son opcionales. La 10 está en canary: no se usa |
| `@react-three/drei` | 10.7.9 | 2026-09-25 | MIT | **No se recomienda** (ver abajo) |
| Panel | — | — | — | según la Decisión 9 (C: ninguna) |

- **¿Hace falta drei? No.** De drei solo servirían `shaderMaterial` (equivale a `new THREE.ShaderMaterial`), `Html` (las tarjetas van en DOM fuera del canvas, Decisión 11), `OrbitControls` (no se quiere interacción) y `PerformanceMonitor`/`AdaptiveDpr` (alcanza con `dpr` acotado). En cambio, drei instala más de 20 dependencias, entre ellas `@mediapipe/tasks-vision`, `hls.js`, `troika-three-text`, `three-stdlib`, `camera-controls`, `three-mesh-bvh` y `cross-env`. Eso suma superficie de auditoría sin beneficio.
- **R3F sí, sobre Three.js sin wrapper.** Da `<Canvas>` (ciclo de render, `dpr`, resize, `frameloop`) y `useFrame`, integrado con el ciclo de vida de React. **Alternativa considerada:** Three.js sin R3F, con un `useEffect` que crea el renderer. Ahorra una dependencia, pero hay que reimplementar resize, `dpr`, el loop, pausa y dispose. Como la esfera es un componente React que recibe props, R3F justifica su peso.
- **Restricción a recordar:** el peer `react <19.4` de R3F 9.8.2 bloquea una futura actualización de React hasta que salga una versión de R3F compatible.
- **Procedimiento:** `npm audit` antes (línea base: hoy informa `cross-spawn`, riesgo aceptado en el cambio anterior) → `npm install --save-exact three@0.187.0 @react-three/fiber@9.8.2` y `npm install --save-exact --save-dev @types/three@0.187.0`, sin `--force` ni `--legacy-peer-deps` → `npm ls three @react-three/fiber zustand` sin errores de peer → `npm audit` después, sin avisos nuevos. Si al instalar hay una versión más nueva con al menos una semana publicada, se vuelve a presentar la tabla antes de usarla.
- **Ajuste aprobado el 2026-12-04 (tarea 2.1):** las dependencias transitivas también respetan la regla de la semana. `@babel/runtime` (que trae R3F) se resolvía a 7.29.17, publicada el 2026-12-02. Por eso las dos instalaciones llevan `--before=2026-11-27`, que la resuelve a 7.29.15 (2026-11-20) sin cambiar el resto. La versión queda fija en `package-lock.json`.
- **`@dimforge/rapier3d-compat` (motor de física, Apache-2.0, ~7.5 MB):** es una dependencia normal (no opcional) de `@types/three`, que es de desarrollo, y no de `three` ni de R3F. La usan solo los tipos de dos addons de ejemplo (`examples/jsm/physics/RapierPhysics.d.ts` y `helpers/RapierHelper.d.ts`). Como nunca se importa, no llega al bundle. Evitarla requeriría un `overrides` hacia un paquete vacío, y eso se descarta: es un parche frágil para un paquete que solo ocupa disco en desarrollo.

### 11. Tarjetas de pasos y tentáculos

- **Tarjetas en DOM**, en una capa absoluta sobre el canvas, no dentro de WebGL. El texto es nítido, seleccionable y accesible, usa los tokens de shadcn y se renderiza como texto plano. Si no hay WebGL, siguen funcionando.
- **Ubicación (`card-layout.ts`, puro):** todo se calcula en píxeles del contenedor. El radio de la esfera en pantalla sale de la cámara (`r_px = tan(asin(R/d)) / tan(fov/2) * h/2`), con la misma función que usa la escena. Para cada tarjeta nueva se prueban hasta 64 candidatos (ángulo y distancia al azar en un anillo alrededor de la esfera, con un PRNG con seed) y se acepta el primero que queda dentro del contenedor, no toca el disco de la esfera (distancia círculo–rectángulo mayor que un margen) y no se superpone con otras tarjetas (con margen). Si ninguno sirve, se aplica la regla de la spec: se adelanta la salida de la tarjeta terminada más antigua o la nueva espera. Las tarjetas tienen ancho fijo y el texto se corta a dos líneas. Las dimensiones son fijas a propósito, para que la ubicación sea determinista y testeable sin medir el DOM. Al cambiar el tamaño del contenedor, las tarjetas que dejaron de entrar se reubican.
- **Ciclo de vida (`step-events.ts` + un reducer puro):** `growing` (el tentáculo crece, unos 500 ms) → `visible` (aparece la tarjeta con una ráfaga) → `lingering` (paso en `done`/`error`, `config.cards.lingerMs`) → `fading` (unos 600 ms) → se elimina. Las animaciones de la tarjeta son clases CSS de `tw-animate-css`, con `motion-reduce:` para anularlas.
- **Tentáculos — APROBADA: opción A** (usuario, 2026-12-04):
  - **A. Partículas sobre una curva (recomendada y aprobada).** Cada tentáculo es un tramo del pool (unas 120 partículas con un parámetro `s ∈ [0,1]`). El vertex shader evalúa una Bézier cúbica (del punto de la superficie más cercano a la tarjeta hasta el borde de la tarjeta, proyectado al plano z=0) más una onda perpendicular que avanza con el tiempo. `s < grow` controla el crecimiento y `fade` el desvanecimiento. Todos los tentáculos comparten un draw call. *Costo:* trivial, y la CPU escribe solo al crear el tentáculo o mover la tarjeta. Mantiene el lenguaje visual de partículas de la esfera.
  - **B. Líneas con shader** (`Line2`/`LineMaterial` de `three/examples/jsm`, con ancho en píxeles). Trazo continuo y limpio, pero se ve como un cable sólido y no como partículas. Hace falta una geometría y un draw call por tentáculo, y animar la onda obliga a recalcular la geometría o escribir un shader de línea propio. Con `meshline` haría falta drei o otra dependencia.
  - **Por qué A:** coincide con la estética, cabe en el presupuesto de "una geometría por capa" y la onda sale gratis en el vertex shader.

### 12. Accesibilidad y resiliencia

- **Movimiento reducido:** un hook con `useSyncExternalStore` sobre `matchMedia("(prefers-reduced-motion: reduce)")` reacciona en vivo. Con la preferencia activa: `frameloop="demand"`, la fase queda congelada, los multiplicadores de flujo, destellos y subida van a 0, no hay ráfagas ni tentáculos, las tarjetas no se animan y los cambios de estado se aplican sin interpolar. El estado se sigue distinguiendo por el brillo de la nube (tabla de la Decisión 8).
- **`aria-live`:** `describe.ts` arma un texto como "Orquestador: trabajando. Paso en curso: Buscando precios de AAPL." en una región `sr-only` con `aria-live="polite"`. Como React no toca el DOM si el texto no cambia, no hay anuncios repetidos. El contenedor visual tiene `role="img"` y `aria-label="Esfera del orquestador"`, y el canvas no es enfocable.
- **Fallback:** sin WebGL 2 (Decisión 4), con un error en la escena (error boundary alrededor del chunk) o con un `webglcontextlost` que no se restaura en unos 2 s, se muestra `SphereFallback`. Es un SVG generado con `geometry.ts` (unos 400 puntos de cáscara proyectados con la misma fórmula de contorno y un cúmulo de puntos cálidos), sin assets remotos. Ante `webglcontextrestored`, la escena se vuelve a montar (cambio de `key`). Las tarjetas y la región `aria-live` no dependen del canvas.
- **Prop opcional `onStats`:** la escena informa alrededor de una vez por segundo `{ drawCalls, points, dpr, fps }` desde `renderer.info`. El lab la usa para el diagnóstico (spec de `sphere-lab`); en la app queda sin definir y no cuesta nada. Es la única prop además de `state`, `steps` y `config`, y no cambia el comportamiento.

### 13. Configuración y validación

```ts
SphereConfig = {
  version: 1,
  seed: number,                                   // entero; hace reproducible la geometría
  shell:  { count, size, brightness, rimIntensity, rimPower,
            sizeVariation, brightnessVariation,          // variación por partícula (Decisión 6)
            haloDensity, haloReach, jitter },
  cloud:  { count, size, brightness, flowSpeed, noiseScale, drift,
            amplitude,                            // desplazamiento por curl, en fracciones del radio de la cáscara
            radius },                             // radio del volumen base / radio de la cáscara; tope 0.6 (Decisión 7)
  light:  { angleDeg,                             // dirección en pantalla; 135° = arriba a la izquierda
            shadeLevel },                         // brillo del lado opuesto a la luz
  cards:  { lingerMs, maxVisible },
  render: { maxDpr },
}
```

- Esquema zod con `z.strictObject` en cada nivel (rechaza campos desconocidos), rangos con `.min()`/`.max()`, enteros donde corresponde y `.default()` por campo. Rangos iniciales de los campos nuevos: `cloud.radius` en [0.2, 0.6] (por defecto 0.45) y `cloud.amplitude` en [0, 0.3] (por defecto 0.12). El tope de 0.6 de `radius` es parte del esquema, no solo del panel: un JSON importado tampoco lo puede superar. El recorte al 75 % del shader cubre la amplitud. Los objetos anidados usan `.prefault({})`: en zod 4, `.default({})` devuelve el valor tal cual sin aplicar los defaults internos. Se verifica contra la versión instalada (4.6.7). `version: z.literal(1).default(1)` permite migrar el formato más adelante. Un JSON parcial sin `version` se toma como versión 1, y uno con otra versión se rechaza.
- `parseSphereConfig(text)` hace `JSON.parse` en un `try` y después `safeParse`, y devuelve `{ ok: true, config } | { ok: false, errors: string[] }` con la ruta de cada problema (`shell.count: …`). Rechaza textos de más de 64 KB antes de parsear.
- La exportación serializa la config completa con `version`. Para descargar se usa `Blob` + `URL.createObjectURL` (URL local `blob:`, sin red) y para copiar, `navigator.clipboard.writeText`. Un test de ida y vuelta comprueba que `parse(export(c))` es igual a `c`.
- Los valores por defecto iniciales salen del primer ajuste a ojo y se actualizan en `config.ts` con el JSON que exporte el usuario al final del ajuste.

### 14. Verificación

- **Por sección:** `npm run lint` y `npx tsc --noEmit` (AGENTS.md), y `npm run test:ui` para las funciones puras. No hay evals en este cambio.
- **Visual:** Edge headless por CDP desde un script de Node en el scratchpad, sin dependencias ni commit. Se sacan capturas a 0 s, 2.5 s, 5 s y 8 s; se emula `prefers-reduced-motion` y `deviceScaleFactor: 3`; se lanza con `--disable-3d-apis` para el fallback; y se mide la saturación de una captura decodificándola en el propio navegador con un canvas 2D. Headless usa SwiftShader (WebGL por software): sirve para comprobar el comportamiento, no los fps. El juicio estético final es del usuario, con la captura de referencia al lado.
- **Tema en los componentes existentes:** para ver `AnswerCard`, `AgentTrace` (todos los estados), `ErrorNotice` y `QuestionForm` sin consultar al modelo ni mandar datos a servicios externos, se usa una página temporal (no se commitea) que los renderiza con datos de ejemplo.

## Risks / Trade-offs

- [El desplazamiento por curl (opción A) no alcanza el look de "humo que se enrosca"] → Se ajustan escala del ruido, amplitud y deriva en el lab. Si no alcanza, la tarea condicional pasa la nube a GPGPU (opción B) sin cambiar props ni config.
- [La mezcla aditiva satura el centro de la nube cuando hay muchas partículas] → Alfa por partícula bajo, brillo con tope en la config y medición de saturación (≤ 1 %) en la verificación. La cantidad máxima del panel queda acotada.
- [SwiftShader en headless no representa el rendimiento real] → Los fps y el uso de GPU se revisan en el navegador del usuario con el diagnóstico del lab. Headless solo verifica comportamiento.
- [El peer `react <19.4` de R3F bloquea actualizar React] → Queda anotado. Antes de actualizar React, revisar si hay una versión de R3F compatible.
- [Las tarjetas de ancho fijo cortan textos largos] → Se cortan a dos líneas. El texto completo está en `title` y en la región `aria-live`.
- [Los hex de la paleta están duplicados entre `globals.css` y `palette.ts`] → Un test compara los dos.
- [Cambiar el tema de golpe rompe el look de componentes que se ven bien en claro] → Página temporal con todos los estados, más el test de contraste de tokens, antes de cerrar la sección 1.
- [`process.env.NODE_ENV` en la página del lab] → Se verifica con `next build` + `next start` que la respuesta es 404 y que `/` no referencia el chunk del lab.

## Migration Plan

- Los cambios son aditivos, salvo el tema. Revertir el tema es revertir `globals.css` y `layout.tsx` (y el ajuste de `trace.tsx`).
- El lab no aparece en producción, así que no hay migración para los usuarios.
- Rollback de dependencias: `npm uninstall three @react-three/fiber @types/three` y revertir `package-lock.json`.
