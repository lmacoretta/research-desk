import "server-only";
import { z } from "zod";

/*
 * Lectura parcial de companyfacts de la SEC (Decisión 8 del design).
 *
 * Forma de la SEC:
 *   { cik, entityName, facts: { "<taxonomía>": { "<Etiqueta>": { units: { "<unidad>": [fact…] } } } } }
 *
 * Diseño:
 * - El JSON entero pesa varios MB y trae cientos de etiquetas que no se usan.
 *   `parseCompanyFacts` valida solo la cabecera y que `facts` sea un objeto de
 *   objetos; los facts de una etiqueta se validan recién cuando se piden con
 *   `readFacts`. Una etiqueta rota que no se pide no invalida nada.
 * - De cada fact se conservan `start`, `end`, `val`, `accn`, `form` y `filed`.
 *   `fy`, `fp` y `frame` se descartan a propósito: describen el documento, no
 *   el dato, y no sirven para identificar períodos (exploración, "Problemas").
 * - Se lee una sola unidad por pedido (`USD`, `USD/shares` o `shares`): una
 *   etiqueta que viene en otra unidad no aporta nada a esa métrica.
 * - Un fact pedido que no tiene la forma esperada hace fallar la lectura
 *   (`null`): es un cuerpo inválido y la herramienta lo informa como
 *   `UPSTREAM_UNAVAILABLE`, no se descarta en silencio.
 */

export const TAXONOMIES = ["us-gaap", "dei"] as const;
export type Taxonomy = (typeof TAXONOMIES)[number];

/** Etiqueta con su taxonomía, como la escribe el design: `us-gaap:NetIncomeLoss`. */
export type TagRef = `${Taxonomy}:${string}`;

export const FACT_UNITS = ["USD", "USD/shares", "shares"] as const;
export type FactUnit = (typeof FACT_UNITS)[number];

/** Un dato de la SEC ya leído, con su etiqueta. `start` es `null` en los instantes. */
export type Fact = {
  taxonomy: Taxonomy;
  tag: string;
  start: string | null;
  end: string;
  val: number;
  accn: string;
  form: string;
  filed: string;
};

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// `z.object` descarta las claves que no declara (fy, fp, frame).
const rawFactSchema = z.object({
  start: isoDateSchema.optional(),
  end: isoDateSchema,
  val: z.number().finite(),
  accn: z.string().min(1),
  form: z.string(),
  filed: isoDateSchema,
});

const rawConceptSchema = z.looseObject({
  units: z.record(z.string(), z.unknown()),
});

// La SEC manda el CIK como número, salvo algunos emisores que lo mandan como
// texto con ceros a la izquierda (NU: "0001691493"). Los dos son el mismo CIK.
const cikSchema = z.union([
  z.number(),
  z.string().regex(/^\d{1,10}$/).transform(Number),
]).pipe(z.number().int().positive());

const envelopeSchema = z.looseObject({
  cik: cikSchema,
  entityName: z.string(),
  facts: z.record(z.string(), z.record(z.string(), z.unknown())),
});

export type CompanyFacts = {
  cik: number;
  entityName: string;
  /** Conceptos crudos por taxonomía; se validan al leerlos. */
  readonly concepts: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

/** Cuerpo crudo de companyfacts → cabecera validada, o `null` si no tiene la forma. */
export function parseCompanyFacts(body: unknown): CompanyFacts | null {
  const parsed = envelopeSchema.safeParse(body);
  if (!parsed.success) return null;
  return {
    cik: parsed.data.cik,
    entityName: parsed.data.entityName,
    concepts: parsed.data.facts,
  };
}

export function splitTagRef(ref: TagRef): { taxonomy: Taxonomy; tag: string } {
  const taxonomy = TAXONOMIES.find((candidate) => ref.startsWith(`${candidate}:`));
  // Inalcanzable: el tipo `TagRef` obliga al prefijo.
  if (taxonomy === undefined) throw new Error("Tag reference without a known taxonomy");
  return { taxonomy, tag: ref.slice(taxonomy.length + 1) };
}

/**
 * Facts de una etiqueta en una unidad. Lista vacía si la etiqueta o la unidad
 * no existen; `null` si existen pero están mal formadas.
 */
export function readFacts(
  companyFacts: CompanyFacts,
  ref: TagRef,
  unit: FactUnit,
): Fact[] | null {
  const { taxonomy, tag } = splitTagRef(ref);
  const concept = companyFacts.concepts[taxonomy]?.[tag];
  if (concept === undefined) return [];

  const parsedConcept = rawConceptSchema.safeParse(concept);
  if (!parsedConcept.success) return null;
  const rawFacts = parsedConcept.data.units[unit];
  if (rawFacts === undefined) return [];

  const parsedFacts = z.array(rawFactSchema).safeParse(rawFacts);
  if (!parsedFacts.success) return null;

  return parsedFacts.data.map((raw) => ({
    taxonomy,
    tag,
    start: raw.start ?? null,
    end: raw.end,
    val: raw.val,
    accn: raw.accn,
    form: raw.form,
    filed: raw.filed,
  }));
}
