import "server-only";

import {
  errorCodeFromHttpStatus,
  toolError,
  type ToolErrorCode,
} from "@/lib/tools/errors";
import type { Clock } from "@/lib/tools/clock";
import { getSecRateLimiter, type RateLimiter } from "@/lib/filings/source/rate-limit";
import { cikResourceName, parseTickerMap } from "@/lib/filings/source/ticker-map";
import type {
  Cik,
  FilingsSource,
  SourceResult,
  TickerMap,
} from "@/lib/filings/source/types";

/*
 * Fuente en vivo: la SEC (Decisión 5 del design).
 *
 * Diseño:
 * - Dos URLs fijas. La del mapa es una constante; la de companyfacts solo
 *   cambia en el CIK, que es un `Cik` (entero que salió del mapa) con ceros a
 *   la izquierda. Ningún texto del modelo o del usuario entra en una URL.
 * - Headers: `User-Agent` con `SEC_USER_AGENT` (la SEC lo exige) y
 *   `Accept-Encoding: gzip, deflate` (companyfacts pesa varios MB; `fetch`
 *   descomprime solo).
 * - `redirect: "error"`: un 3xx no puede llevar el pedido, con el User-Agent,
 *   a otro host. Timeout por endpoint con `AbortSignal.timeout`, que cubre
 *   también la lectura del cuerpo: 10 s para el mapa y 30 s para companyfacts
 *   (JPM pesa 8 MB y su primer pedido venció a los 10 s en la validación
 *   amplia, Decisión 17.c).
 * - Errores como valores, con el mapeo compartido de `lib/tools/errors`. El
 *   404 de companyfacts es `NOT_FOUND` (empresa sin XBRL); el del mapa no es
 *   un "no hay datos" sino un archivo que no está donde debería, así que es
 *   `UPSTREAM_UNAVAILABLE`.
 * - La SEC responde 403 tanto a un User-Agent rechazado como a un exceso de
 *   pedidos: el log registra el status para distinguirlo a mano.
 * - Antes de cada pedido se pide turno al limitador global (5 pedidos/s,
 *   `rate-limit.ts`). Si el turno tardaría más que el timeout del endpoint,
 *   el pedido no sale y vuelve `RATE_LIMITED`.
 * - El log registra endpoint, status o nombre del error. Nunca la URL, los
 *   headers ni el cuerpo: el User-Agent es un dato personal.
 * - `fetch`, el reloj, el limitador, la señal de timeout y el log se inyectan
 *   para testear sin red.
 */

export const SEC_TICKER_MAP_URL = "https://www.sec.gov/files/company_tickers.json";
export const SEC_COMPANY_FACTS_BASE_URL = "https://data.sec.gov/api/xbrl/companyfacts/";

export type SecEndpoint = "tickers" | "companyfacts";

/** Tope de cada pedido, incluida la lectura del cuerpo. */
export const SEC_TIMEOUTS_MS: Readonly<Record<SecEndpoint, number>> = {
  tickers: 10_000,
  companyfacts: 30_000,
};

export function companyFactsUrl(cik: Cik): URL {
  return new URL(`${cikResourceName(cik)}.json`, SEC_COMPANY_FACTS_BASE_URL);
}

export type FetchLike = (url: URL, init: RequestInit) => Promise<Response>;

export type SecLogEvent = {
  endpoint: SecEndpoint;
  status?: number;
  errorName?: string;
};

export type SecSourceOptions = {
  userAgent: string;
  fetch?: FetchLike;
  now?: Clock;
  /** Reemplaza el tope de algún endpoint (tests). */
  timeouts?: Partial<Record<SecEndpoint, number>>;
  timeoutSignal?: (ms: number) => AbortSignal;
  limiter?: RateLimiter;
  log?: (event: SecLogEvent) => void;
};

const defaultLog = (event: SecLogEvent) => {
  console.error("[filings] sec request failed", event);
};

export function createSecSource(options: SecSourceOptions): FilingsSource {
  const {
    userAgent,
    fetch: fetchImpl = (url, init) => fetch(url, init),
    now = () => new Date(),
    timeouts = {},
    timeoutSignal = (ms) => AbortSignal.timeout(ms),
    limiter = getSecRateLimiter(),
    log = defaultLog,
  } = options;

  async function request(
    endpoint: SecEndpoint,
    url: URL,
    notFoundCode: ToolErrorCode,
  ): Promise<SourceResult<unknown>> {
    const timeoutMs = timeouts[endpoint] ?? SEC_TIMEOUTS_MS[endpoint];
    if (!(await limiter.acquire(timeoutMs))) {
      log({ endpoint, errorName: "RateLimitWait" });
      return { ok: false, error: toolError("RATE_LIMITED") };
    }
    // El momento real del pedido, después de esperar el turno.
    const fetchedAt = now().toISOString();

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: {
          "User-Agent": userAgent,
          "Accept-Encoding": "gzip, deflate",
          Accept: "application/json",
        },
        signal: timeoutSignal(timeoutMs),
        redirect: "error",
        cache: "no-store",
      });
    } catch (error) {
      // Red caída, DNS, timeout (TimeoutError) o redirect rechazado.
      log({ endpoint, errorName: error instanceof Error ? error.name : "unknown" });
      return { ok: false, error: toolError("UPSTREAM_UNAVAILABLE") };
    }

    if (!response.ok) {
      log({ endpoint, status: response.status });
      // Libera la conexión sin leer el cuerpo.
      await response.body?.cancel().catch(() => undefined);
      const code =
        response.status === 404 ? notFoundCode : errorCodeFromHttpStatus(response.status);
      return { ok: false, error: toolError(code) };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      // JSON inválido, o un timeout mientras llegaba el cuerpo.
      log({
        endpoint,
        status: response.status,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      return { ok: false, error: toolError("UPSTREAM_UNAVAILABLE") };
    }

    return { ok: true, data: body, provider: "sec", fetchedAt };
  }

  return {
    provider: "sec",

    async tickerMap(): Promise<SourceResult<TickerMap>> {
      const response = await request(
        "tickers",
        new URL(SEC_TICKER_MAP_URL),
        "UPSTREAM_UNAVAILABLE",
      );
      if (!response.ok) return response;
      const map = parseTickerMap(response.data);
      if (map === null) {
        log({ endpoint: "tickers", errorName: "InvalidBody" });
        return { ok: false, error: toolError("UPSTREAM_UNAVAILABLE") };
      }
      return { ...response, data: map };
    },

    companyFacts(cik: Cik) {
      return request("companyfacts", companyFactsUrl(cik), "NOT_FOUND");
    },
  };
}
