# Spec Delta: agent-observability

## MODIFIED Requirements

### Requirement: Sin secretos en los traces
Los traces y logs MUST NOT contener claves de API, tokens, headers HTTP, URLs con credenciales ni el User-Agent de identificación ante la SEC, que incluye un email de contacto. Esto aplica a Finnhub, a la SEC, al Neon AI Gateway y a Langfuse.

#### Scenario: Revisión de un trace
- **WHEN** se inspecciona cualquier span de una consulta
- **THEN** no aparece el valor de `FINNHUB_API_KEY`, `NEON_AI_GATEWAY_TOKEN`, `LANGFUSE_SECRET_KEY` ni `SEC_USER_AGENT`, ni ningún header `Authorization`, `X-Finnhub-Token` o `User-Agent`

#### Scenario: Error de la SEC en el log
- **WHEN** un request a la SEC falla y el servidor lo registra
- **THEN** el log tiene el endpoint y el status o el nombre del error, pero no la URL completa, los headers ni el valor de `SEC_USER_AGENT`
