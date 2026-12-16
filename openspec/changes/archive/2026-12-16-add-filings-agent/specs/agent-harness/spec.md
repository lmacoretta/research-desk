# Spec Delta: agent-harness

## Purpose

Maquinaria común que comparte cualquier agente de Research Desk: el loop acotado, la cita verificable, la respuesta parcial, el trace, el stream de UI y el endpoint. Así cada agente aporta solo su prompt, sus herramientas, su esquema de salida, su verificación y sus casos de eval.

## ADDED Requirements

### Requirement: Definición de agente
Cada agente SHALL declararse como una definición con su identificador, su nombre de trace, sus instrucciones, sus herramientas, el esquema de la salida del modelo, su verificación, el esquema de la respuesta final, sus límites y su modelo. El harness MUST NOT depender de ningún campo de la respuesta de un agente salvo el indicador de respuesta parcial.

#### Scenario: Dos agentes sobre el mismo harness
- **WHEN** se ejecuta una consulta del agente de Market Data y otra del de Filings
- **THEN** las dos pasan por el mismo loop, el mismo trace raíz y el mismo endpoint, y cada una devuelve la respuesta con el esquema de su agente

### Requirement: Loop acotado con aviso de último paso
El harness MUST ejecutar como máximo el número de pasos de la definición, contando el de la respuesta final. En el último paso permitido MUST desactivar las herramientas y agregar a las instrucciones un aviso de que hay que responder con lo obtenido. Cada llamada al modelo MUST llevar el tope de tokens de salida de la definición.

#### Scenario: Último paso sin herramientas
- **WHEN** una consulta llega al último paso permitido
- **THEN** el modelo no puede llamar herramientas en ese paso y recibe el aviso de límite junto con las instrucciones

#### Scenario: Respuesta parcial
- **WHEN** una consulta usa todos los pasos permitidos
- **THEN** la respuesta final se marca como parcial, y ese indicador lo decide el servidor, no el modelo

### Requirement: Identificador de llamada citable
El modelo MUST recibir, junto a cada resultado de herramienta, el identificador real de esa llamada, para poder citarlo. Esto MUST NOT cambiar el resultado que reciben la verificación, el stream de UI ni las evals.

#### Scenario: Cita con el identificador real
- **WHEN** el modelo cita un dato obtenido de una herramienta
- **THEN** puede usar el identificador de la llamada tal como el SDK lo generó, y la verificación lo encuentra entre los resultados de la consulta

### Requirement: Verificación antes de responder
Antes de devolver una respuesta, el harness MUST aplicar la verificación del agente sobre los resultados de herramientas de todos los pasos de la consulta, y MUST validar la respuesta final con el esquema del agente. Una salida del modelo que no produce una respuesta válida MUST terminar en un error genérico.

#### Scenario: Salida inválida
- **WHEN** el modelo no produce un objeto que valide contra el esquema del agente
- **THEN** la consulta falla con un error genérico y el detalle queda solo en el log del servidor

### Requirement: Mismo camino para endpoint y evals
Una consulta MUST exponer los pasos a medida que ocurren y la respuesta verificada al terminar, por el mismo código, tanto para el endpoint como para las evals. Las evals MUST poder obtener la respuesta, las llamadas a herramientas, sus resultados, la cantidad de pasos y el uso de tokens sin leer el stream.

#### Scenario: Eval sin stream
- **WHEN** el runner de evals ejecuta una consulta y solo espera la respuesta final
- **THEN** recibe la respuesta verificada, todas las llamadas y resultados de herramientas, los pasos y los tokens

### Requirement: Stream de UI saneado
El stream hacia el cliente MUST incluir las partes de cada llamada a herramienta y, al final, la respuesta verificada como una parte de datos. MUST NOT incluir el texto parcial del objeto estructurado ni el razonamiento. Los errores de herramienta MUST llegar al cliente como un código y un mensaje del conjunto cerrado, nunca con el texto del SDK.

#### Scenario: Input inválido de herramienta
- **WHEN** el modelo llama a una herramienta con un ticker mal formado
- **THEN** el cliente recibe para esa llamada un error con código `INVALID_TICKER` y su mensaje fijo, mientras que el modelo recibe el detalle de validación para corregirse

#### Scenario: Respuesta al final del stream
- **WHEN** termina una consulta exitosa
- **THEN** la última parte de datos del stream es la respuesta verificada, seguida del fin del stream

### Requirement: Endpoint de agente
Cada agente expuesto SHALL tener un endpoint POST que reciba `{ question }`, validado con un esquema estricto que rechace campos extra, preguntas vacías y preguntas más largas que el límite del agente, sin invocar al modelo. Cada request MUST tener un identificador de correlación en un header de la respuesta, en los logs y en el trace.

#### Scenario: Pregunta inválida
- **WHEN** llega un cuerpo con un campo desconocido o una pregunta vacía
- **THEN** el endpoint responde 400 con un mensaje genérico y no invoca al modelo

#### Scenario: Error de configuración
- **WHEN** falta una variable de entorno que el agente necesita
- **THEN** el endpoint responde 500 con un mensaje genérico que incluye la referencia de correlación, y el log nombra la variable sin su valor

#### Scenario: Error durante la consulta
- **WHEN** el modelo falla después de que empezó el stream
- **THEN** el cliente recibe un único error genérico con la referencia de correlación, y el detalle queda solo en el log del servidor

### Requirement: Un trace por consulta con nombre estable
Cada consulta MUST abrir un trace raíz con el nombre de trace de su agente, con la pregunta como entrada y la respuesta verificada como salida. MUST llevar la referencia de correlación y la fuente de datos como metadata, y el identificador del agente como tag. El trace MUST cerrarse cuando termina la verificación.

#### Scenario: Trace de Market Data después de la migración
- **WHEN** se ejecuta una consulta del agente de Market Data
- **THEN** el trace se llama `answer-market-data-question` y lleva el tag `market-data-agent`, igual que antes de la migración

### Requirement: Migración de Market Data sin cambio de comportamiento
El agente de Market Data MUST ejecutarse sobre el harness con el mismo comportamiento observable que antes de la migración: las mismas instrucciones, herramientas, esquemas, nombres de trace y log, chunks de UI y respuestas del endpoint.

#### Scenario: Evals antes y después
- **WHEN** se comparan 3 corridas de las evals de Market Data antes de la migración con 3 corridas después
- **THEN** los casos de datos inventados pasan 3 de 3 y cada uno de los demás pasa al menos 2 de 3
