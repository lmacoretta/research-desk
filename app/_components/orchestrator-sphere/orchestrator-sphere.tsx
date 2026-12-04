"use client";

import dynamic from "next/dynamic";
import { useCallback, useState } from "react";

import { cn } from "@/components/utils";

import type { SphereConfig } from "./config";
import { SceneBoundary } from "./scene-boundary";
import { SphereFallback } from "./sphere-fallback";
import type { SphereState, SphereStep } from "./types";
import { useWebGL2Support } from "./webgl-support";

/*
 * Esfera del orquestador (spec orchestrator-sphere). Se controla solo por
 * props: no tiene estado de negocio propio, no hace requests y no reacciona
 * al puntero.
 *
 * Este componente es liviano (DOM, fallback y detección). La escena 3D se
 * importa con `dynamic(..., { ssr: false })`: no se renderiza en el servidor y
 * su código (Three.js + R3F) queda en un chunk aparte que se pide solo si hay
 * WebGL 2. `ssr: false` solo se permite dentro de un Client Component, por eso
 * el `"use client"` de arriba.
 */
const SphereCanvas = dynamic(() => import("./scene/sphere-canvas"), {
  ssr: false,
  // Mientras carga el chunk no hace falta nada más: lo visual es el fallback
  // SVG, que ya está debajo, y el texto de carga accesible lo pone el
  // contenedor (así también está en el HTML del servidor).
  loading: () => null,
});

export interface OrchestratorSphereProps {
  state: SphereState;
  steps: readonly SphereStep[];
  config: SphereConfig;
  className?: string;
}

export function OrchestratorSphere({ config, className }: OrchestratorSphereProps) {
  // `state` y `steps` todavía no se usan: llegan con las secciones 5 y 6.
  const webgl = useWebGL2Support();
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneFailed, setSceneFailed] = useState(false);

  const handleReady = useCallback(() => setSceneReady(true), []);
  const handleFail = useCallback(() => setSceneFailed(true), []);

  const sceneEnabled = webgl === "supported" && !sceneFailed;
  // El fallback se ve en el servidor, durante la hidratación ("unknown"), sin
  // WebGL 2, mientras carga el chunk y si la escena falla. Se oculta recién
  // cuando el renderer está listo, así no hay un salto de "vacío" a "esfera".
  const showFallback = !sceneEnabled || !sceneReady;
  // Estado de carga accesible (spec sphere-lab, "Carga del lab"): desde el
  // HTML del servidor hasta que el renderer está listo. Sin WebGL 2 no hay
  // nada que cargar.
  const loading = webgl === "unknown" || (sceneEnabled && !sceneReady);

  return (
    <div className={cn("relative size-full overflow-hidden", className)}>
      <p role="status" className="sr-only">
        {loading ? "Cargando la esfera…" : ""}
      </p>
      {showFallback && <SphereFallback config={config} className="absolute inset-0" />}
      {sceneEnabled && (
        <div className="absolute inset-0">
          <SceneBoundary onFail={handleFail}>
            <SphereCanvas config={config} onReady={handleReady} />
          </SceneBoundary>
        </div>
      )}
    </div>
  );
}
