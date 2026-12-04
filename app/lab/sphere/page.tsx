import { notFound } from "next/navigation";

import { SphereLab } from "./sphere-lab";

/*
 * Laboratorio de la esfera, solo para desarrollo (spec sphere-lab, "Página
 * solo en desarrollo"; Decisión 3). `NODE_ENV` se reemplaza en el build, así
 * que en producción esta página se prerenderiza como 404: `notFound()` lanza
 * antes de que empiece la respuesta. Ningún archivo de la app enlaza acá.
 *
 * `notFound()` cierra la ruta, pero no saca el código del lab del build (ver
 * la nota de la tarea 2.6).
 */
export default function SphereLabPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SphereLab />;
}
