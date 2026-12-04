# Spec Delta

## Purpose

Página de laboratorio, solo para desarrollo, que muestra la esfera del orquestador con un panel de controles en vivo para ajustar su look, simular estados y pasos, y exportar la configuración que después usa la integración.

## ADDED Requirements

### Requirement: Página solo en desarrollo
La ruta `/lab/sphere` MUST estar disponible solo cuando la app corre en modo desarrollo. En un build de producción, MUST responder 404, igual que cualquier ruta inexistente. El resto de la app MUST NOT tener links a ella.

#### Scenario: Desarrollo
- **WHEN** se abre `/lab/sphere` con `next dev`
- **THEN** se ve la esfera con el panel de controles

#### Scenario: Producción
- **WHEN** se abre `/lab/sphere` sobre `next build` + `next start`
- **THEN** la respuesta es 404 con la página de "no encontrado" de la app

### Requirement: Carga diferida del render 3D
El código de render 3D MUST cargarse solo en `/lab/sphere` y de forma diferida, después de la carga inicial de la página. Las demás rutas MUST NOT incluir ese código en su JavaScript.

#### Scenario: Página principal
- **WHEN** se abre `/` en un build de producción
- **THEN** ninguno de los archivos JavaScript que carga contiene el código de render 3D, y su peso total no crece respecto del build anterior a este cambio por más del 2 %

#### Scenario: Carga del lab
- **WHEN** se abre `/lab/sphere`
- **THEN** la página muestra primero un estado de carga accesible y después la esfera, sin errores de hidratación

### Requirement: Uso del componente reutilizable
El lab MUST usar el mismo componente de esfera que va a usar la app, pasándole solo `state`, `steps` y `config`, sin acceder a su estado interno.

#### Scenario: Cambio desde el panel
- **WHEN** el usuario cambia un control del panel
- **THEN** el lab le pasa al componente una `config` nueva y la esfera refleja el cambio

### Requirement: Controles de la cáscara
El panel MUST permitir ajustar en vivo, para la cáscara: cantidad de partículas, tamaño, brillo, intensidad del contorno y densidad del halo. Cada control MUST respetar el rango válido de su parámetro y mostrar su valor actual.

#### Scenario: Cantidad de partículas
- **WHEN** el usuario cambia la cantidad de partículas de la cáscara
- **THEN** la cáscara se regenera con la cantidad nueva, sin recargar la página

#### Scenario: Valor fuera de rango
- **WHEN** el usuario intenta llevar un control más allá de su rango
- **THEN** el valor queda en el límite del rango

### Requirement: Controles de la nube interior
El panel MUST permitir ajustar en vivo, para la nube interior: cantidad, tamaño de partícula, brillo, velocidad del flujo, escala del ruido, deriva, amplitud del desplazamiento y radio del volumen (como fracción del radio de la cáscara).

#### Scenario: Velocidad del flujo
- **WHEN** el usuario sube la velocidad del flujo
- **THEN** la nube se mueve más rápido sin un salto en su forma

#### Scenario: Amplitud y radio al máximo
- **WHEN** el usuario lleva la amplitud y el radio del volumen a sus máximos
- **THEN** la nube se ve más grande y más deformada, pero ninguna partícula sale del 75 % del radio de la cáscara

### Requirement: Control de la luz
El panel MUST permitir cambiar la dirección de la luz, y la iluminación de la esfera MUST actualizarse en vivo.

#### Scenario: Luz desde abajo
- **WHEN** el usuario mueve la dirección de la luz hacia abajo
- **THEN** el lado más brillante del contorno pasa abajo

### Requirement: Simulación de estados
El panel MUST tener un control por estado (`idle`, `thinking`, `working`, `done`) y MUST indicar cuál está activo.

#### Scenario: Pasar a working
- **WHEN** el usuario activa `working`
- **THEN** el control de `working` queda marcado y la esfera hace la transición a ese estado

### Requirement: Simulación de pasos
El panel MUST permitir emitir un paso nuevo, avanzar un paso existente (cambiarle el texto), terminarlo con `done` o con `error`, y limpiar todos los pasos. Los textos de los pasos simulados MUST ser fijos o escritos por el usuario, nunca traídos de la red.

#### Scenario: Emitir y avanzar
- **WHEN** el usuario emite un paso y después lo avanza dos veces y lo termina
- **THEN** aparece una tarjeta, su texto cambia dos veces, y después se desvanece

#### Scenario: Avanzar sin pasos
- **WHEN** no hay pasos activos
- **THEN** los controles para avanzar y terminar están deshabilitados

### Requirement: Exportar la configuración
El panel MUST permitir exportar la configuración actual completa como JSON, descargándolo como archivo o copiándolo al portapapeles. El JSON MUST incluir un número de versión del formato y MUST validar con el mismo esquema que usa la importación.

#### Scenario: Exportar y volver a importar
- **WHEN** el usuario exporta la configuración y después importa ese mismo JSON
- **THEN** la esfera y el panel quedan exactamente con los mismos valores

### Requirement: Importar una configuración validada
El panel MUST permitir importar una configuración en JSON. La importación MUST validar el JSON con un esquema estricto: tipos, rangos y campos conocidos. Si es válido, MUST aplicarse completo; si no, MUST rechazarse sin cambiar nada, mostrando qué campos fallaron. Los campos faltantes MUST tomar el valor por defecto.

#### Scenario: JSON inválido
- **WHEN** el usuario importa un JSON con la cantidad de partículas negativa y un campo desconocido
- **THEN** la configuración actual no cambia y el panel indica los dos problemas

#### Scenario: JSON parcial
- **WHEN** el usuario importa un JSON que solo define el brillo de la nube
- **THEN** se aplica ese brillo y el resto de los parámetros toma su valor por defecto

#### Scenario: Texto que no es JSON
- **WHEN** el usuario importa texto que no se puede parsear como JSON
- **THEN** la configuración no cambia y el panel muestra un error de formato

### Requirement: Restablecer valores por defecto
El panel MUST permitir volver todos los parámetros a sus valores por defecto con un solo control.

#### Scenario: Reset
- **WHEN** el usuario cambió varios controles y usa el reset
- **THEN** todos los parámetros vuelven a su valor por defecto

### Requirement: Diagnóstico de render
El lab MUST mostrar, actualizados alrededor de una vez por segundo, la cantidad de draw calls por cuadro, la cantidad total de partículas, el pixel ratio efectivo y los cuadros por segundo.

#### Scenario: Cambio de cantidad
- **WHEN** el usuario duplica la cantidad de partículas de la nube
- **THEN** el total de partículas del diagnóstico sube en esa cantidad y los draw calls no cambian

### Requirement: Lab sin servicios externos
El lab MUST funcionar sin servicios externos: MUST NOT hacer requests a otros hosts, cargar assets remotos ni enviar telemetría, y MUST NOT requerir variables de entorno.

#### Scenario: Sin red
- **WHEN** se usa el lab (estados, pasos, controles, exportar e importar) con la pestaña de red de las DevTools abierta
- **THEN** después de la carga de la página no aparece ningún request, salvo los del propio servidor de desarrollo (recarga en caliente)
