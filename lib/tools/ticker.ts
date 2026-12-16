import "server-only";
import { z } from "zod";

/*
 * Ticker validado, compartido por las herramientas de todos los agentes.
 *
 * "Parse, don't validate": el ticker se valida una sola vez y sale con un
 * tipo marcado (`Ticker`). Las fuentes solo aceptan ese tipo, así que un
 * string sin validar no puede llegar a una URL ni a una ruta de archivo sin
 * que TypeScript lo rechace.
 */

// 1 a 5 mayúsculas, opcionalmente un punto y 1 a 2 mayúsculas (BRK.B).
// Sin minúsculas, barras, `?`, `&` ni espacios: nada que pueda alterar una
// ruta o una query.
export const TICKER_PATTERN = /^[A-Z]{1,5}(\.[A-Z]{1,2})?$/;

export const tickerSchema = z
  .string()
  .regex(TICKER_PATTERN, "Invalid ticker format")
  .brand<"Ticker">();
export type Ticker = z.infer<typeof tickerSchema>;

/** Input de una herramienta que solo recibe un ticker. `.strict()`: un campo desconocido es un error. */
export const tickerInputSchema = z.object({ ticker: tickerSchema }).strict();
export type TickerInput = z.infer<typeof tickerInputSchema>;
