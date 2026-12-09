# Spec Delta: filings-data

## Purpose

Obtención y normalización de los datos contables XBRL de la SEC (companyfacts) en métricas por período con calendario fiscal, crecimiento y procedencia, expuestas a los agentes por herramientas de solo lectura que nunca devuelven el JSON crudo.

## ADDED Requirements

### Requirement: Destino único y solo lectura
El sistema MUST consultar solo `www.sec.gov`, para el mapa de tickers, y `data.sec.gov`, para companyfacts, con métodos de lectura. Ninguna URL MUST armarse con texto del modelo o del usuario: el ticker se valida y se busca en el mapa, y solo el CIK numérico del mapa entra en la ruta. Las redirecciones MUST rechazarse.

#### Scenario: Ticker con caracteres de ruta
- **WHEN** el modelo pide datos para `../AMD`
- **THEN** la herramienta devuelve `INVALID_TICKER` sin hacer ningún request

#### Scenario: Ticker inexistente
- **WHEN** el modelo pide datos para `ZZZZ`, que no está en el mapa de tickers de la SEC
- **THEN** la herramienta devuelve `NOT_FOUND` y no se pide companyfacts

### Requirement: Identificación ante la SEC
Cada request a la SEC MUST llevar el User-Agent configurado en `SEC_USER_AGENT`. En modo en vivo, si la variable falta o no tiene un nombre y un email, la consulta MUST fallar con un error de configuración que nombre la variable sin mostrar su valor. El valor MUST NOT aparecer en logs, traces ni resultados de herramientas.

#### Scenario: Variable faltante
- **WHEN** se consulta en modo en vivo sin `SEC_USER_AGENT`
- **THEN** la consulta falla con un error de configuración que nombra `SEC_USER_AGENT`, y no se hace ningún request a la SEC

### Requirement: Límite de pedidos y tiempo de espera
El sistema MUST mantener los pedidos a la SEC por debajo de 10 por segundo en total dentro del proceso, y MUST cortar cada pedido después de un tiempo máximo. Un pedido que no puede hacerse dentro del límite o que vence MUST terminar en un error tipado, no en una excepción.

#### Scenario: Pedido que vence
- **WHEN** la SEC no responde dentro del tiempo máximo
- **THEN** la herramienta devuelve `UPSTREAM_UNAVAILABLE`

#### Scenario: Ráfaga de pedidos
- **WHEN** varias consultas piden companyfacts de empresas distintas al mismo tiempo
- **THEN** los pedidos salen a menos de 10 por segundo

### Requirement: Errores tipados de la SEC
Los fallos de la SEC MUST devolverse como errores del conjunto cerrado compartido con mensajes fijos: 404 como `NOT_FOUND`, 429 como `RATE_LIMITED`, 401 y 403 como `ACCESS_DENIED`, y red, timeout o cuerpo inválido como `UPSTREAM_UNAVAILABLE`. Ningún mensaje MUST incluir texto de la SEC, la URL ni headers.

#### Scenario: Empresa sin datos XBRL
- **WHEN** la SEC responde 404 al pedir companyfacts
- **THEN** la herramienta devuelve `NOT_FOUND` con el mensaje fijo

### Requirement: Caché de companyfacts
El sistema MUST reutilizar los datos ya obtenidos de una empresa durante un tiempo acotado, y MUST evitar pedidos simultáneos duplicados por la misma empresa. La procedencia MUST conservar el momento en que los datos se obtuvieron de la SEC, no el del uso de la caché.

#### Scenario: Segunda consulta por la misma empresa
- **WHEN** dos consultas seguidas piden datos de AMD dentro del tiempo de vida de la caché
- **THEN** se hace un solo request de companyfacts, y los dos resultados informan el mismo momento de obtención

### Requirement: Métricas por tipo de empresa
El sistema SHALL clasificar cada empresa en un tipo (hoy `standard` o `bank`) e informarlo en el resultado. Para cada métrica, el tipo define una lista ordenada de etiquetas XBRL de respaldo, o que la métrica no aplica. Sumar un tipo MUST NOT requerir cambios en las herramientas ni en el agente.

#### Scenario: Ingresos de un banco
- **WHEN** se piden los ingresos de SOFI del trimestre julio–septiembre 2026
- **THEN** el resultado informa `companyType: "bank"` e ingresos por 1.385.099.000 USD (ingresos netos de intereses), no los 163.396.000 USD de la etiqueta de ingresos por contratos con clientes

#### Scenario: Métrica que no aplica
- **WHEN** se pide la ganancia bruta o el margen bruto de SOFI
- **THEN** el dato tiene estado `not_applicable`

#### Scenario: Empresa estándar
- **WHEN** se piden los ingresos de AMD
- **THEN** el resultado informa `companyType: "standard"` y usa la etiqueta de ingresos por contratos con clientes

### Requirement: Tres estados por dato
Cada métrica de cada período MUST tener uno de tres estados: un valor, no disponible (con un motivo del conjunto cerrado: no reportado o no derivable) o no aplica. Un dato faltante MUST NOT informarse como cero ni como `null` dentro de un valor.

#### Scenario: EPS del Q4 no reportado
- **WHEN** se pide el EPS diluido de AMD del Q4 2025, que la empresa no reporta por separado
- **THEN** el dato tiene estado no disponible con motivo no derivable, y no tiene valor

### Requirement: Identificación y deduplicación de períodos
Los períodos MUST identificarse por sus fechas de inicio y fin, nunca por el año o período fiscal del documento. Solo MUST considerarse datos de formularios 10-K, 10-Q y sus enmiendas. Cuando el mismo período aparece en varios documentos, MUST usarse el presentado más recientemente.

#### Scenario: Trimestre repetido como comparativo
- **WHEN** los ingresos de AMD de marzo–junio 2025 aparecen en el 10-Q de 2025 y como comparativo en el de 2026
- **THEN** el período aparece una sola vez, con el valor y la procedencia del documento más reciente

#### Scenario: Datos de otros formularios
- **WHEN** companyfacts incluye ganancia neta presentada en un `DEF 14A`
- **THEN** ese dato no se usa para ningún período

### Requirement: Derivaciones permitidas
El sistema MUST derivar en código, nunca en el modelo:
- el Q4 de los flujos del estado de resultados como anual menos 9 meses del mismo año fiscal, solo si el Q4 no fue reportado;
- los trimestres de flujo de caja por diferencia de acumulados;
- los márgenes como métrica sobre ingresos del mismo período.

Los dos operandos de una resta MUST salir de la misma etiqueta.

#### Scenario: Q4 derivado
- **WHEN** se piden los ingresos de AMD del Q4 2025
- **THEN** el valor es 10.270.000.000 USD (34.639.000.000 − 24.369.000.000), con origen derivado y la fórmula en la procedencia

#### Scenario: Q4 reportado
- **WHEN** se piden los ingresos de ELF del Q4 del año fiscal 2026 (enero–marzo 2026), que su 10-K reporta
- **THEN** el valor es 449.292.000 USD con origen reportado

#### Scenario: Flujo de caja trimestral
- **WHEN** se pide el flujo de caja operativo de ELF del Q2 del año fiscal 2027
- **THEN** el valor es el acumulado de 6 meses menos el de 3 meses del mismo año fiscal, con origen derivado

### Requirement: Derivaciones prohibidas
El EPS, las acciones promedio ponderadas y los datos a una fecha (como las acciones en circulación) MUST NOT obtenerse restando otros valores. Si no fueron reportados para el período, el dato MUST quedar no disponible.

#### Scenario: Acciones promedio del Q4
- **WHEN** se piden las acciones diluidas promedio de AMD del Q4 2025
- **THEN** el dato queda no disponible, y nunca se informa la diferencia entre el anual y los 9 meses

### Requirement: Crecimiento interanual y trimestral
Para cada métrica de monto pedida, el sistema MUST calcular en código el crecimiento interanual (contra el mismo período fiscal del año anterior) y, en los trimestres, el trimestral (contra el trimestre fiscal anterior). Va en porcentaje con 2 decimales y con la procedencia de los dos valores. El EPS, las acciones y los márgenes MUST NOT tener crecimiento.

#### Scenario: Crecimiento interanual y trimestral
- **WHEN** se piden los ingresos trimestrales de AMD y el último período es el Q3 2026
- **THEN** ese período informa un crecimiento interanual de 44,68 % contra el Q3 2025 (13.377.000.000 contra 9.246.000.000 USD) y un trimestral de 15,96 % contra el Q2 2026 (11.536.000.000 USD), cada uno con los dos valores y sus documentos de la SEC en la procedencia

#### Scenario: Métrica sin crecimiento
- **WHEN** se pide el EPS diluido de AMD
- **THEN** el resultado no trae crecimiento para el EPS

#### Scenario: Base fuera de la ventana
- **WHEN** se piden los ingresos de AMD del Q1 2022
- **THEN** el crecimiento interanual usa como base el Q1 2021, aunque ese período no se devuelva

### Requirement: Crecimiento no calculable
Un crecimiento MUST quedar no calculable, con un motivo del conjunto cerrado y sin valor, cuando falta alguno de los dos valores, cuando el anterior es cero o negativo, o cuando los dos salen de etiquetas distintas. MUST NOT informarse como cero.

#### Scenario: Base negativa
- **WHEN** se pide la ganancia neta de ELF del Q1 del año fiscal 2027, cuyo trimestre anterior tuvo una pérdida (−49,4 M USD)
- **THEN** el crecimiento trimestral queda no calculable con el motivo de base cero o negativa, sin valor

#### Scenario: Base que no existe
- **WHEN** el valor del período anterior no está en los datos
- **THEN** el crecimiento queda no calculable con el motivo de valor faltante, sin valor

### Requirement: Calendario fiscal por empresa
Cada período MUST informar el año fiscal, el período fiscal (Q1–Q4 o FY) y sus fechas calendario de inicio y fin. El año fiscal MUST nombrarse por el año en que termina, y el trimestre fiscal MUST calcularse según el inicio del año fiscal de la empresa, incluidos los años de 52/53 semanas. El resultado MUST informar el cierre fiscal de la empresa.

#### Scenario: Año fiscal que cierra en marzo
- **WHEN** se pide el último trimestre reportado de ELF
- **THEN** el período julio–septiembre 2026 se informa como Q2 del año fiscal 2027, con un cierre fiscal en marzo

#### Scenario: Año de 52/53 semanas
- **WHEN** se piden los trimestres de AMD de 2026
- **THEN** el período 2026-06-28 → 2026-09-26 se informa como Q3 del año fiscal 2026

### Requirement: Procedencia de cada dato
Cada valor MUST incluir su procedencia: para cada dato de la SEC usado, la etiqueta, el número de documento (accn), el formulario, la fecha de presentación y el período. Un valor derivado MUST incluir además su fórmula. El resultado MUST incluir el proveedor, el CIK y el momento de obtención.

#### Scenario: Procedencia de un derivado
- **WHEN** se obtiene un Q4 derivado
- **THEN** su procedencia lista el dato anual y el de 9 meses, cada uno con su accn, formulario y fecha de presentación, y la fórmula de la resta

### Requirement: Herramientas con métricas normalizadas y acotadas
Las herramientas MUST devolver solo las métricas pedidas, ya normalizadas y con su crecimiento cuando corresponde, para un número acotado de períodos, ordenados del más reciente al más viejo. MUST NOT devolver el JSON de companyfacts ni datos fuera de lo pedido. Solo MUST exponerse períodos que terminan desde el 2022-01-01. Un pedido fuera de esa ventana o con parámetros inválidos MUST devolver un error de input.

#### Scenario: Pedido acotado
- **WHEN** el modelo pide ingresos y ganancia neta trimestrales de AMD, los últimos 4
- **THEN** el resultado trae 4 períodos con esas dos métricas, más los datos de la empresa y la procedencia

#### Scenario: Año fiscal que cruza el inicio de la ventana
- **WHEN** el modelo pide los trimestres del año fiscal 2022 de ELF (abril 2021–marzo 2022)
- **THEN** el resultado trae solo el Q4 (enero–marzo 2022) e informa que el Q1, el Q2 y el Q3 quedan fuera del historial disponible, no que faltan datos

#### Scenario: Año fuera de la ventana
- **WHEN** el modelo pide el año fiscal 2019
- **THEN** la herramienta devuelve `INVALID_INPUT` sin pedir datos a la SEC

### Requirement: Fuente intercambiable con fixtures
El origen de los datos MUST elegirse por configuración entre la SEC en vivo y fixtures locales con la forma exacta de companyfacts. Las dos fuentes MUST pasar por la misma normalización. Un ticker sin fixture MUST comportarse como un ticker inexistente.

#### Scenario: Modo fixtures
- **WHEN** la fuente es fixtures y se piden ingresos de AMD
- **THEN** no hay requests de red, y la procedencia informa el proveedor `fixture`
