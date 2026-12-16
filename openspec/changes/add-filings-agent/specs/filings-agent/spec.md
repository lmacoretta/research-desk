# Spec Delta: filings-agent

## Purpose

Agente que responde preguntas sobre los estados contables de una empresa (ingresos, ganancias, márgenes, flujo de caja, EPS, acciones y su crecimiento) con datos GAAP de la SEC. Cada dato va citado y verificado por el servidor. Incluye el endpoint que lo expone.

## ADDED Requirements

### Requirement: Herramientas del agente
El agente SHALL responder llamando solo a las herramientas de datos de filings, y MUST NOT tener acceso a otras herramientas. Cuando la pregunta no necesita datos contables, MUST responder sin llamar herramientas e indicar que solo responde sobre estados contables.

#### Scenario: Pregunta contable
- **WHEN** el usuario pregunta "¿Cuánto facturó AMD el último trimestre?"
- **THEN** el agente pide los ingresos trimestrales de AMD y responde con los del período julio–septiembre 2026

#### Scenario: Pregunta fuera de dominio
- **WHEN** el usuario pregunta por el precio de la acción de AMD
- **THEN** el agente no llama herramientas e indica que solo responde sobre estados contables

### Requirement: Respuesta estructurada de Filings
La respuesta final MUST validar contra un esquema con:
- un resumen;
- datos verificados, cada uno con etiqueta, métrica, medida (valor, crecimiento interanual o crecimiento trimestral), ticker, valor, unidad, período (clave, año y período fiscal, fechas calendario), origen (reportado o derivado) y fuente;
- el indicador de respuesta parcial;
- la lista de lo no obtenido, con motivo.

#### Scenario: Dato completo
- **WHEN** el agente responde con los ingresos de ELF del Q2 del año fiscal 2027
- **THEN** el dato tiene período fiscal Q2, año fiscal 2027, fechas 2026-07-01 a 2026-09-30, valor 520.816.000, unidad USD y origen reportado

### Requirement: Verificación de cada dato contra su celda
El modelo MUST citar cada dato con el identificador de la llamada, el ticker, la métrica, la clave del período, la medida, el valor y el nombre de su marcador en el resumen. El servidor MUST aceptar el dato solo si la celda citada de un resultado exitoso del mismo ticker tiene un valor igual. Si la celda no tiene valor, el dato MUST pasar a la lista de no obtenidos con el motivo de la celda. En cualquier otro caso, MUST pasar como no verificado.

#### Scenario: Valor que no coincide
- **WHEN** el modelo cita los ingresos de SOFI del Q3 2026 con un valor distinto del de la celda
- **THEN** el dato no aparece entre los verificados y figura como no verificado

#### Scenario: Celda sin valor
- **WHEN** el modelo cita el margen bruto de SOFI, que no aplica, con un número
- **THEN** el dato no aparece entre los verificados y figura como no obtenido, con el motivo de que no aplica a este tipo de empresa

### Requirement: Números del resumen puestos por el servidor
El modelo MUST NOT escribir en el resumen el valor de un dato: MUST escribir el marcador del dato (`{key}`, o `{key.current}` y `{key.previous}` para los dos valores comparados en un crecimiento). El servidor MUST reemplazar cada marcador por el valor verificado, formateado en español con su unidad: montos en millones con coma decimal y punto de miles, porcentajes y EPS con dos decimales. Un marcador de un dato no verificado, no disponible o inexistente MUST quedar como "(no disponible)".

#### Scenario: Monto en el resumen
- **WHEN** el modelo escribe `{d1}` en el resumen y `d1` son los ingresos de SOFI del Q3 2026, verificados
- **THEN** el resumen final dice "1.385,1 millones de USD"

#### Scenario: Crecimiento y su base
- **WHEN** el modelo escribe "crecieron {d1} contra los {d1.previous} del Q3 2025" y `d1` es el crecimiento interanual verificado de los ingresos de AMD del Q3 2026
- **THEN** el resumen final dice "crecieron 44,68 % contra los 9.246 millones de USD del Q3 2025"

#### Scenario: Marcador sin dato verificado
- **WHEN** el modelo escribe `{d2}` y el dato `d2` no se pudo verificar
- **THEN** el resumen final dice "(no disponible)" en su lugar y el dato figura como no verificado

### Requirement: Fuente de cada dato puesta por el servidor
La fuente y la etiqueta de cada dato verificado MUST ponerlas el servidor a partir del resultado real de la herramienta, nunca el modelo. La fuente MUST incluir el proveedor, el CIK, el momento de obtención y los documentos de la SEC usados (accn, formulario, fecha de presentación), además de la fórmula si el dato es derivado.

#### Scenario: Fuente de un Q4 derivado
- **WHEN** el agente responde con los ingresos de AMD del Q4 2025
- **THEN** el dato tiene origen derivado, y su fuente lista el 10-K anual y el 10-Q de 9 meses con la fórmula de la resta

### Requirement: Sin cálculos del modelo
El agente MUST NOT calcular ni estimar valores, incluidos los Q4, los márgenes, los crecimientos, el free cash flow o el EPS de un período no reportado. Puede comparar valores obtenidos. Un dato no disponible o que no aplica MUST NOT reemplazarse por un número.

#### Scenario: EPS del Q4 no reportado
- **WHEN** el usuario pide el EPS diluido de AMD del Q4 2025
- **THEN** la respuesta no incluye un valor de EPS para ese período y lo lista como no disponible

#### Scenario: Variación que la herramienta no da
- **WHEN** el usuario pide el crecimiento anual compuesto de los ingresos de AMD entre 2022 y 2025
- **THEN** la respuesta no incluye un porcentaje calculado por el modelo y lo lista como no disponible; puede informar los ingresos de cada año

### Requirement: Crecimiento informado por la herramienta
Cuando el usuario pregunta cuánto creció una métrica de monto, el agente MUST responder con el crecimiento que devuelve la herramienta, citado con su medida, y el resumen MUST nombrar los dos períodos comparados. Si la pregunta no dice contra qué período, MUST usar el crecimiento interanual. Un crecimiento no calculable MUST listarse como no obtenido con su motivo, nunca como 0 %.

#### Scenario: Crecimiento interanual
- **WHEN** el usuario pregunta "¿Cuánto crecieron los ingresos de AMD el último trimestre?"
- **THEN** la respuesta trae, verificado, el crecimiento interanual de 44,68 % de los ingresos del Q3 2026, y el resumen dice que se compara contra el Q3 2025

#### Scenario: Crecimiento no calculable
- **WHEN** el usuario pide el crecimiento trimestral de la ganancia neta de ELF del Q1 del año fiscal 2027, cuya base es una pérdida
- **THEN** la respuesta no trae un porcentaje para ese crecimiento y lo lista como no obtenido, con el motivo de que el período anterior es negativo

### Requirement: Solo datos GAAP consolidados
El agente MUST informar que las métricas ajustadas (no-GAAP) y los datos por segmento no están disponibles en esta fuente, listándolos como no obtenidos, sin inventar valores ni aproximarlos con métricas GAAP. Si la pregunta entera es de esos datos, MUST NOT informar otras métricas en su lugar.

#### Scenario: Métrica ajustada y segmento
- **WHEN** el usuario pide el EBITDA ajustado de AMD y los ingresos de su segmento Data Center
- **THEN** la respuesta no incluye valores para ninguno de los dos y los lista como no disponibles en esta fuente

#### Scenario: Free cash flow
- **WHEN** el usuario pide el free cash flow de AMD del último trimestre
- **THEN** la respuesta cita el valor de la herramienta (calculado en código como flujo de caja operativo − capex), y el resumen aclara que es un cálculo y no una cifra reportada por la empresa

### Requirement: Terminología sin ambigüedad
En español, el agente MUST usar "ingresos" para revenue (en bancos, ingresos netos de intereses) y "ganancia neta" para net income, y MUST NOT usar "ingreso neto" en sus respuestas. Si la pregunta usa "ingreso neto", el agente MUST devolver la ganancia neta y aclarar en el resumen qué métrica está informando.

#### Scenario: Ingreso neto de un banco
- **WHEN** el usuario pregunta "¿Cuál fue el ingreso neto de SOFI el último trimestre?"
- **THEN** la respuesta informa la ganancia neta (net income) de SOFI del Q3 2026, no sus ingresos, y el resumen aclara que se trata de la ganancia neta

### Requirement: Calendario fiscal en la respuesta
Cuando el año fiscal de la empresa no es el calendario, el resumen MUST nombrar el período fiscal y su equivalente calendario, usando los que informa la herramienta, sin inferirlos de las fechas. Si la pregunta nombra meses o fechas calendario, el agente MUST elegir el período fiscal cuyas fechas de inicio y fin los contienen.

#### Scenario: Trimestre de ELF
- **WHEN** el usuario pide los ingresos de ELF de julio–septiembre 2026
- **THEN** la respuesta los identifica como Q2 del año fiscal 2027

### Requirement: Períodos fuera del historial
Cuando la herramienta informa que parte de los períodos pedidos queda antes del inicio del historial, el agente MUST decir en el resumen que esos períodos son anteriores al historial que cubre (desde 2022), y MUST NOT presentarlos como datos que la empresa no reportó.

#### Scenario: Trimestres del FY2022 de ELF
- **WHEN** el usuario pide los ingresos trimestrales de ELF del año fiscal 2022
- **THEN** la respuesta informa el Q4 y aclara que el Q1, el Q2 y el Q3 quedan fuera del historial disponible

### Requirement: Recuperación ante errores de herramientas
Ante un error tipado de herramienta, el agente MUST continuar con lo obtenido, MUST NOT inventar el dato y MUST listar lo que falta con un motivo en términos del usuario, sin códigos de error ni nombres de herramientas. Ante un input rechazado, MUST corregirlo y reintentar una sola vez.

#### Scenario: Ticker inexistente
- **WHEN** el usuario pregunta por los ingresos de ZZZZ y la herramienta devuelve `NOT_FOUND`
- **THEN** la respuesta dice que no hay datos para ese ticker y no incluye valores

### Requirement: Modelo configurable
El modelo del agente MUST tomarse de la variable de entorno `MODEL_FILINGS` y llamarse por el mismo gateway que los demás agentes. Si la variable falta, la consulta MUST fallar con un error de configuración que nombre la variable.

#### Scenario: Cambio de modelo
- **WHEN** se cambia el valor de `MODEL_FILINGS` y se reinicia el servidor
- **THEN** las consultas siguientes usan el nuevo modelo sin cambios en el código

### Requirement: Endpoint del agente
El agente SHALL exponerse en `POST /api/agents/filings` con el contrato común de los agentes: pregunta validada, stream con los pasos y la respuesta verificada al final, errores genéricos con referencia de correlación y ejecución solo en el servidor.

#### Scenario: Consulta por el endpoint
- **WHEN** se envía `{ "question": "Ingresos de AMD del último trimestre" }`
- **THEN** la respuesta es un stream con la llamada a la herramienta y, al final, la respuesta verificada de Filings
