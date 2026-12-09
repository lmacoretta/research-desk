# 3. Cáscara

> Esta sección era la 4 en el plan original. Se hizo antes que el panel para ver la esfera cuanto antes, con los valores por defecto de `config.ts`.

## Qué se hizo
- **Ruido** (`scene/shaders/noise.ts`): copié el simplex noise 3D de *webgl-noise* (MIT) con su licencia. Todavía no lo usa nadie; lo va a usar la nube en la sección 5. Comprobé que compila en WebGL 2.
- **Cáscara** (`scene/layers/shell.ts` + `scene/shaders/shell.ts`): los 12 000 puntos de la red de Fibonacci, quietos, con un contorno que brilla blanco amarillento del lado de la luz y naranja del lado opuesto.
- **Ambiente** (`scene/layers/ambient.ts` + `scene/shaders/ambient.ts`): el halo del arco superior y el polvo de fondo, en un solo objeto.
- **Piezas comunes:** `scene/shaders/points.ts` (tamaño del punto y punto redondo) y `scene/layers/common.ts` (material, luz y colores).
- **Escena** (`scene/sphere-scene.tsx`): crea las capas, les pasa la config y ajusta la cámara en cada cuadro.
- **Cámara:** `cameraDistanceForFit` en `card-layout.ts`, para que la esfera ocupe el 68 % del lado menor.
- **Tests:** 19 nuevos (capas, ruido, buffer de ambiente y cámara), 87 en total.

## Conceptos clave

### El recorrido de los datos, ahora completo para la cáscara

```mermaid
flowchart LR
  A["config<br/>(props de React)"] --> B["useEffect<br/>en SphereScene"]
  B -->|"seed, count, jitter"| C["geometry.ts<br/>Float32Array"]
  C --> D["BufferAttribute 'position'<br/>(una vez, en la GPU)"]
  B -->|"size, brightness,<br/>rimIntensity, angleDeg"| E["uniforms<br/>(unos pocos números)"]
  F["useFrame<br/>(cada cuadro)"] -->|"pixel ratio,<br/>distancia de cámara"| E
  D --> G["vertex shader<br/>×12 000 puntos:<br/>posición, tamaño, color, alfa"]
  E --> G
  G -->|"vColor, vAlpha"| H["fragment shader<br/>×píxeles de cada punto:<br/>círculo con borde suave"]
  H --> I["mezcla aditiva<br/>(suma al canvas)"]
  I --> J["píxeles"]
```

La clave del diagrama: **la flecha a `BufferAttribute` se recorre pocas veces** (solo si cambia algo que mueve los puntos) y **la de uniforms, siempre**. Mover un slider de brillo es escribir un número; cambiar la cantidad de puntos es armar y subir un buffer nuevo.

### GLSL en dos minutos
GLSL es el lenguaje de los shaders. Se parece a C, con tipos para gráficos:
- `float` (siempre con punto: `1.0`, no `1`), `vec2`/`vec3`/`vec4` (vectores de 2 a 4 floats) y `mat3`/`mat4` (matrices).
- Los componentes se leen con `.x .y .z .w` (o `.r .g .b .a`), y se pueden combinar: `v.xy` es un `vec2` con los dos primeros.
- Funciones que aparecen mucho:
  - `mix(a, b, t)`: interpolación lineal, `a·(1−t) + b·t`. Es el "degradé" de GLSL.
  - `clamp(x, min, max)`: recorta al rango.
  - `smoothstep(a, b, x)`: 0 antes de `a`, 1 después de `b` y una curva suave en el medio. Sirve para bordes sin escalones.
  - `dot(a, b)`: producto escalar. Con vectores de largo 1, es el coseno del ángulo entre ellos: 1 si apuntan igual, 0 si son perpendiculares y −1 si son opuestos.
  - `normalize(v)`: el mismo vector, con largo 1.
- **Tres clases de entrada:**
  - **`uniform`:** igual para todos los puntos de un draw call. Lo escribe la CPU (luz, brillo, tamaño).
  - **atributo (`in` en el vertex shader):** un valor distinto por punto, leído de un buffer (`position`, `aKind`).
  - **`out` del vertex → `in` del fragment:** lo que el vertex shader le pasa al fragment shader de ese punto (`vColor`, `vAlpha`). Antes se llamaba `varying`.
- Three.js agrega solo, delante del shader, las matrices (`modelViewMatrix`, `projectionMatrix`, `normalMatrix`) y el atributo `position`. Por eso el shader las usa sin declararlas.

### Espacios de coordenadas
- **Espacio del objeto:** el de `geometry.ts`, con la esfera de radio 1 en el origen.
- **Espacio de vista:** el mismo mundo, visto desde la cámara: la cámara está en el origen, mirando hacia `−z`, con `+x` a la derecha y `+y` arriba **en la pantalla**. `modelViewMatrix` lleva del espacio del objeto a este. La spec pide la luz "en espacio de vista" justamente por eso: "arriba a la izquierda" quiere decir arriba a la izquierda de la pantalla, sin importar cómo esté orientado el objeto.
- **Clip space:** lo que devuelve `projectionMatrix * posición`. La GPU lo convierte en una posición en píxeles. Es lo que se escribe en `gl_Position`.
- **`normalMatrix`:** la versión de `modelViewMatrix` para direcciones (normales). Las normales no se trasladan, solo se giran.

### Partículas como puntos (`THREE.Points`)
- Un `THREE.Points` dibuja cada vértice como un **cuadrado de `gl_PointSize` píxeles**, mirando siempre a la cámara. Miles de puntos en un objeto son **un solo draw call**.
- **Redondearlos:** el fragment shader corre por cada píxel del cuadrado, y `gl_PointCoord` dice dónde cae (de (0, 0) a (1, 1)). Si el píxel está fuera del círculo, `discard` lo descarta.
- **Atenuación por distancia:** el tamaño se divide por la profundidad, así lo que está más lejos se ve más chico, como en una perspectiva real.
- **Pixel ratio:** el tamaño de la config está en píxeles CSS. En una pantalla 2× hay que dibujar el doble de píxeles físicos, así que se multiplica por el `dpr`.

### Fresnel: por qué brilla el borde
Al mirar una esfera de vidrio o una pompa de jabón, el borde se ve más brillante que el centro. Eso es el efecto Fresnel. Para imitarlo:
- `facing = dot(normal, haciaLaCámara)` vale 1 si el punto mira de frente y 0 en el contorno.
- `rim = pow(1 − |facing|, 2.5)` da casi 0 en el centro y 1 en el borde. El exponente lo concentra: con 1 sería un degradé ancho, y con 2.5 queda un aro.
- Con `facing` negativo, el punto está en el hemisferio de atrás: se ve a través de la esfera, y por eso lo atenúo al 35 %.

### Mezcla aditiva
- Con `THREE.AdditiveBlending`, cada píxel nuevo **se suma** a lo que ya hay: `canvas += color · alfa`. Dos puntos superpuestos brillan el doble, como dos linternas. No hay "adelante" ni "atrás".
- Por eso el alfa funciona como "cuánta luz aporta" el punto, y no como opacidad.
- `depthWrite: false`: el buffer de profundidad sirve para que lo de adelante tape lo de atrás. Acá nadie tapa a nadie, y si se escribiera, un punto casi transparente igual taparía a los que vienen después.

### Color en sRGB, sin pasar a lineal
Three.js trabaja internamente en espacio de color *lineal*, que es el físicamente correcto para la luz. Un `THREE.Color("#ec7a2b")` se convierte a lineal, y los materiales propios de Three lo vuelven a sRGB al final. Un `ShaderMaterial` propio no hace esa conversión al final. Por eso paso los hex como sRGB "crudo" (`hexToRgb01`) y los escribo tal cual: un hex se ve igual que en CSS, y los degradés coinciden con los del fallback SVG.

### React Three Fiber: `useFrame`, `<primitive>` y `dispose`
- **`useFrame(cb)`** corre `cb` una vez por cuadro, antes de dibujar. Ahí actualizo uniforms (pixel ratio, distancia de la cámara) sin `setState`: si React re-renderizara 60 veces por segundo, todo se volvería lento. Es como un `requestAnimationFrame` atado al ciclo de vida del componente.
- **`<primitive object={...} />`** monta en la escena un objeto de Three creado a mano. Es el puente entre "lo creo yo con `new THREE.Points`" y "React decide cuándo está montado".
- **`dispose()`:** la GPU no tiene recolector de basura. Si una geometría o un material deja de usarse y no se libera, su memoria queda ocupada hasta cerrar la pestaña. Por eso, al reemplazar una geometría, se libera la anterior, y al desmontar se liberan todas.

### Los shaders, línea por línea

**Tamaño del punto** (`shaders/points.ts`, compartido):

```glsl
float setPointSize(float size, float viewDepth, float refDistance, float pixelRatio) {
  float attenuated = size * refDistance / max(viewDepth, 0.001); // más lejos → más chico; max() evita dividir por 0
  float px = min(attenuated * pixelRatio, 12.0 * pixelRatio);    // a píxeles físicos, con un tope de 12 px CSS
  float minPx = 1.0;
  gl_PointSize = max(px, minPx);                                 // nunca menos de 1 px físico
  float ratio = min(px / minPx, 1.0);                            // si se agrandó, cuánto
  return ratio * ratio;                                          // factor de alfa: el área que debería ocupar / la que ocupa
}
```

**Vertex shader de la cáscara** (`shaders/shell.ts`):

```glsl
vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); // posición en espacio de vista (1.0 = es un punto, no una dirección)
vec3 n = normalize(normalMatrix * position);              // normal: en una esfera centrada, es la posición normalizada
vec3 toCamera = normalize(-mvPosition.xyz);               // la cámara está en el origen de la vista
float facing = dot(n, toCamera);                          // 1 de frente, 0 en el contorno, < 0 atrás
float rim = pow(1.0 - abs(facing), uRimPower);            // Fresnel: 0 en el centro, 1 en el borde (uRimPower: ancho)
float side = dot(n.xy, uLightDir) * 0.5 + 0.5;            // 1 del lado de la luz, 0 del opuesto (en pantalla)
vec3 rimColor = mix(uShadeColor, uLitColor, side);        // naranja → blanco amarillento según el lado
vColor = mix(uBaseColor, rimColor, clamp(rim * 1.5, 0.0, 1.0)); // blanco adentro, tono del contorno en el borde
float lightLevel = mix(uShadeLevel, 1.0, smoothstep(0.0, 1.0, side)); // el lado de la luz brilla más; el opuesto cae a uShadeLevel
float back = mix(0.35, 1.0, smoothstep(-0.15, 0.15, facing)); // hemisferio trasero al 35 %, sin corte brusco
float level = 0.18 + rim * uRimIntensity * lightLevel;    // base + contorno (Decisión 6)
float sparkle = mix(1.0, 3.0 * aRandom.y * aRandom.y, uBrightnessVariation); // brillo propio del punto: media 1, pocos muy brillantes
float sizeFactor = 1.0 + uSizeVariation * (aRandom.x * 2.0 - 1.0);           // tamaño propio: entre 1-v y 1+v
gl_Position = projectionMatrix * mvPosition;              // a clip space: dónde cae en la pantalla
float coverage = setPointSize(uSize * sizeFactor, -mvPosition.z, uRefDistance, uPixelRatio);
vAlpha = clamp(uBrightness * level * back * sparkle, 0.0, 1.0) * coverage; // cuánta luz suma el punto
```

**Fragment shader** (el mismo para la cáscara y el ambiente):

```glsl
vec2 c = gl_PointCoord * 2.0 - 1.0;          // de [0,1] a [-1,1]: el centro del punto queda en (0,0)
float d2 = dot(c, c);                        // distancia al centro, al cuadrado
if (d2 > 1.0) discard;                       // fuera del círculo: no se dibuja
float edge = 1.0 - smoothstep(0.35, 1.0, d2); // opaco en el centro, se desvanece hacia el borde
fragColor = vec4(vColor, vAlpha * edge);     // color final; la mezcla aditiva lo suma al canvas
```

**Ambiente** (`shaders/ambient.ts`): el mismo esquema, con un `if` sobre el atributo `aKind`. El polvo es blanco con un alfa fijo de 0.1, y el halo toma el tono del contorno según el lado de la luz. La parte nueva es la densidad según la luz:

```glsl
float side = dot(normalize(mvPosition.xy), uLightDir) * 0.5 + 0.5; // 1 hacia la luz, 0 en la sombra
float density = mix(0.12, 1.0, side * side);  // qué proporción de partículas se ve en este lado
float visible = step(aRandom, density);       // 1 si el número propio de la partícula queda por debajo; si no, 0
float away = clamp((length(position) - 1.02) / (uHaloReach - 1.02), 0.0, 1.0); // 0 junto al borde, 1 en el alcance
vAlpha = ... * (1.0 - away) * visible;        // se desvanece al alejarse; las no visibles no aportan luz
```

### Atributos aleatorios: variación sin rearmar nada
Para que cada punto "sea distinto", cada uno necesita un dato propio, y eso es un **atributo**: un número por vértice en un buffer, como `position`. Lo que conviene ajustar en vivo (cuánta variación) va en un **uniform**. Así, el atributo `aRandom` se genera una vez con seed, y el slider solo mueve `uBrightnessVariation`. El mismo truco sirve para "más denso hacia la luz" en el halo: en lugar de generar más partículas de un lado (lo que obligaría a rearmar la geometría al girar la luz), todas tienen un umbral aleatorio fijo y el shader decide cuáles se ven según el lado.

## Decisiones
- **Capas como módulos imperativos (`.ts`), no como componentes JSX:** cada capa es un objeto con `setGeometry`, `setConfig`, `setFrame` y `dispose`. El componente de la escena solo decide *cuándo* llamarlos. Así la liberación de memoria queda explícita y las capas se pueden testear en Node sin GPU (crear geometrías y materiales no necesita WebGL).
- **`useState(createShellLayer)` en lugar de `useMemo`:** `useMemo` es una optimización que React puede descartar, y esto tiene que crearse una sola vez por montaje.
- **Halo y polvo en un buffer con `aKind`:** la otra opción era un objeto para cada uno, pero la spec pide un draw call por capa.
- **El Fresnel con la dirección a la cámara y no con `n.z`:** con perspectiva, el contorno visible no cae en `n.z = 0`. La diferencia es chica, pero el contorno queda donde se ve el borde. Lo anoté en la Decisión 6.
- **La cámara se ajusta al contenedor:** la distancia sale de la inversa de `sphereScreenRadius`, la misma fórmula que van a usar las tarjetas. Así esfera y tarjetas no pueden desincronizarse.
- **Primero los defaults, después la referencia:** la primera versión usó los defaults de `config.ts`, como pidió el usuario: la esfera era chica (40 %), tenue (brillo 0.55), de 2600 puntos, y el halo era una mancha arriba. Al compararla con la captura de referencia, el usuario pidió una esfera más grande (68 %), un contorno casi blanco, una malla más fina y el halo repartido por todo el arco. Quedó con 12 000 puntos de 1 px, brillo 1, contorno 2.5 y halo 0.7. Para no pasarme del brillo, medí los píxeles saturados en el disco: 0.03 %, contra un límite de 1 %.
- **Parámetros nuevos para el panel:** en la segunda revisión, el usuario pidió poder ajustar la variación por punto (tamaño y brillo), el ancho del contorno, el brillo del lado en sombra y el alcance del halo. Todos son uniforms salvo el alcance, que cambia posiciones: mover cualquiera de los demás no rearma la geometría.
- **Jitter tangencial grande y radial chico:** las espirales de la red de Fibonacci se rompen moviendo los puntos *sobre* la superficie. Moverlos hacia adentro o hacia afuera solo engrosa y desdibuja el contorno. Por eso el radial quedó en un cuarto del tangencial.

## Problemas
- **Funciones repetidas en el ruido:** los dos archivos de *webgl-noise* traen las mismas funciones auxiliares. En JS, repetir una función pisa la anterior; en GLSL, no compila. Las dejé una sola vez y comprobé con un script que el resto es idéntico al original.
- **Puntos que parecían guiones:** a 1.6 px, un punto cubre 1 o 2 píxeles según dónde caiga, y en la captura ampliada se veían guiones de 1×2. Primero lo resolví dibujando de 2 px como mínimo y bajando el alfa según el área. Al compararlo con la referencia, esos puntos de 2 px se veían como manchitas blandas, mientras que en la referencia son nítidos y de ~1 px. Ahora el mínimo es 1 px y el tamaño por defecto es 1. La regla que queda: conviene que `size` esté cerca de 1 o de 2, no en el medio.
- **Un halo que era una mancha:** el ángulo salía de una gaussiana centrada arriba, y casi todo caía en ±35°. Primero lo repartí por todo el arco superior; después, a pedido del usuario, por toda la vuelta, con más partículas visibles hacia la luz (umbral aleatorio en el shader) y un radio `u²` (más puntos cerca del borde). Además, el shader los desvanece con la distancia. Con una caída cuadrática, la mitad externa casi no se veía; con una lineal, sí. Lo medí por sectores y por franjas de distancia sobre la captura.
- **Un test que medía lo contrario de lo que se pedía:** el test de "distribución pareja" exigía un CV muy bajo de la distancia al vecino más cercano, o sea, una red muy regular. Al subir el jitter para romper las espirales, falló. Lo que la spec pide es "sin polos ni bandas", así que agregué un test de franjas de igual área (con una grilla de latitud y longitud como control negativo) y aflojé el umbral del CV, que sigue lejos del azar puro.
- **Un `NaN` escondido en el fallback:** el Fresnel del SVG hacía `(1 − |z|)^2.5` con la posición sin normalizar. Con más jitter, un punto queda a más de 1 radio, la base es negativa y la potencia fraccionaria da `NaN`. Lo detectó el test del fallback; ahora usa la normal normalizada, como el shader.
- **Comparar contra una referencia:** "se ve más tenue" no alcanza para ajustar. Traduje cada pedido a un número medible sobre la captura (el píxel más brillante del contorno, el % de píxeles saturados, los píxeles con luz por sector), y así cada intento se pudo comparar con el anterior.
- **Medir lo que no tiene panel todavía:** el diagnóstico de draw calls llega en la sección 4. Para contarlos ahora, intercepté `drawArrays`/`drawElements` de WebGL 2 desde CDP y los conté entre dos `requestAnimationFrame`: 2 por cuadro. Para `haloDensity: 0` hice un cambio temporal en el lab y lo revertí.
- **Avisos que no son míos:** `THREE.Clock` deprecado (de R3F) y `GPU stall due to ReadPixels` (del driver, al sacar capturas).

## Para recordar
- Un shader corre una vez por punto (vertex) o por píxel (fragment), en paralelo. No hay "estado" entre puntos: todo lo que un punto necesita saber tiene que venir de sus atributos o de los uniforms.
- Separar lo que cambia seguido (uniforms) de lo que cambia poco (buffers) es lo que permite mover sliders sin que la escena se rearme.
