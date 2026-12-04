import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sphereScreenRadius } from "./card-layout";
import { CONTROL_DESCRIPTORS, DEFAULT_SPHERE_CONFIG } from "./config";
import {
  DUST_COUNT,
  HALO_INNER,
  HALO_MAX_COUNT,
  HALO_OUTER,
  SHELL_RADIUS,
  cloudPositions,
  createRandom,
  dustPositions,
  haloPositions,
  shellPositions,
} from "./geometry";

const config = DEFAULT_SPHERE_CONFIG;

function rangeOf(path: string): { min: number; max: number } {
  const descriptor = CONTROL_DESCRIPTORS.find((d) => d.path === path);
  assert.ok(descriptor, path);
  return descriptor;
}

function* points(positions: Float32Array): Generator<[number, number, number]> {
  for (let i = 0; i < positions.length; i += 3) {
    yield [positions[i], positions[i + 1], positions[i + 2]];
  }
}

function distances(positions: Float32Array): number[] {
  return [...points(positions)].map(([x, y, z]) => Math.hypot(x, y, z));
}

/** Coeficiente de variación (desvío / media) de la distancia al vecino más cercano. */
function nearestNeighborCv(positions: Float32Array): number {
  const n = positions.length / 3;
  const nearest: number[] = [];
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dx = positions[i * 3] - positions[j * 3];
      const dy = positions[i * 3 + 1] - positions[j * 3 + 1];
      const dz = positions[i * 3 + 2] - positions[j * 3 + 2];
      best = Math.min(best, dx * dx + dy * dy + dz * dz);
    }
    nearest.push(Math.sqrt(best));
  }
  const mean = nearest.reduce((a, b) => a + b, 0) / n;
  const variance = nearest.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return Math.sqrt(variance) / mean;
}

describe("createRandom", () => {
  it("es determinista y queda en [0, 1)", () => {
    const a = createRandom(42);
    const b = createRandom(42);
    for (let i = 0; i < 1000; i++) {
      const value = a();
      assert.equal(value, b());
      assert.ok(value >= 0 && value < 1);
    }
  });

  it("seeds distintas dan secuencias distintas", () => {
    assert.notEqual(createRandom(1)(), createRandom(2)());
  });
});

describe("cáscara", () => {
  it("la cantidad de puntos es igual a count (mínimo, default y máximo)", () => {
    const { min, max } = rangeOf("shell.count");
    for (const count of [min, config.shell.count, max]) {
      const positions = shellPositions({ ...config, shell: { ...config.shell, count } });
      assert.equal(positions.length, count * 3);
    }
  });

  it("todos los puntos están a distancia R ± jitter (incluido el jitter máximo)", () => {
    for (const jitter of [0, config.shell.jitter, rangeOf("shell.jitter").max]) {
      const positions = shellPositions({ ...config, shell: { ...config.shell, jitter } });
      for (const d of distances(positions)) {
        assert.ok(Math.abs(d - SHELL_RADIUS) <= jitter * SHELL_RADIUS + 1e-6, `${d} con jitter ${jitter}`);
      }
    }
  });

  it("la misma seed da los mismos puntos, y otra seed, otros", () => {
    assert.deepEqual(shellPositions(config), shellPositions(config));
    assert.notDeepEqual(shellPositions(config), shellPositions({ ...config, seed: config.seed + 1 }));
  });

  it("distribución pareja: CV bajo de la distancia al vecino más cercano", () => {
    const cv = nearestNeighborCv(shellPositions(config));
    assert.ok(cv < 0.15, `CV ${cv.toFixed(3)} con la config por defecto`);
    // Sin jitter, la red de Fibonacci es casi uniforme.
    const lattice = nearestNeighborCv(shellPositions({ ...config, shell: { ...config.shell, jitter: 0 } }));
    assert.ok(lattice < 0.05, `CV ${lattice.toFixed(3)} sin jitter`);
  });

  it("control negativo: puntos al azar sobre la esfera no pasan el umbral", () => {
    const random = createRandom(1);
    const n = config.shell.count;
    const uniform = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const y = 2 * random() - 1;
      const theta = 2 * Math.PI * random();
      const ring = Math.sqrt(1 - y * y);
      uniform.set([ring * Math.cos(theta), y, ring * Math.sin(theta)], i * 3);
    }
    assert.ok(nearestNeighborCv(uniform) > 0.3);
  });
});

describe("nube", () => {
  it("la cantidad de puntos es igual a count", () => {
    const { min, max } = rangeOf("cloud.count");
    for (const count of [min, config.cloud.count, max]) {
      const positions = cloudPositions({ ...config, cloud: { ...config.cloud, count } });
      assert.equal(positions.length, count * 3);
    }
  });

  it("todos los puntos están dentro de cloud.radius · R (mínimo, default y tope de 0.6)", () => {
    const { min, max } = rangeOf("cloud.radius");
    assert.equal(max, 0.6);
    for (const radius of [min, config.cloud.radius, max]) {
      for (const seed of [0, 7, 9999]) {
        const positions = cloudPositions({ seed, cloud: { count: 20000, radius } });
        const farthest = Math.max(...distances(positions));
        assert.ok(farthest <= radius * SHELL_RADIUS, `${farthest} > ${radius} (seed ${seed})`);
        // Volumen, no cáscara: hay puntos cerca del centro.
        assert.ok(Math.min(...distances(positions)) < radius * 0.2);
      }
    }
  });

  it("la misma seed da los mismos puntos", () => {
    assert.deepEqual(cloudPositions(config), cloudPositions(config));
    assert.notDeepEqual(cloudPositions(config), cloudPositions({ ...config, seed: 8 }));
  });

  it("cambiar la cantidad de la cáscara no mueve la nube (secuencias por capa)", () => {
    const other = { ...config, shell: { ...config.shell, count: 500 } };
    assert.deepEqual(cloudPositions(other), cloudPositions(config));
  });
});

describe("halo y polvo", () => {
  it("haloDensity 0 no genera halo; 1 genera el máximo", () => {
    assert.equal(haloPositions({ ...config, shell: { ...config.shell, haloDensity: 0 } }).length, 0);
    assert.equal(
      haloPositions({ ...config, shell: { ...config.shell, haloDensity: 1 } }).length,
      HALO_MAX_COUNT * 3,
    );
  });

  it("el halo queda en la banda y concentrado en el arco superior", () => {
    const positions = haloPositions({ ...config, shell: { ...config.shell, haloDensity: 1 } });
    let upper = 0;
    for (const [x, y, z] of points(positions)) {
      const d = Math.hypot(x, y, z);
      assert.ok(d >= HALO_INNER * SHELL_RADIUS - 1e-6 && d <= HALO_OUTER * SHELL_RADIUS + 1e-6, `${d}`);
      if (y > 0) upper++;
    }
    assert.ok(upper / HALO_MAX_COUNT > 0.9, `${upper} de ${HALO_MAX_COUNT} arriba`);
  });

  it("el polvo está detrás de la esfera, con cantidad fija y determinista", () => {
    const positions = dustPositions(config);
    assert.equal(positions.length, DUST_COUNT * 3);
    for (const [, , z] of points(positions)) assert.ok(z < -SHELL_RADIUS);
    assert.deepEqual(dustPositions(config), positions);
  });
});

describe("sphereScreenRadius", () => {
  const view = { sphereRadius: 1, cameraDistance: 8, fovDeg: 35, viewportHeight: 600 };

  it("coincide con la fórmula tan(asin(R/d)) / tan(fov/2) · h/2", () => {
    const expected =
      (Math.tan(Math.asin(1 / 8)) / Math.tan((35 * Math.PI) / 360)) * 300;
    assert.ok(Math.abs(sphereScreenRadius(view) - expected) < 1e-9);
  });

  it("si la esfera llena exactamente el campo de visión, el radio es h/2", () => {
    // asin(R/d) = fov/2  ⇒  d = R / sin(fov/2).
    const d = 1 / Math.sin((35 * Math.PI) / 360);
    assert.ok(Math.abs(sphereScreenRadius({ ...view, cameraDistance: d }) - 300) < 1e-9);
  });

  it("crece con el alto del contenedor y baja al alejar la cámara", () => {
    assert.ok(sphereScreenRadius({ ...view, viewportHeight: 1200 }) > sphereScreenRadius(view));
    assert.ok(sphereScreenRadius({ ...view, cameraDistance: 12 }) < sphereScreenRadius(view));
  });

  it("casos borde: radio o alto 0 da 0; cámara dentro de la esfera es un error", () => {
    assert.equal(sphereScreenRadius({ ...view, sphereRadius: 0 }), 0);
    assert.equal(sphereScreenRadius({ ...view, viewportHeight: 0 }), 0);
    assert.throws(() => sphereScreenRadius({ ...view, cameraDistance: 0.5 }), RangeError);
  });
});
