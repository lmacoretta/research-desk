import "server-only";

import type { ToolError } from "@/lib/tools/errors";
import { systemClock, type Clock } from "@/lib/tools/clock";
import type {
  FilingsSource,
  SourceResult,
  TickerMap,
} from "@/lib/filings/source/types";

/*
 * Caché en memoria de lo que se pide a la SEC (Decisión 6 del design).
 *
 * Tres ideas, todas en `createTtlCache`:
 * - **TTL** (time to live): cada entrada vence un tiempo fijo después de
 *   guardarse. Vencida, el próximo pedido vuelve a la fuente.
 * - **LRU** (least recently used): como mucho `maxEntries` entradas. Si se
 *   pasa, sale la usada hace más tiempo. Un `Map` de JavaScript recuerda el
 *   orden de inserción, así que "usar" una entrada es sacarla y volver a
 *   ponerla al final, y la más vieja es siempre la primera.
 * - **Single-flight**: si llegan dos pedidos por la misma clave mientras el
 *   primero todavía está cargando, el segundo espera la misma promesa en vez
 *   de hacer otro pedido.
 *
 * Qué se guarda:
 * - Solo resultados `ok: true`. Un error (429, timeout) no se cachea: el
 *   próximo pedido lo reintenta. Que una empresa no esté cubierta
 *   (`UNSUPPORTED_FILER`) no es un error pasajero sino un dato de la empresa:
 *   la herramienta lo guarda como un resultado `ok` (ver `CompanyCacheEntry`
 *   en `lib/filings/tools.ts`).
 * - El resultado tal cual lo devolvió la carga, con su `fetchedAt`. Un acierto
 *   devuelve el mismo objeto, así la procedencia informa cuándo se pidió a la
 *   SEC, no cuándo se leyó de la caché.
 *
 * Qué se cachea en este cambio:
 * - El mapa de tickers, 24 h, una sola entrada.
 * - Las empresas, 12 h, hasta 50. El valor lo define quien carga: la
 *   herramienta guarda el dataset ya normalizado (unos KB), no el JSON crudo
 *   de companyfacts (hasta 3,7 MB).
 *
 * Pasar a Postgres sería otra implementación de `TtlCache` con la misma
 * interfaz.
 */

const HOUR_MS = 60 * 60 * 1000;

export const TICKER_MAP_TTL_MS = 24 * HOUR_MS;
export const COMPANY_FACTS_TTL_MS = 12 * HOUR_MS;
export const MAX_CACHED_COMPANIES = 50;

/** Lo que puede guardar la caché: un resultado como valor, éxito o error tipado. */
export type CacheableResult = { ok: true } | { ok: false; error: ToolError };

export interface TtlCache<R extends CacheableResult> {
  /** Devuelve el resultado guardado y vigente, o carga uno (una sola carga por clave a la vez). */
  get(key: string, load: () => Promise<R>): Promise<R>;
  readonly size: number;
}

export type TtlCacheOptions = {
  ttlMs: number;
  maxEntries: number;
  now?: Clock;
};

type Entry<R> = { result: R; expiresAt: number };

export function createTtlCache<R extends CacheableResult>(
  options: TtlCacheOptions,
): TtlCache<R> {
  const { ttlMs, maxEntries, now = systemClock } = options;
  const entries = new Map<string, Entry<R>>();
  const inFlight = new Map<string, Promise<R>>();

  function store(key: string, result: R): void {
    entries.delete(key);
    entries.set(key, { result, expiresAt: now().getTime() + ttlMs });
    while (entries.size > maxEntries) {
      // La primera clave es la usada hace más tiempo.
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  }

  return {
    get(key, load) {
      const entry = entries.get(key);
      if (entry) {
        if (now().getTime() < entry.expiresAt) {
          // Acierto: pasa al final del orden de uso.
          entries.delete(key);
          entries.set(key, entry);
          return Promise.resolve(entry.result);
        }
        entries.delete(key);
      }

      const pending = inFlight.get(key);
      if (pending) return pending;

      const loading = load()
        .then((result) => {
          if (result.ok) store(key, result);
          return result;
        })
        .finally(() => {
          inFlight.delete(key);
        });
      inFlight.set(key, loading);
      return loading;
    },

    get size() {
      return entries.size;
    },
  };
}

export type FilingsCache<C extends CacheableResult> = {
  tickerMap: TtlCache<SourceResult<TickerMap>>;
  companies: TtlCache<C>;
};

/**
 * Las dos cachés de filings. `C` es lo que se guarda por empresa (lo define la
 * herramienta). En evals cada corrida crea las suyas, así los casos no
 * dependen del orden.
 */
export function createFilingsCache<C extends CacheableResult>(
  options: { now?: Clock } = {},
): FilingsCache<C> {
  return {
    tickerMap: createTtlCache({
      ttlMs: TICKER_MAP_TTL_MS,
      maxEntries: 1,
      now: options.now,
    }),
    companies: createTtlCache({
      ttlMs: COMPANY_FACTS_TTL_MS,
      maxEntries: MAX_CACHED_COMPANIES,
      now: options.now,
    }),
  };
}

const TICKER_MAP_KEY = "company_tickers";

/** El mapa de tickers de la fuente, pasando por la caché. */
export function cachedTickerMap(
  source: Pick<FilingsSource, "tickerMap">,
  cache: TtlCache<SourceResult<TickerMap>>,
): Pick<FilingsSource, "tickerMap"> {
  return {
    tickerMap: () => cache.get(TICKER_MAP_KEY, () => source.tickerMap()),
  };
}
