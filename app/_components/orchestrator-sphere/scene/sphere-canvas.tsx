"use client";

import { Canvas } from "@react-three/fiber";

import { CAMERA_FOV_DEG } from "../card-layout";
import type { SphereConfig } from "../config";
import { SphereScene } from "./sphere-scene";

/*
 * Todo lo que importa `three` o `@react-three/fiber` vive en `scene/` y se
 * carga solo con `dynamic()` desde `orchestrator-sphere.tsx` (Decisión 4): así
 * Three.js queda en un chunk aparte que `/` nunca pide.
 *
 * `<Canvas>` de R3F crea el `<canvas>`, el renderer WebGL, una escena y una
 * cámara, ajusta el tamaño al contenedor y corre el loop de render. El
 * contenido (las capas de partículas) está en `SphereScene`.
 */

export interface SphereCanvasProps {
  config: SphereConfig;
  /** Se llama una vez, cuando el renderer ya está creado. */
  onReady: () => void;
}

export default function SphereCanvas({ config, onReady }: SphereCanvasProps) {
  return (
    <Canvas
      // Cámara en perspectiva fija, sin controles (Decisión 5). La distancia
      // la ajusta `SphereScene` según el tamaño del contenedor.
      camera={{ fov: CAMERA_FOV_DEG, near: 0.1, far: 100, position: [0, 0, 10] }}
      // Pixel ratio entre 1 y el tope de la config; R3F lo recorta al
      // `devicePixelRatio` real de la pantalla (Decisión 5).
      dpr={[1, config.render.maxDpr]}
      gl={{
        // Los puntos se redondean en el shader: no hace falta MSAA.
        antialias: false,
        // Fondo transparente: se ve el del contenedor (y el fallback mientras carga).
        alpha: true,
        powerPreference: "default",
      }}
      onCreated={onReady}
      aria-hidden
    >
      <SphereScene config={config} />
    </Canvas>
  );
}
