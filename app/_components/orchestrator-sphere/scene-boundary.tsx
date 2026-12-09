"use client";

import { catchError } from "next/error";
import { useEffect } from "react";

/*
 * Error boundary alrededor de la escena 3D (spec orchestrator-sphere, "Fallback
 * sin WebGL"): si el chunk de Three.js no carga o la escena lanza un error, la
 * página no se rompe. `catchError` (estable desde Next 16.3) es la versión de
 * Next de un error boundary de React: deja pasar los errores especiales del
 * framework (`notFound()`, `redirect()`), que una clase propia atraparía.
 *
 * El boundary no dibuja nada: avisa con `onFail` y el contenedor muestra el
 * fallback SVG, que ya está debajo del canvas. Así nunca hay dos fallbacks
 * superpuestos.
 */

function ReportFailure({ onFail }: { onFail: () => void }) {
  useEffect(() => {
    onFail();
  }, [onFail]);
  return null;
}

function SceneFailed(props: { onFail: () => void }) {
  return <ReportFailure onFail={props.onFail} />;
}

export const SceneBoundary = catchError(SceneFailed);
