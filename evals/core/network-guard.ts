/*
 * Guard de red de las evals: ningún agente puede llamar a una fuente de
 * datos real durante una corrida.
 *
 * Envuelve `globalThis.fetch`: un request a uno de los hosts bloqueados (o a
 * un subdominio, como `data.sec.gov`) se rechaza y se cuenta. El runner
 * imprime los contadores al final y, si alguno no es cero, la corrida falla.
 * El resto de los requests (el gateway del modelo, Langfuse) pasa.
 */

export const BLOCKED_HOSTS = ["finnhub.io", "sec.gov"] as const;
export type BlockedHost = (typeof BLOCKED_HOSTS)[number];

function blockedHostOf(url: string, hosts: readonly string[]): string | undefined {
  const host = URL.canParse(url) ? new URL(url).hostname : "";
  return hosts.find((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

export type NetworkGuard = {
  /** Requests bloqueados por host, incluidos los de sus subdominios. */
  counts: () => ReadonlyMap<string, number>;
  total: () => number;
  /** Restaura el `fetch` original (para tests). */
  uninstall: () => void;
};

export function installNetworkGuard(
  hosts: readonly string[] = BLOCKED_HOSTS,
): NetworkGuard {
  const blocked = new Map<string, number>(hosts.map((host) => [host, 0]));
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const host = blockedHostOf(url, hosts);
    if (host !== undefined) {
      blocked.set(host, (blocked.get(host) ?? 0) + 1);
      return Promise.reject(new Error(`Requests to ${host} are not allowed during evals`));
    }
    return originalFetch(input, init);
  };

  return {
    counts: () => blocked,
    total: () => [...blocked.values()].reduce((sum, count) => sum + count, 0),
    uninstall: () => {
      globalThis.fetch = originalFetch;
    },
  };
}
