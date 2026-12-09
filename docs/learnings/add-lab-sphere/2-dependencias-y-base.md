# 2. Dependencias y base del componente

## Qué se hizo
- **Dependencias:** instalé `three` 0.187.0, `@react-three/fiber` 9.8.2 y `@types/three` 0.187.0 (dev), con versiones exactas. Una dependencia transitiva, `@babel/runtime`, tenía menos de una semana. Con `--before=2026-11-27` quedó en una versión anterior. `npm audit` dio el mismo resultado antes y después.
- **Configuración** (`app/_components/orchestrator-sphere/config.ts`): esquema zod de la configuración visual, defaults, `parseSphereConfig` (importación con límite de 64 KB y errores con la ruta del campo) y la tabla de descriptores que va a generar el panel del lab.
- **Tipos y paleta:** `types.ts` (estados y pasos) y `palette.ts` (los cinco hex de la paleta, para los shaders).
- **Geometría** (`geometry.ts`): las posiciones de las partículas de la cáscara, la nube, el halo y el polvo, con un generador de números aleatorios con seed.
- **Radio en pantalla** (`card-layout.ts`): la función que calcula el radio de la esfera en píxeles.
- **El componente** (`orchestrator-sphere.tsx`): detecta WebGL 2, muestra un fallback SVG (`sphere-fallback.tsx`) y carga la escena 3D de forma diferida (`scene/sphere-canvas.tsx`, por ahora un `<Canvas>` vacío) dentro de un error boundary (`scene-boundary.tsx`).
- **El lab:** `app/lab/sphere/page.tsx` (404 en producción) y `sphere-lab.tsx`, que por ahora solo muestra la esfera en `idle`.
- **Tests:** 46 tests nuevos (config, paleta, geometría y fallback), 68 en total.

## Conceptos clave

### El mapa: cómo llega un número de la config a un píxel

Esta sección arma la primera mitad del camino. Las flechas punteadas son lo que llega en las secciones 3, 5 y 6.

```mermaid
flowchart LR
  A["config / props<br/>(React, estado del lab)"] --> B["CPU: componente React<br/>OrchestratorSphere"]
  B --> C["geometry.ts<br/>Float32Array de posiciones"]
  B --> D["R3F &lt;Canvas&gt;<br/>renderer + escena + cámara"]
  C -.-> E["BufferAttribute<br/>(buffer en la GPU)"]
  B -.-> F["uniforms<br/>(valores globales: luz, fase, brillo)"]
  E -.-> G["vertex shader<br/>¿dónde cae cada punto?"]
  F -.-> G
  G -.-> H["fragment shader<br/>¿de qué color es cada píxel?"]
  F -.-> H
  H -.-> I["blending<br/>(se suma con lo ya dibujado)"]
  I -.-> J["píxeles en el &lt;canvas&gt;"]
```

En una línea, con una analogía de React:

| Etapa | Qué es | Parecido en React |
|---|---|---|
| config / props | Los parámetros visuales | Props de un componente |
| CPU (JS) | Nuestro código, que prepara los datos | El render de React |
| Buffers y uniforms | Datos copiados a la memoria de la GPU | El DOM que React mantiene sincronizado |
| Vertex shader | Programa que corre **una vez por punto** en la GPU | Un `map` sobre los puntos que devuelve su posición en pantalla |
| Fragment shader | Programa que corre **una vez por píxel** que cubre un punto | Un `map` sobre los píxeles que devuelve su color |
| Blending | Cómo se combina un píxel nuevo con el que ya estaba | Parecido a `mix-blend-mode` en CSS |

### Three.js: escena, cámara y renderer
- **WebGL** es la API del navegador para dibujar con la GPU dentro de un `<canvas>`. Es de muy bajo nivel: buffers, programas y estados. **WebGL 2** es la versión actual, y Three.js no soporta otra desde r163. Por eso el fallback se activa cuando falta WebGL 2, no WebGL a secas.
- **Three.js** es una capa sobre WebGL con tres piezas centrales:
  - **Escena (`Scene`):** el árbol de objetos que se dibujan. Es parecido al árbol de componentes, pero de objetos 3D.
  - **Cámara (`PerspectiveCamera`):** desde dónde y con qué campo de visión (`fov`) se mira. En perspectiva, lo lejano se ve más chico.
  - **Renderer (`WebGLRenderer`):** el que toma escena y cámara y dibuja en el canvas en cada cuadro. Es lo que más pesa de Three.js, y por eso usé ese nombre para buscar si Three.js llegó a un bundle.
- **Geometría y material:** un objeto visible es una geometría (los datos de los vértices: posiciones, colores…) más un material (cómo se pinta). En esta esfera, cada capa va a ser un `THREE.Points`: una geometría con N posiciones y un material con shaders propios. Eso es un solo objeto y un solo *draw call* (una orden de dibujo a la GPU) para miles de partículas.
- **`BufferAttribute`:** la forma en que una geometría guarda un dato por vértice. Es un array tipado plano (`Float32Array`) más cuántos números forman cada elemento (3 para `x, y, z`). `geometry.ts` ya devuelve exactamente ese formato: `[x0, y0, z0, x1, y1, z1, …]`. En la sección 3 se pasa tal cual, sin copiar.
- **Uniform:** un valor igual para todos los vértices de un draw call, como la dirección de la luz, la fase del ruido o el brillo. Si un atributo es un dato por fila, un uniform es una constante global de esa pasada. Cambiar un uniform es barato; cambiar un buffer de 10 000 puntos, no tanto. Por eso la config va a mover uniforms siempre que se pueda.
- **Shaders:** son programas en GLSL que corren en la GPU. El vertex shader ubica cada punto y el fragment shader lo pinta. Todavía no hay ninguno: aparecen en la sección 3, y ahí los comento línea por línea.
- **Blending aditivo:** cuando dos partículas se superponen, sus colores se suman. Así se ve el brillo de "luz" sin postprocesado, aunque también satura rápido. La sección 5 lo mide.

### React Three Fiber (R3F)
- **Qué es:** un *renderer* de React, igual que `react-dom`. `react-dom` traduce JSX a nodos del DOM, y R3F lo traduce a objetos de Three.js. `<Canvas>` crea el `<canvas>`, el renderer, una escena y una cámara, ajusta el tamaño al contenedor y corre el loop de render.
- **El loop de render:** el canvas se redibuja muchas veces por segundo (`frameloop="always"`). En las secciones siguientes, `useFrame` va a ser el hook para correr código en cada cuadro. Es el lugar para actualizar uniforms como la fase del ruido, sin pasar por `setState` (que re-renderizaría React 60 veces por segundo).
- **`dpr` (device pixel ratio):** cuántos píxeles físicos hay por píxel CSS. Una pantalla "retina" tiene 2 o 3. Dibujar a 3× cuesta 9 veces más píxeles que a 1×. Con `dpr={[1, maxDpr]}`, R3F usa el `devicePixelRatio` real pero lo limita a `config.render.maxDpr` (2 por defecto).
- **Opciones del contexto:** `alpha: true` deja el fondo transparente, así se ve el de la página y el fallback mientras carga. Con `antialias: false` no se suavizan los bordes por hardware, porque los puntos se van a redondear en el shader.

### Del lado de React y Next
- **`dynamic(..., { ssr: false })`:** importa un componente en un chunk aparte (*code splitting*) y no lo renderiza en el servidor. Three.js necesita `window` y la GPU, así que no tiene sentido renderizarlo en el servidor. Solo se puede usar dentro de un Client Component; por eso `orchestrator-sphere.tsx` lleva `"use client"`.
- **`useSyncExternalStore` para detectar WebGL 2:** el servidor no tiene canvas. Con un snapshot de servidor `"unknown"`, el HTML del servidor y el primer render del cliente coinciden (sin error de hidratación), y React re-renderiza enseguida con el valor real. Es la alternativa a `useEffect` + `setState`.
- **Error boundary con `catchError` (`next/error`):** un error boundary es el `try/catch` de React para errores de render de sus hijos. `catchError` es el de Next: no atrapa los errores especiales del framework, como `notFound()` o `redirect()`.
- **Fallback determinista:** el SVG se dibuja con la misma geometría con seed, así que el servidor y el cliente generan exactamente el mismo HTML. Si usara `Math.random()`, habría un error de hidratación.

### Las piezas puras
- **PRNG con seed (mulberry32):** un generador pseudoaleatorio. Con la misma seed devuelve la misma secuencia, así la esfera es igual en cada carga, en el servidor y en los tests. Cada capa usa su propia secuencia derivada de la seed, para que cambiar la cantidad de puntos de una capa no mueva las otras.
- **Red de Fibonacci:** reparte N puntos sobre una esfera de forma pareja. Pone el punto `i` a una altura `y` equiespaciada (alturas iguales cubren áreas iguales en una esfera) y lo gira un ángulo áureo (~137.5°) respecto del anterior. Una grilla de latitud y longitud amontona puntos en los polos; esta no.
- **Medir lo "parejo":** para cada punto calculé la distancia a su vecino más cercano. Si la distribución es pareja, todas esas distancias se parecen, y su coeficiente de variación (desvío / media) es bajo: 0.08 con los defaults, contra 0.52 con puntos al azar.
- **zod `.prefault({})`:** en zod 4, `.default({})` devuelve `{}` tal cual, sin aplicar los defaults internos. `.prefault({})` parsea `{}` y sí los aplica. Además, `.default(valor)` no valida el valor; por eso los defaults se validan parseándolos al cargar el módulo.

## Decisiones
- **Una sola tabla de rangos (`RANGES`):** de ella salen el esquema zod y los sliders del panel. La alternativa era escribir los rangos dos veces, y tarde o temprano se desincronizarían. Un test comprueba que cada descriptor acepta y rechaza lo mismo que el esquema.
- **Defaults como un JSON literal:** al final del ajuste (8.2), el JSON que exporte el lab se pega tal cual.
- **El boundary no dibuja, avisa:** el fallback ya está debajo del canvas. Si el boundary también lo dibujara, en algunos casos habría dos fallbacks superpuestos. El fallback se oculta recién cuando R3F avisa que el renderer está listo (`onCreated`), así no hay un salto de "vacío" a "esfera".
- **Texto de carga en el contenedor y no en el `loading` de `dynamic`:** el `loading` solo existe en el cliente, y quería que el estado de carga accesible estuviera desde el HTML del servidor.
- **El jitter en fracciones del radio:** es simple y fácil de testear (`R ± jitter`), pero su efecto visual depende de la cantidad de puntos. Lo dejé así porque es un rango para probar en el lab.

## Problemas
- **Una dependencia transitiva demasiado nueva:** las tres directas cumplían la regla de la semana, pero `@babel/runtime`, que trae R3F, tenía dos días. Lo resolví con `npm install --before=<fecha>`, que ignora lo publicado después de esa fecha.
- **Un motor de física en `node_modules`:** `@dimforge/rapier3d-compat` lo trae `@types/three`, solo para los tipos de dos addons de ejemplo. No llega al bundle, y evitarlo requería un parche frágil.
- **Zod en un chunk compartido hace crecer `/`:** la página principal no carga nada de Three.js, pero pasó de 975 KB a 1 009 KB (+3.5 %). Como `/` y el lab comparten zod, Turbopack lo separa en un chunk aparte y `/` pierde tree-shaking. Probé tres arreglos:
  - un `import()` dentro de la rama de desarrollo, que rompe la validación de Cache Components en `next dev`;
  - un `else` con el import estático, que Turbopack no descarta;
  - `pageExtensions`, que cambia una convención global.

  Con el usuario decidimos aceptar el crecimiento, porque la app no se despliega por ahora y la integración futura va a sumar zod a `/` de todas formas. `notFound()` queda: cierra la ruta en producción, aunque no saca el código del build.
- **Un test que no probaba lo que decía:** para comprobar que un campo entero rechaza decimales, usé `min + step/2`. Con un paso de 100, eso da 550, que es entero. Lo cambié por `min + 0.5`. Lo detecté porque el test falló, y el control negativo (cinco errores introducidos a propósito) confirmó que los tests detectan lo que deben.
- **Un aviso de deprecación de R3F:** en la consola aparece `THREE.Clock: This module has been deprecated`. Lo usa R3F 9.8.2 internamente; no es nuestro código ni un error.

## Para recordar
- Que `/` no referencie el chunk del lab no alcanza para que su build no cambie: los módulos compartidos cambian cómo el bundler reparte los chunks de todas las páginas. Hay que medir.
- Los datos de la GPU se preparan una vez y se cambian con uniforms. Lo que pasa en cada cuadro se escribe en la GPU y no en el estado de React.
