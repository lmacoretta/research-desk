import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CAMERA_FOV_DEG,
  SPHERE_DIAMETER_FRACTION,
  cameraDistanceForFit,
  sphereScreenRadius,
} from "./card-layout";
import { CONTROL_DESCRIPTORS, DEFAULT_SPHERE_CONFIG } from "./config";
import {
  AMBIENT_KIND,
  DUST_COUNT,
  HALO_INNER,
  HALO_MAX_COUNT,
  SHELL_RADIUS,
  ambientBuffers,
  cloudPositions,
  createRandom,
  dustPositions,
  haloCount,
  haloPositions,
  shellPositions,
  shellVariation,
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

  it("distribución pareja: CV de la distancia al vecino más cercano lejos del azar", () => {
    // El jitter por defecto rompe a propósito el patrón en espiral de la red
    // (pedido del usuario), así que el CV sube respecto de la red pura. Tiene
    // que quedar lejos de puntos al azar (~0.52, ver el control negativo).
    const cv = nearestNeighborCv(shellPositions(config));
    assert.ok(cv < 0.3, `CV ${cv.toFixed(3)} con la config por defecto`);
    // Sin jitter, la red de Fibonacci es casi uniforme.
    const lattice = nearestNeighborCv(shellPositions({ ...config, shell: { ...config.shell, jitter: 0 } }));
    assert.ok(lattice < 0.05, `CV ${lattice.toFixed(3)} sin jitter`);
  });

  it("sin polos más densos ni bandas: 20 franjas de igual alto en cada eje tienen ±10 % de los puntos", () => {
    // Por Arquímedes, franjas de igual alto de una esfera tienen igual área.
    const bandCounts = (positions: Float32Array, axis: 0 | 1 | 2) => {
      const counts = new Array<number>(20).fill(0);
      for (const p of points(positions)) {
        const t = (p[axis] / Math.hypot(...p) + 1) / 2;
        counts[Math.min(Math.floor(t * 20), 19)]++;
      }
      return counts;
    };
    const withinTolerance = (positions: Float32Array) => {
      const expected = positions.length / 3 / 20;
      return ([0, 1, 2] as const).every((axis) =>
        bandCounts(positions, axis).every((c) => Math.abs(c - expected) <= 0.1 * expected),
      );
    };
    for (const jitter of [config.shell.jitter, rangeOf("shell.jitter").max]) {
      assert.ok(withinTolerance(shellPositions({ ...config, shell: { ...config.shell, jitter } })), `jitter ${jitter}`);
    }
    // Control negativo: una grilla de latitud y longitud amontona puntos en los polos.
    const grid: number[] = [];
    for (let i = 0; i < 100; i++) {
      const lat = -Math.PI / 2 + (Math.PI * (i + 0.5)) / 100;
      for (let j = 0; j < 120; j++) {
        const lon = (2 * Math.PI * j) / 120;
        grid.push(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
      }
    }
    assert.ok(!withinTolerance(new Float32Array(grid)));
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
    assert.ok(nearestNeighborCv(uniform) > 0.45);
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

  const fullHalo = { ...config, shell: { ...config.shell, haloDensity: 1 } };

  it("el halo queda en la banda, de HALO_INNER a haloReach (default, mínimo y máximo)", () => {
    for (const haloReach of [config.shell.haloReach, rangeOf("shell.haloReach").min, rangeOf("shell.haloReach").max]) {
      const positions = haloPositions({ ...fullHalo, shell: { ...fullHalo.shell, haloReach } });
      for (const d of distances(positions)) {
        assert.ok(d >= HALO_INNER * SHELL_RADIUS - 1e-6 && d <= haloReach * SHELL_RADIUS + 1e-6, `${d}`);
      }
    }
  });

  it("el halo rodea toda la esfera: ningún cuarto queda vacío ni concentra la mitad", () => {
    // Que sea más denso hacia la luz lo decide el shader (ver ambientBuffers).
    const quadrants = [0, 0, 0, 0];
    for (const [x, y] of points(haloPositions(fullHalo))) {
      const angle = (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
      quadrants[Math.min(Math.floor(angle / (Math.PI / 2)), 3)]++;
    }
    for (const count of quadrants) {
      assert.ok(count / HALO_MAX_COUNT > 0.2 && count / HALO_MAX_COUNT < 0.3, `${quadrants}`);
    }
  });

  it("el halo es más denso cerca del borde de la esfera", () => {
    const mid = (HALO_INNER + config.shell.haloReach) / 2;
    const inner = distances(haloPositions(fullHalo)).filter((d) => d < mid).length;
    // Con r = inner + ancho · u², el ~71 % cae en la mitad interna de la banda.
    assert.ok(inner / HALO_MAX_COUNT > 0.65, `${inner} de ${HALO_MAX_COUNT}`);
  });
  it("el polvo está detrás de la esfera, con cantidad fija y determinista", () => {
    const positions = dustPositions(config);
    assert.equal(positions.length, DUST_COUNT * 3);
    for (const [, , z] of points(positions)) assert.ok(z < -SHELL_RADIUS);
    assert.deepEqual(dustPositions(config), positions);
  });
});

describe("capa de ambiente (un buffer para halo y polvo)", () => {
  const withHalo = (haloDensity: number) => ({ ...config, shell: { ...config.shell, haloDensity } });

  it("tiene un tipo por partícula: primero el halo, después el polvo", () => {
    const { positions, kinds } = ambientBuffers(config);
    const halo = haloCount(config.shell.haloDensity);
    assert.ok(halo > 0);
    assert.equal(kinds.length, halo + DUST_COUNT);
    assert.equal(positions.length, kinds.length * 3);
    assert.ok(kinds.subarray(0, halo).every((k) => k === AMBIENT_KIND.halo));
    assert.ok(kinds.subarray(halo).every((k) => k === AMBIENT_KIND.dust));
    // Las posiciones son las mismas que las de cada capa por separado.
    assert.deepEqual(positions.subarray(0, halo * 3), haloPositions(config));
    assert.deepEqual(positions.subarray(halo * 3), dustPositions(config));
  });

  it("con haloDensity 0 no hay ninguna partícula de halo, solo el polvo", () => {
    const { positions, kinds } = ambientBuffers(withHalo(0));
    assert.equal(kinds.length, DUST_COUNT);
    assert.ok(kinds.every((k) => k === AMBIENT_KIND.dust));
    assert.deepEqual(positions, dustPositions(config));
  });

  it("lleva un número aleatorio por partícula en [0, 1), determinista", () => {
    const { kinds, randoms } = ambientBuffers(config);
    assert.equal(randoms.length, kinds.length);
    assert.ok(randoms.every((r) => r >= 0 && r < 1));
    assert.deepEqual(ambientBuffers(config).randoms, randoms);
  });
});

describe("variación por partícula de la cáscara", () => {
  it("dos números en [0, 1) por punto, deterministas, y otra seed da otros", () => {
    const values = shellVariation(config);
    assert.equal(values.length, config.shell.count * 2);
    assert.ok(values.every((v) => v >= 0 && v < 1));
    assert.deepEqual(shellVariation(config), values);
    assert.notDeepEqual(shellVariation({ ...config, seed: config.seed + 1 }), values);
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

describe("cameraDistanceForFit", () => {
  const fit = {
    sphereRadius: SHELL_RADIUS,
    fovDeg: CAMERA_FOV_DEG,
    diameterFraction: SPHERE_DIAMETER_FRACTION,
  };

  for (const [width, height] of [
    [1118, 604], // apaisado: manda el alto
    [400, 900], // vertical: manda el ancho
    [500, 500],
  ]) {
    it(`es la inversa de sphereScreenRadius (${width}×${height})`, () => {
      const d = cameraDistanceForFit({ ...fit, viewportWidth: width, viewportHeight: height });
      const radiusPx = sphereScreenRadius({
        sphereRadius: SHELL_RADIUS,
        cameraDistance: d,
        fovDeg: CAMERA_FOV_DEG,
        viewportHeight: height,
      });
      const expected = (SPHERE_DIAMETER_FRACTION * Math.min(width, height)) / 2;
      assert.ok(Math.abs(radiusPx - expected) < 1e-6, `${radiusPx} ≠ ${expected}`);
    });
  }

  it("sin tamaño todavía usa un contenedor cuadrado (distancia finita, cámara fuera)", () => {
    const d = cameraDistanceForFit({ ...fit, viewportWidth: 0, viewportHeight: 0 });
    assert.ok(Number.isFinite(d) && d > SHELL_RADIUS);
    assert.equal(d, cameraDistanceForFit({ ...fit, viewportWidth: 10, viewportHeight: 10 }));
  });
});
