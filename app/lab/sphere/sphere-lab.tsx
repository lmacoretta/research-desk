"use client";

import { useState } from "react";

import {
  DEFAULT_SPHERE_CONFIG,
  OrchestratorSphere,
  type SphereConfig,
  type SphereState,
  type SphereStep,
} from "@/app/_components/orchestrator-sphere";

/*
 * Estado del lab. Por ahora solo renderiza la esfera en `idle` con la config
 * por defecto; el panel de controles, los estados y los pasos simulados
 * llegan en la sección 4. El lab le pasa a la esfera solo `state`, `steps` y
 * `config` (spec sphere-lab, "Uso del componente reutilizable").
 */

const NO_STEPS: readonly SphereStep[] = [];

export function SphereLab() {
  const [config] = useState<SphereConfig>(DEFAULT_SPHERE_CONFIG);
  const [state] = useState<SphereState>("idle");

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-8">
      <header className="flex flex-col gap-1 px-1">
        <h1 className="text-xl font-semibold tracking-tight">Lab: esfera del orquestador</h1>
        <p className="text-sm text-muted-foreground">
          Página solo de desarrollo para ajustar el look de la esfera.
        </p>
      </header>
      <div className="h-[min(75vh,720px)] min-h-80 w-full rounded-2xl border bg-background">
        <OrchestratorSphere state={state} steps={NO_STEPS} config={config} />
      </div>
    </main>
  );
}
