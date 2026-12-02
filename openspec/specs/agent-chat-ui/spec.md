# agent-chat-ui Specification

## Purpose

Interfaz de chat que muestra en tiempo real lo que hace un agente: cada llamada a herramienta como un paso de progreso con su estado, expandible para ver parámetros y resultado, y la respuesta final estructurada con sus fuentes, renderizada de forma segura.

## Requirements

### Requirement: Envío de preguntas
La UI SHALL permitir escribir y enviar una pregunta, MUST limitar la entrada a 500 caracteres mostrando el conteo, y MUST deshabilitar el envío mientras una consulta está en curso.

#### Scenario: Pregunta en curso
- **WHEN** el usuario envía una pregunta
- **THEN** el botón de envío queda deshabilitado hasta que la consulta termina o falla

#### Scenario: Límite de caracteres
- **WHEN** el usuario escribe más de 500 caracteres
- **THEN** la UI no permite enviar y muestra el conteo excedido

### Requirement: Paso por llamada a herramienta
Cada llamada a herramienta MUST mostrarse como un paso con un texto descriptivo generado por código (nunca por el modelo y sin el nombre de la herramienta) y un estado: `pendiente` mientras se ejecuta, `ok` cuando termina bien y `error` cuando falla. Al expandir el paso, la UI MUST mostrar el nombre real de la herramienta, sus parámetros y el resultado crudo o el código de error.

#### Scenario: Ejecución exitosa
- **WHEN** llega una llamada a `getQuote` para AAPL y luego su resultado
- **THEN** el paso pasa de `pendiente` ("Consultando el precio de AAPL…") a `ok` ("Precio de AAPL: $…") y, al expandirlo, muestra `getQuote`, los parámetros y el resultado

#### Scenario: Herramienta con error
- **WHEN** una herramienta devuelve `RATE_LIMITED`
- **THEN** el paso muestra estado `error` con un texto legible y, al expandirlo, el código

### Requirement: Progreso en vivo
Mientras el agente corre, la UI MUST mostrar la tarea en curso con un título en presente generado por código y los pasos a medida que ocurren. Cuando llega la respuesta final, el progreso MUST reemplazarse por la respuesta, y los pasos MUST quedar colapsados al pie de la respuesta con la cantidad de pasos y la duración.

#### Scenario: Respuesta recibida
- **WHEN** llega la respuesta final de una consulta con tres llamadas a herramientas
- **THEN** el progreso desaparece, se muestra la respuesta y al pie una línea con "3 pasos" y la duración que, al expandirse, muestra los pasos

### Requirement: Respuesta final con fuentes
La UI MUST mostrar la respuesta final con el resumen, la lista de datos usados con su fuente (proveedor, endpoint y momento) y, si corresponde, un aviso de respuesta parcial y la lista de datos no disponibles.

#### Scenario: Respuesta parcial
- **WHEN** la respuesta final tiene `isPartial: true`
- **THEN** la UI muestra un aviso visible de respuesta parcial junto con los datos no disponibles

### Requirement: Render seguro
Todo el contenido proveniente del modelo o de las herramientas MUST renderizarse como texto. La UI MUST NOT interpretar HTML, ejecutar scripts ni generar links o imágenes a partir de ese contenido.

#### Scenario: Contenido con HTML
- **WHEN** el resumen del modelo contiene `<img src=x onerror=alert(1)>`
- **THEN** la UI lo muestra como texto literal y no se ejecuta nada

### Requirement: Error de consulta
Si la consulta falla, la UI MUST reemplazar el progreso por un mensaje genérico con el identificador de correlación y MUST permitir enviar una nueva pregunta.

#### Scenario: Falla del servidor
- **WHEN** el endpoint devuelve un error
- **THEN** la UI reemplaza el progreso por el mensaje genérico y el identificador, y vuelve a habilitar el envío
