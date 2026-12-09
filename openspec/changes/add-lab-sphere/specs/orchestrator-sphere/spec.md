# Spec Delta

## Purpose

Componente visual que representa al orquestador como una esfera de partículas que "piensa" mientras trabaja y muestra los pasos del plan como tarjetas efímeras. Se controla solo por props, para usarlo igual en el laboratorio y en la app.

## ADDED Requirements

### Requirement: Control solo por props
El componente MUST recibir `state` (`idle` | `thinking` | `working` | `done`), `steps` (lista de pasos) y `config` (parámetros visuales), y MUST derivar todo lo que muestra de esas props. MUST NOT cambiar de estado por su cuenta, hacer requests de red ni reaccionar al mouse o al teclado.

#### Scenario: Estado fijo
- **WHEN** el componente recibe `state: "thinking"` y las props no cambian
- **THEN** sigue en `thinking` indefinidamente, sin pasar a otro estado

#### Scenario: Interacción con el puntero
- **WHEN** el usuario mueve el mouse sobre la esfera o hace clic
- **THEN** la esfera no emite partículas, no rebota y no cambia de forma

#### Scenario: Sin red
- **WHEN** el componente se monta y corre en cualquier estado
- **THEN** no genera ningún request de red además de la carga de su propio código

### Requirement: Contrato de pasos
Cada paso MUST tener un `id` estable, un `text` y un `status` (`running` | `done` | `error`). El componente MUST identificar los pasos por `id`: uno nuevo es un paso que aparece; uno cuyo `text` o `status` cambia es un paso que avanza.

#### Scenario: Paso nuevo
- **WHEN** `steps` pasa de `[]` a `[{ id: "a", text: "Buscando precios", status: "running" }]`
- **THEN** el componente trata `a` como un paso nuevo

#### Scenario: Paso que avanza
- **WHEN** el paso `a` cambia su `text` a "Precios obtenidos" o su `status` a `done`
- **THEN** el componente lo trata como un avance del mismo paso, no como un paso nuevo

### Requirement: Cáscara de partículas
La esfera MUST tener una cáscara formada por una malla pareja de partículas chicas y redondas sobre la superficie, con una irregularidad de posición suficiente para que no se vea el patrón de la red, y con variación de tamaño y brillo entre partículas (configurable). La cáscara MUST verse prácticamente estática: cualquier rotación debe ser imperceptible (≤ 1° por minuto) o nula.

#### Scenario: Distribución pareja
- **WHEN** se observa la cáscara con la configuración por defecto
- **THEN** las partículas cubren la superficie sin polos más densos ni bandas visibles

#### Scenario: Cáscara quieta
- **WHEN** se comparan dos capturas tomadas con 8 s de diferencia en estado `idle`
- **THEN** las partículas de la cáscara, contorno incluido, están en el mismo lugar y con el mismo color y brillo

### Requirement: Contorno iluminado de la cáscara
Las partículas de la cáscara MUST ser blancas y tenues hacia el centro de la vista y más brillantes en el contorno. El contorno MUST ser blanco con un leve tinte amarillo en la zona superior izquierda y naranja/rojo anaranjado en la inferior derecha, con una transición continua entre ambas.

#### Scenario: Contorno con dos tonos
- **WHEN** se renderiza la esfera con la configuración por defecto
- **THEN** el contorno superior izquierdo se ve blanco amarillento, el inferior derecho naranja, y el interior de la cáscara más tenue que el contorno

### Requirement: Halo y polvo de fondo
Además de la cáscara, el componente MUST mostrar partículas sueltas alrededor del contorno (halo), más densas del lado de la luz y que se desvanecen al alejarse de la esfera, y un polvo de fondo muy tenue en toda el área. La densidad y el alcance del halo MUST salir de `config`.

#### Scenario: Halo en cero
- **WHEN** `config` fija la densidad del halo en 0
- **THEN** no hay partículas sueltas alrededor del borde

### Requirement: Nube interior
Dentro de la esfera, en la zona central y sin tocar la cáscara, MUST haber un cúmulo volumétrico de partículas: la parte más saturada de la esfera. El tamaño del volumen y la amplitud del desplazamiento MUST salir de `config`, pero con cualquier valor válido todas sus partículas MUST quedar dentro del 75 % del radio de la cáscara. El componente MUST NOT dibujar un núcleo sólido.

#### Scenario: Separación de la cáscara
- **WHEN** la nube se deforma por el flujo en cualquier estado, con el radio del volumen y la amplitud en sus máximos
- **THEN** ninguna partícula de la nube sale del 75 % del radio de la cáscara

#### Scenario: Sin núcleo sólido
- **WHEN** se observa el centro de la esfera
- **THEN** se ven partículas individuales y no una superficie o mancha continua

### Requirement: Color de la nube según la posición en pantalla
El color de cada partícula de la nube MUST depender de su posición horizontal en la vista, no de un color fijo por partícula: amarillo (`#F9D74F`, `#F6C93A`) a la izquierda, ámbar (`#F5A934`) al centro y naranja/rojo anaranjado (`#EC7A2B`, `#E4572A`) a la derecha.

#### Scenario: Partícula que cruza la nube
- **WHEN** una partícula se desplaza de la izquierda a la derecha de la nube
- **THEN** su color pasa gradualmente de amarillo a naranja

### Requirement: Luz en espacio de vista
La iluminación de la cáscara y de la nube MUST calcularse según la posición en la vista, con la luz por defecto desde arriba a la izquierda. La dirección de la luz MUST salir de `config`.

#### Scenario: Cambio de dirección de la luz
- **WHEN** `config` cambia la dirección de la luz para que venga desde la derecha
- **THEN** el lado más brillante del contorno pasa a la derecha sin recrear la escena

### Requirement: Brillo moderado
Las partículas MUST combinarse con mezcla aditiva, y el brillo MUST quedar moderado en todos los estados: con la configuración por defecto, a lo sumo el 1 % de los píxeles del área de la esfera puede tener los tres canales en 250 o más.

#### Scenario: Estado más activo
- **WHEN** la esfera está en `working` con ráfagas en curso
- **THEN** la medición de píxeles saturados en el área de la esfera da 1 % o menos

### Requirement: Movimiento por campo de flujo
La nube MUST moverse siguiendo un campo de flujo suave y continuo en el tiempo, con una deriva lenta hacia la derecha, de modo que su forma cambie como humo (por ejemplo, de trazos diagonales a un remolino) en ciclos de varios segundos. La velocidad del flujo, la escala del ruido y la deriva MUST salir de `config`.

#### Scenario: Forma que evoluciona
- **WHEN** se comparan capturas de la nube en `thinking` a 0 s, 2.5 s, 5 s y 8 s
- **THEN** la forma de la nube es distinta en cada una, sin saltos entre cuadros consecutivos

#### Scenario: Flujo en cero
- **WHEN** `config` fija la velocidad del flujo en 0
- **THEN** la nube queda quieta

### Requirement: Estado idle
En `idle`, la nube MUST estar casi quieta, con la deriva mínima, sin destellos, sin partículas que suban y sin ráfagas.

#### Scenario: Esfera en reposo
- **WHEN** `state` es `idle`
- **THEN** la nube se mueve apenas y no aparecen destellos ni partículas ascendentes

### Requirement: Estado thinking
En `thinking`, la nube MUST moverse más que en `idle`, pero todavía lento, con destellos ocasionales y algunas partículas que suben desde la parte superior de la esfera.

#### Scenario: Esfera pensando
- **WHEN** `state` pasa a `thinking` y se observa durante 10 s
- **THEN** la nube se mueve más que en `idle`, aparece al menos un destello y algunas partículas suben desde arriba

### Requirement: Estado working
En `working`, la esfera MUST comportarse como en `thinking` y además emitir una ráfaga de partículas cada vez que un paso aparece o avanza, y solo entonces.

#### Scenario: Paso que avanza en working
- **WHEN** `state` es `working` y un paso cambia su `text`
- **THEN** se emite una ráfaga de partículas

#### Scenario: Sin cambios de pasos
- **WHEN** `state` es `working` y `steps` no cambia durante 10 s
- **THEN** no se emite ninguna ráfaga

### Requirement: Estado done
En `done`, la nube MUST calmarse hasta verse como en `idle`, sin flash ni pico de brillo.

#### Scenario: Fin del trabajo
- **WHEN** `state` pasa de `working` a `done`
- **THEN** el brillo no sube en ningún momento de la transición y la nube termina con el movimiento de `idle`

### Requirement: Transiciones graduales
Al cambiar `state`, los parámetros de movimiento y brillo MUST interpolarse de forma continua entre los valores de los dos estados, durante al menos 600 ms, sin saltos visibles. Un cambio de estado en medio de una transición MUST partir de los valores actuales. Excepción: con `prefers-reduced-motion: reduce`, los cambios de estado MUST aplicarse sin interpolar (ver "Movimiento reducido").

#### Scenario: Cambio rápido de estados
- **WHEN** `state` pasa de `idle` a `working` y, 200 ms después, a `done`
- **THEN** la esfera cambia de forma continua desde los valores intermedios, sin volver de golpe a los de `idle` ni a los de `working`

#### Scenario: Cambio de estado con movimiento reducido
- **WHEN** el sistema tiene activado el movimiento reducido y `state` pasa de `idle` a `working`
- **THEN** la esfera muestra los valores de `working` en el siguiente cuadro, sin transición

### Requirement: Tarjeta por paso
Cada paso MUST mostrarse como una tarjeta que nace de la esfera, unida a ella por un tentáculo ondulado de partículas, con una ráfaga al aparecer. La tarjeta MUST mostrar el `text` del paso y actualizarlo cuando cambia.

#### Scenario: Aparición de una tarjeta
- **WHEN** llega un paso nuevo
- **THEN** sale un tentáculo de la esfera, se emite una ráfaga y la tarjeta aparece en el extremo del tentáculo con el texto del paso

#### Scenario: Texto actualizado
- **WHEN** el `text` de un paso visible cambia
- **THEN** la tarjeta muestra el texto nuevo sin cambiar de lugar

### Requirement: Ubicación de las tarjetas
Cada tarjeta MUST ubicarse en una posición aleatoria alrededor de la esfera, completamente dentro del área del componente, sin superponerse con otras tarjetas ni con el disco de la esfera. Si no hay lugar libre, MUST adelantarse la salida de la tarjeta terminada más antigua; si ninguna terminó, la nueva MUST esperar a que se libere un lugar.

#### Scenario: Varias tarjetas
- **WHEN** hay cuatro pasos visibles a la vez
- **THEN** ninguna tarjeta se superpone con otra ni con la esfera, y todas quedan dentro del área del componente

#### Scenario: Sin lugar libre
- **WHEN** llega un paso nuevo y no hay ninguna posición libre
- **THEN** la tarjeta terminada más antigua se desvanece antes de tiempo y la nueva ocupa un lugar libre

### Requirement: Tarjetas efímeras
Cuando un paso pasa a `done` o `error`, su tarjeta MUST quedar visible un tiempo configurable, para que se pueda leer el resultado, y después desvanecerse y desaparecer junto con su tentáculo. Un paso en `error` MUST distinguirse con algo más que el color (un texto o un ícono).

#### Scenario: Paso terminado
- **WHEN** un paso pasa a `done`
- **THEN** la tarjeta sigue visible el tiempo configurado y después se desvanece hasta desaparecer

#### Scenario: Paso con error
- **WHEN** un paso pasa a `error`
- **THEN** la tarjeta muestra una indicación de error en texto o ícono antes de desvanecerse

### Requirement: Estilo de las tarjetas
Las tarjetas MUST seguir el tema oscuro de la app (tokens de color, radio y tipografía) y su texto MUST cumplir el contraste WCAG AA. El texto de los pasos MUST mostrarse como texto plano, sin interpretar HTML.

#### Scenario: Texto con HTML
- **WHEN** el `text` de un paso es `<img src=x onerror=alert(1)>`
- **THEN** la tarjeta muestra ese texto literal y no se ejecuta nada

### Requirement: Movimiento reducido
Con `prefers-reduced-motion: reduce`, la esfera MUST quedar estática: sin flujo, sin deriva, sin destellos, sin ráfagas y sin tentáculos animados. Las tarjetas MUST aparecer, actualizarse y desaparecer sin animación. Los cambios de estado MUST seguir siendo perceptibles con algo distinto del movimiento (por ejemplo, el brillo).

#### Scenario: Preferencia activa
- **WHEN** el sistema tiene activado el movimiento reducido y la esfera pasa a `working` con pasos que avanzan
- **THEN** las partículas no se mueven, no hay ráfagas y las tarjetas aparecen y desaparecen sin transición

#### Scenario: Preferencia que cambia en vivo
- **WHEN** el usuario activa el movimiento reducido con la página abierta
- **THEN** la esfera se detiene sin recargar la página

### Requirement: Anuncio accesible del estado
El componente MUST incluir una región `aria-live="polite"` que anuncie en texto el estado actual y el paso en curso. Los anuncios MUST ocurrir solo cuando cambia el estado, aparece un paso o cambia el texto o el estado de uno, y no en cada cuadro de animación. La esfera en sí MUST tener un nombre accesible y quedar fuera del orden de tabulación.

#### Scenario: Paso nuevo anunciado
- **WHEN** aparece el paso "Buscando precios de AAPL" en `working`
- **THEN** la región anuncia el estado y "Buscando precios de AAPL"

#### Scenario: Sin anuncios repetidos
- **WHEN** las props no cambian durante 10 s
- **THEN** la región no anuncia nada nuevo

### Requirement: Fallback sin WebGL
Si el navegador no tiene WebGL o falla la creación del contexto, el componente MUST mostrar una representación estática de la esfera, MUST seguir mostrando las tarjetas de pasos (sin tentáculos) y la región `aria-live`, y MUST NOT romper la página ni lanzar errores no capturados. También MUST recuperarse o caer al fallback si el contexto se pierde en uso.

#### Scenario: Navegador sin WebGL
- **WHEN** el componente se monta en un navegador con WebGL deshabilitado
- **THEN** se ve la esfera estática, las tarjetas y los anuncios funcionan, y la consola no muestra errores no capturados

#### Scenario: Contexto perdido
- **WHEN** el contexto WebGL se pierde durante el uso
- **THEN** la página sigue funcionando: la esfera se restaura o se muestra el fallback

### Requirement: Presupuesto de rendimiento
Cada capa de partículas (cáscara, nube, halo y polvo, ráfagas y tentáculos) MUST dibujarse con una sola geometría de puntos y un solo draw call, sin un objeto por partícula. El render MUST pausarse mientras la pestaña está oculta, y el device pixel ratio MUST limitarse a un máximo configurable (por defecto, 2).

#### Scenario: Pestaña oculta
- **WHEN** el usuario cambia a otra pestaña
- **THEN** no se renderizan cuadros hasta que la pestaña vuelve a estar visible, y la animación sigue sin saltos

#### Scenario: Pantalla de alta densidad
- **WHEN** el device pixel ratio del dispositivo es 3
- **THEN** el canvas se renderiza con un pixel ratio de 2 como máximo

#### Scenario: Cantidad de objetos
- **WHEN** se inspecciona la escena con la configuración por defecto
- **THEN** hay un solo objeto de puntos por capa, sin importar la cantidad de partículas

### Requirement: Liberación de recursos
Al desmontarse, el componente MUST liberar sus geometrías, materiales y contexto de render, y MUST cancelar sus temporizadores y listeners.

#### Scenario: Montar y desmontar varias veces
- **WHEN** el componente se monta y se desmonta 10 veces seguidas
- **THEN** la cantidad de geometrías y texturas en memoria vuelve al valor inicial y la consola no muestra advertencias de contextos WebGL de más
