import { useSyncExternalStore } from "react";

/*
 * Detección de WebGL 2 (Decisión 4 del design). Three.js dejó de soportar
 * WebGL 1 en r163, así que sin `webgl2` se usa el fallback y ni siquiera se
 * descarga el chunk de Three.js.
 *
 * Se usa `useSyncExternalStore` con un snapshot de servidor "unknown": en el
 * servidor y durante la hidratación el resultado es "unknown" (el HTML coincide
 * y no hay error de hidratación), y justo después React vuelve a renderizar con
 * el valor real del navegador. Sin `useEffect` + `setState`.
 */

export type WebGLSupport = "unknown" | "supported" | "unsupported";

let cached: WebGLSupport | null = null;

function detect(): WebGLSupport {
  if (cached) return cached;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    cached = gl ? "supported" : "unsupported";
    // Libera el contexto de prueba en el momento: los navegadores limitan
    // cuántos contextos WebGL puede haber a la vez.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    cached = "unsupported";
  }
  return cached;
}

// El soporte no cambia mientras la página está abierta: no hay nada a qué suscribirse.
function subscribe(): () => void {
  return () => {};
}

export function useWebGL2Support(): WebGLSupport {
  return useSyncExternalStore(subscribe, detect, () => "unknown");
}
