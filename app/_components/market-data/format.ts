import type { DataPointUnit } from "@/lib/agents/market-data/output-schema";
import type { Provider } from "@/lib/market-data/schemas";

/*
 * Formato de números y textos que vienen de herramientas o del modelo.
 *
 * - Los números financieros usan formato `en-US` ($236.10, 45.2%), igual que
 *   los publica la fuente.
 * - Todo lo que sale de acá es texto plano: se renderiza como nodo de texto
 *   de React, nunca como HTML.
 */

const NUMBER_LOCALE = "en-US";

const usd = new Intl.NumberFormat(NUMBER_LOCALE, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const decimal = new Intl.NumberFormat(NUMBER_LOCALE, {
  maximumFractionDigits: 2,
});

const integer = new Intl.NumberFormat(NUMBER_LOCALE, {
  maximumFractionDigits: 0,
});

export function formatUsd(value: number): string {
  return usd.format(value);
}

export function formatValue(value: number, unit: DataPointUnit): string {
  switch (unit) {
    case "USD":
      return formatUsd(value);
    case "percent":
      return `${decimal.format(value)}%`;
    case "ratio":
      return decimal.format(value);
    case "shares":
      return integer.format(value);
  }
}

const PROVIDER_LABELS: Record<Provider, string> = {
  finnhub: "Finnhub",
  fixture: "Fixture",
};

export function formatProvider(provider: Provider): string {
  return PROVIDER_LABELS[provider];
}

/** Hora local `HH:MM` (24 h) de un instante ISO; vacío si no se puede leer. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** Duración en segundos con un decimal: `12.4 s`. */
export function formatDuration(ms: number): string {
  return `${decimal.format(Math.round(ms / 100) / 10)} s`;
}

const MAX_TICKER_CHARS = 12;

/**
 * Ticker para mostrar dentro de un texto. Viene del input que generó el
 * modelo, así que puede ser cualquier string: se recorta para que un valor
 * largo no rompa la línea.
 */
export function displayTicker(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return value.length > MAX_TICKER_CHARS
    ? `${value.slice(0, MAX_TICKER_CHARS)}…`
    : value;
}
