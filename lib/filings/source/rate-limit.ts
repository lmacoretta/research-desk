import "server-only";

import { systemClock, type Clock } from "@/lib/tools/clock";

/*
 * Limitador de pedidos a la SEC: un token bucket (Decisión 5 del design).
 *
 * Cómo funciona:
 * - El balde guarda fichas (tokens), hasta `capacity`. Se rellena de a
 *   `ratePerSecond` fichas por segundo, de forma continua.
 * - Cada pedido gasta una ficha. Si no hay, espera lo que tarda en llegar.
 * - El saldo puede quedar negativo: cada pedido que espera "reserva" su ficha
 *   futura, así los pedidos simultáneos salen en fila, uno cada
 *   1000 / `ratePerSecond` ms, sin despertarse todos juntos.
 * - Si la espera superaría `maxWaitMs` (el timeout del pedido), no reserva y
 *   devuelve `false`: la fuente responde `RATE_LIMITED` sin llamar a la SEC.
 *
 * Por qué capacidad 1: en una ventana de 1 s pueden salir `capacity` pedidos
 * de golpe más los `ratePerSecond` que se rellenan. Con 5/s y capacidad 5
 * serían hasta 10, justo el tope de la SEC. Con capacidad 1 salen como mucho
 * 5 por segundo, que es la mitad del tope y deja margen para `next dev` y un
 * script corriendo a la vez.
 *
 * Es global al proceso (en `globalThis`, como el tracing), así todas las
 * consultas comparten el mismo balde aunque Next recargue el módulo.
 */

export const SEC_REQUESTS_PER_SECOND = 5;
export const SEC_BUCKET_CAPACITY = 1;

export type Sleep = (ms: number) => Promise<void>;

export interface RateLimiter {
  /** Espera su turno y devuelve `true`, o `false` sin esperar si tardaría más que `maxWaitMs`. */
  acquire(maxWaitMs: number): Promise<boolean>;
}

export type TokenBucketOptions = {
  ratePerSecond: number;
  capacity: number;
  now?: Clock;
  sleep?: Sleep;
};

const defaultSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function createTokenBucket(options: TokenBucketOptions): RateLimiter {
  const { ratePerSecond, capacity, now = systemClock, sleep = defaultSleep } = options;
  const msPerToken = 1000 / ratePerSecond;

  let tokens = capacity;
  let refilledAt = now().getTime();

  function refill(at: number): void {
    const earned = (at - refilledAt) / msPerToken;
    tokens = Math.min(capacity, tokens + earned);
    refilledAt = at;
  }

  return {
    async acquire(maxWaitMs) {
      refill(now().getTime());
      const missing = 1 - tokens;
      const waitMs = missing > 0 ? missing * msPerToken : 0;
      if (waitMs > maxWaitMs) return false;
      tokens -= 1;
      if (waitMs > 0) await sleep(waitMs);
      return true;
    },
  };
}

const SEC_LIMITER = Symbol.for("research-desk.filings.secRateLimiter");

const globalStore = globalThis as typeof globalThis & {
  [SEC_LIMITER]?: RateLimiter;
};

/** El balde compartido por todos los pedidos a la SEC del proceso. */
export function getSecRateLimiter(): RateLimiter {
  globalStore[SEC_LIMITER] ??= createTokenBucket({
    ratePerSecond: SEC_REQUESTS_PER_SECOND,
    capacity: SEC_BUCKET_CAPACITY,
  });
  return globalStore[SEC_LIMITER];
}
