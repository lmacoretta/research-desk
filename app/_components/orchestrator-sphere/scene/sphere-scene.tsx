"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";

import { CAMERA_FOV_DEG, SPHERE_DIAMETER_FRACTION, cameraDistanceForFit } from "../card-layout";
import type { SphereConfig } from "../config";
import { SHELL_RADIUS } from "../geometry";
import { createAmbientLayer } from "./layers/ambient";
import { createShellLayer } from "./layers/shell";

/*
 * Contenido del `<Canvas>`: crea las capas, les pasa la config y actualiza lo
 * que depende de cada cuadro. Va dentro de `<Canvas>` porque usa `useFrame`,
 * que solo existe ahí.
 *
 * Reparto del trabajo (Decisión 5):
 * - React (`useEffect`): cuando cambia la config, se escriben uniforms o, si
 *   cambió algo que mueve puntos, se recrea esa geometría.
 * - `useFrame`: una vez por cuadro, sin pasar por el estado de React (que
 *   re-renderizaría 60 veces por segundo). Por ahora solo ajusta la cámara al
 *   tamaño del contenedor y pasa el pixel ratio a los shaders.
 */

export function SphereScene({ config }: { config: SphereConfig }) {
  // `useState` con inicializador: la capa se crea una sola vez por montaje
  // (`useMemo` no garantiza no recalcular).
  const [shell] = useState(createShellLayer);
  const [ambient] = useState(createAmbientLayer);

  const { seed } = config;
  const { count, jitter, haloDensity, haloReach } = config.shell;

  useEffect(() => {
    shell.setGeometry({ seed, shell: { count, jitter } });
  }, [shell, seed, count, jitter]);

  useEffect(() => {
    ambient.setGeometry({ seed, shell: { haloDensity, haloReach } });
  }, [ambient, seed, haloDensity, haloReach]);

  useEffect(() => {
    shell.setConfig(config);
    ambient.setConfig(config);
  }, [shell, ambient, config]);

  // Al desmontar se liberan geometrías y materiales en la GPU. En desarrollo,
  // React monta, desmonta y vuelve a montar cada efecto (Strict Mode): Three
  // vuelve a subir a la GPU un objeto liberado si se lo usa de nuevo, y los
  // efectos de arriba recrean las geometrías, así que eso no rompe nada.
  useEffect(
    () => () => {
      shell.dispose();
      ambient.dispose();
    },
    [shell, ambient],
  );

  const fittedSize = useRef({ width: -1, height: -1 });

  useFrame((frameState) => {
    const { camera, size, gl } = frameState;
    // La cámara se aleja o se acerca para que la esfera ocupe ~68 % del lado
    // menor, con cualquier proporción del contenedor. Solo cuando cambia el
    // tamaño (R3F ya ajusta el aspect de la cámara).
    if (size.width !== fittedSize.current.width || size.height !== fittedSize.current.height) {
      fittedSize.current = { width: size.width, height: size.height };
      const distance = cameraDistanceForFit({
        sphereRadius: SHELL_RADIUS,
        fovDeg: CAMERA_FOV_DEG,
        viewportWidth: size.width,
        viewportHeight: size.height,
        diameterFraction: SPHERE_DIAMETER_FRACTION,
      });
      camera.position.set(0, 0, distance);
      camera.lookAt(0, 0, 0);
    }

    const frame = { pixelRatio: gl.getPixelRatio(), cameraDistance: camera.position.z };
    shell.setFrame(frame);
    ambient.setFrame(frame);
  });

  return (
    <>
      <primitive object={ambient.object} />
      <primitive object={shell.object} />
    </>
  );
}
