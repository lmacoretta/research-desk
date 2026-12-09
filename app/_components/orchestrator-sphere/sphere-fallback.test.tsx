import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { SPHERE_DIAMETER_FRACTION } from "./card-layout";
import { DEFAULT_SPHERE_CONFIG } from "./config";
import { SphereFallback } from "./sphere-fallback";

/*
 * El fallback se renderiza en el servidor y después se hidrata en el cliente:
 * tiene que dar exactamente el mismo HTML con la misma config.
 */

describe("SphereFallback", () => {
  const config = DEFAULT_SPHERE_CONFIG;

  it("es determinista: dos renders con la misma config dan el mismo HTML", () => {
    const a = renderToStaticMarkup(<SphereFallback config={config} />);
    const b = renderToStaticMarkup(<SphereFallback config={config} />);
    assert.equal(a, b);
  });

  it("dibuja 400 puntos de cáscara y 260 de nube, sin valores inválidos", () => {
    const markup = renderToStaticMarkup(<SphereFallback config={config} />);
    assert.equal(markup.match(/<circle /g)?.length, 660);
    assert.ok(!markup.includes("NaN") && !markup.includes("Infinity"));
  });

  it("es decorativo: oculto para lectores de pantalla y no enfocable", () => {
    const markup = renderToStaticMarkup(<SphereFallback config={config} />);
    assert.match(markup, /^<svg[^>]*aria-hidden="true"/);
    assert.match(markup, /^<svg[^>]*focusable="false"/);
  });

  it("la esfera ocupa la misma fracción del lado que en la escena", () => {
    const markup = renderToStaticMarkup(<SphereFallback config={config} />);
    const viewBox = markup.match(/viewBox="([^"]+)"/)?.[1].split(" ").map(Number);
    assert.ok(viewBox);
    // La cáscara mide 2 radios; el lado del viewBox es viewBox[2].
    assert.ok(Math.abs(2 / viewBox[2] - SPHERE_DIAMETER_FRACTION) < 1e-9);
  });

  it("otra seed cambia el dibujo", () => {
    assert.notEqual(
      renderToStaticMarkup(<SphereFallback config={config} />),
      renderToStaticMarkup(<SphereFallback config={{ ...config, seed: config.seed + 1 }} />),
    );
  });
});
