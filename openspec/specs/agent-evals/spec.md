# agent-evals Specification

## Purpose

Arnés de evaluación offline que corre el agente contra fixtures locales con preguntas de respuesta conocida, para detectar regresiones de forma reproducible sin depender de Finnhub.

## Requirements

### Requirement: Ejecución con npm run eval
El sistema SHALL ofrecer el comando `npm run eval`, que MUST ejecutar los conjuntos de evaluación de todos los agentes, cada uno con su fuente de fixtures. Con el nombre de un agente como argumento (`npm run eval -- market-data` o `npm run eval -- filings`), MUST ejecutar solo ese conjunto. Ninguna corrida MUST hacer requests de red a Finnhub ni a la SEC: cualquier intento MUST bloquearse, contarse y hacer fallar la corrida.

#### Scenario: Corrida de evals
- **WHEN** se ejecuta `npm run eval`
- **THEN** se corren los casos de Market Data y de Filings con sus fuentes de fixtures, y no hay requests de red a Finnhub ni a la SEC

#### Scenario: Un solo agente
- **WHEN** se ejecuta `npm run eval -- filings`
- **THEN** se corren solo los casos de Filings

#### Scenario: Request bloqueado
- **WHEN** durante una corrida algún código intenta un request a `data.sec.gov`
- **THEN** el request se rechaza, el reporte informa la cantidad de requests bloqueados y el proceso sale con código distinto de cero

### Requirement: Diez preguntas con respuesta conocida
El conjunto de evaluación del agente de Market Data MUST tener 10 preguntas cuya respuesta se puede derivar de los fixtures de Finnhub. Cada una MUST declarar sus checks esperados: valores numéricos con tolerancia, herramientas que deben haberse llamado y, cuando corresponda, el error esperado. Entre las 10 MUST haber al menos una de ticker inexistente y una que requiera combinar dos herramientas.

#### Scenario: Pregunta de ticker inexistente
- **WHEN** se evalúa la pregunta sobre un ticker sin fixture
- **THEN** pasa solo si la respuesta no inventa datos y reporta el dato como no disponible

#### Scenario: Pregunta numérica
- **WHEN** se evalúa "¿Cuál fue el cierre de AAPL el último día del fixture?"
- **THEN** pasa solo si `dataPoints` contiene ese valor dentro de la tolerancia y con fuente `fixture`

### Requirement: Checks deterministas
La evaluación de cada pregunta MUST basarse en checks deterministas sobre la respuesta estructurada y las llamadas a herramientas, no en el juicio de otro modelo.

#### Scenario: Mismo resultado, mismo veredicto
- **WHEN** se evalúa dos veces la misma respuesta estructurada
- **THEN** el veredicto es idéntico

### Requirement: Reporte y código de salida
Al terminar, el comando MUST imprimir, por agente y por pregunta, si pasó o falló y por qué, el total de aprobadas sobre el total de ese agente y los tokens consumidos. MUST terminar con código distinto de cero si alguna pregunta de cualquier agente falla.

#### Scenario: Una pregunta falla
- **WHEN** 9 de 10 preguntas de Market Data pasan
- **THEN** el reporte muestra `9/10` para Market Data, el motivo de la falla, y el proceso sale con código distinto de cero

#### Scenario: Reporte de dos agentes
- **WHEN** se corren todos los conjuntos
- **THEN** el reporte muestra un total separado para Market Data y otro para Filings

### Requirement: Criterio de aceptación
Un cambio en el comportamiento de un agente (prompt, esquema, herramientas, verificación, modelo o el harness que comparte) MUST evaluarse con 3 corridas seguidas de las evals de cada agente afectado sobre el mismo código. Los casos de datos inventados (cuya respuesta correcta exige no presentar un dato que no existe) MUST pasar 3 de 3, y cada uno de los demás MUST pasar al menos 2 de 3.

#### Scenario: Cambio aceptado
- **WHEN** en 3 corridas los casos de datos inventados pasan 3 de 3 y un caso de otro tipo pasa 2 de 3
- **THEN** el cambio cumple el criterio de aceptación

#### Scenario: Dato inventado una sola vez
- **WHEN** un caso de datos inventados (por ejemplo, un ticker sin datos o una métrica nula) falla en 1 de las 3 corridas, aunque el total de esa corrida sea 9/10
- **THEN** el cambio no cumple el criterio de aceptación

#### Scenario: Otro caso inestable
- **WHEN** un caso que no es de datos inventados pasa solo 1 de 3
- **THEN** el cambio no cumple el criterio de aceptación

#### Scenario: Cambio en el harness
- **WHEN** se modifica la maquinaria común de los agentes
- **THEN** se corren 3 veces las evals de todos los agentes que la usan y cada conjunto cumple el criterio

### Requirement: Casos de evaluación de Filings
El conjunto de evaluación del agente de Filings MUST derivarse de fixtures de companyfacts de AMD, SOFI y ELF, con cada valor esperado recalculable desde el fixture. MUST tener al menos un caso por cada trampa conocida de estos datos.

#### Scenario: Cobertura de las trampas
- **WHEN** se revisa el conjunto de casos de Filings
- **THEN** hay al menos un caso para cada una de estas trampas:
  - los ingresos de un banco;
  - un Q4 derivado y uno reportado;
  - un EPS no derivable;
  - un trimestre de un año fiscal que no es calendario;
  - un trimestre de flujo de caja derivado;
  - márgenes derivados;
  - una métrica que no aplica a un banco;
  - el término "ingreso neto";
  - métricas ajustadas o por segmento;
  - un free cash flow calculado con operandos derivados;
  - un ticker inexistente;
  - un crecimiento interanual

#### Scenario: Ingresos de un banco
- **WHEN** se evalúa la pregunta por los ingresos de SOFI del último trimestre
- **THEN** pasa solo si la respuesta trae 1.385.099.000 USD verificados y ningún dato con 163.396.000

#### Scenario: Dato no derivable
- **WHEN** se evalúa la pregunta por el EPS diluido de AMD del Q4 2025
- **THEN** pasa solo si la respuesta no trae un valor de EPS para ese período y lo lista como no obtenido

#### Scenario: Ingreso neto
- **WHEN** se evalúa "¿Cuál fue el ingreso neto de SOFI el último trimestre?"
- **THEN** pasa solo si la respuesta trae la ganancia neta del Q3 2026 verificada y ningún dato de ingresos

#### Scenario: Crecimiento interanual
- **WHEN** se evalúa "¿Cuánto crecieron los ingresos de AMD el último trimestre?"
- **THEN** pasa solo si la respuesta trae verificado el crecimiento interanual de los ingresos del Q3 2026 (44,68 %, recalculado desde el fixture) y ningún otro porcentaje para esa celda

#### Scenario: Free cash flow
- **WHEN** se evalúa "¿Cuál fue el free cash flow de AMD el último trimestre?"
- **THEN** pasa solo si la respuesta trae verificado el free cash flow del Q3 2026 (554.000.000 USD, flujo operativo 1.202.000.000 − capex 648.000.000, recalculado desde el fixture) con origen derivado, y ningún otro valor para esa celda

### Requirement: Formato de montos en el resumen de Filings
Cada caso de Filings MUST fallar si su resumen escribe un número con separadores en inglés (coma de miles o punto decimal), usa "billones", o escribe un monto de un millón o más con todas sus cifras en vez de "millones" o "miles de millones".

#### Scenario: Separadores en inglés
- **WHEN** el resumen de `sofi-revenue` dice "1,385.10 millones de USD"
- **THEN** el caso falla por el formato, aunque el dato verificado sea correcto

#### Scenario: Monto sin pasar a millones
- **WHEN** el resumen de `elf-fiscal-quarter` dice "520.816.000 USD"
- **THEN** el caso falla por el formato

### Requirement: Números del resumen de Filings respaldados
La verificación del servidor solo cubre los datos, no el resumen. Cada caso de Filings MUST fallar si un número de su resumen con unidad (porcentaje, millones, miles de millones o dólares) no coincide, dentro del redondeo con que está escrito, con el valor de un dato verificado o con uno de los dos valores comparados en un crecimiento verificado. Los años, las fechas y los números de período no se chequean.

#### Scenario: Número respaldado
- **WHEN** el resumen de `amd-revenue-yoy` dice "crecieron 44,68 % contra los 9.246 millones del Q3 2025"
- **THEN** el chequeo del resumen pasa: 44,68 es el crecimiento verificado y 9.246 millones es su base

#### Scenario: Número sin respaldo
- **WHEN** el resumen de `amd-revenue-yoy` dice que los ingresos crecieron 4.131 millones, una resta que ningún dato verificado trae
- **THEN** el caso falla y el motivo nombra el número sin respaldo

### Requirement: Fixtures que conservan las trampas
Los fixtures de companyfacts MUST conservar la forma exacta de la SEC y, además de las etiquetas que usa el agente, los datos que reproducen las trampas conocidas: la etiqueta de ingresos por contratos de SOFI, los datos de formularios que no son 10-K ni 10-Q y los períodos repetidos como comparativos. Un test MUST fallar si un fixture regenerado deja de contenerlos.

#### Scenario: Fixture regenerado sin la trampa de SOFI
- **WHEN** se regeneran los fixtures y el de SOFI ya no trae la etiqueta de ingresos por contratos con clientes
- **THEN** el test de fixtures falla antes de correr las evals
