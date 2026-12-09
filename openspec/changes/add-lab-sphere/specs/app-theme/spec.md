# Spec Delta

## Purpose

Define el tema visual único de Research Desk (oscuro, con acentos en una paleta cálida) y el contraste mínimo que deben cumplir todos los componentes de la app sobre ese tema.

## ADDED Requirements

### Requirement: Tema oscuro único
La app MUST renderizar todas sus páginas con un solo tema oscuro, sin selector de tema y sin depender de la preferencia de color del sistema operativo. El documento MUST declarar `color-scheme: dark`, para que los controles nativos (scrollbars, autocompletado, selección) también se vean oscuros.

#### Scenario: Sistema en modo claro
- **WHEN** el sistema operativo del usuario está en modo claro y abre cualquier página de la app
- **THEN** la página se ve con el tema oscuro, igual que con el sistema en modo oscuro

#### Scenario: Controles nativos
- **WHEN** se renderiza un `<textarea>` o aparece la barra de desplazamiento
- **THEN** el navegador los dibuja en su variante oscura

#### Scenario: Sin selector
- **WHEN** el usuario recorre la interfaz
- **THEN** no hay ningún control para cambiar de tema

### Requirement: Fondo casi negro
El fondo de página MUST ser casi negro, alrededor de `#080808` (luminancia relativa ≤ 0.005), y no el gris por defecto del modo oscuro de shadcn. Las superficies elevadas (secciones, tarjetas, inputs) MUST distinguirse del fondo con un tono un poco más claro o con un borde visible.

#### Scenario: Fondo de la página principal
- **WHEN** se abre `/`
- **THEN** el color de fondo del `body` es el token de fondo del tema, con un valor equivalente a `#080808` ± 4 por canal

#### Scenario: Tarjeta sobre el fondo
- **WHEN** se muestra una sección con su tarjeta
- **THEN** el borde o el fondo de la tarjeta se distingue del fondo de la página

### Requirement: Acentos en paleta cálida
Los colores de acento de la app (acción principal, foco, indicadores de marca) MUST salir de la paleta cálida: amarillo `#F9D74F`/`#F6C93A`, ámbar `#F5A934` y naranja/rojo anaranjado `#EC7A2B`/`#E4572A`. Los estados semánticos (éxito, error) MAY usar sus propios colores, siempre que cumplan el contraste.

#### Scenario: Botón principal
- **WHEN** se renderiza el botón "Analizar"
- **THEN** su fondo es un color de la paleta cálida

### Requirement: Contraste de texto WCAG AA
Todo el texto de la app MUST cumplir WCAG 2.x AA contra su fondo efectivo: 4.5:1 para texto normal y 3:1 para texto grande (≥ 24 px, o ≥ 18.66 px en negrita). Esto incluye texto atenuado (`muted`), texto sobre botones de acento, estados de error y éxito, y placeholders de inputs.

#### Scenario: Texto atenuado
- **WHEN** se mide el contraste del texto `muted-foreground` sobre el fondo de página y sobre el fondo de tarjeta
- **THEN** ambos dan 4.5:1 o más

#### Scenario: Texto sobre el botón de acento
- **WHEN** se mide el contraste del texto del botón principal sobre su fondo
- **THEN** da 4.5:1 o más

#### Scenario: Paso con error
- **WHEN** un paso de `AgentTrace` está en estado `error`
- **THEN** su texto tiene 4.5:1 o más contra el fondo de la tarjeta

### Requirement: Foco visible
Todo elemento interactivo MUST mostrar al recibir foco de teclado un indicador visible, con contraste de 3:1 o más contra los colores adyacentes.

#### Scenario: Navegación con teclado
- **WHEN** el usuario recorre con Tab el formulario de pregunta y los pasos expandibles
- **THEN** cada elemento enfocado muestra un anillo de foco visible sobre el fondo oscuro
