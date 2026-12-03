import { describe, expect, it } from 'vitest';
import {
  CRITERIA,
  classifyDelta,
  findHotspots,
  histogram,
  measurableSize,
  pixelFootprint,
  suggestHotspotThreshold,
} from '../src/core/analysis';

describe('histogram', () => {
  it('cuenta los valores en intervalos iguales entre mínimo y máximo', () => {
    const h = histogram(Float32Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9), 5, 0, 10);
    expect(Array.from(h)).toEqual([2, 2, 2, 2, 2]);
  });

  it('pone el valor máximo en el último intervalo e ignora lo que queda fuera o sin dato', () => {
    const h = histogram(Float32Array.of(10, -5, 50, NaN, 0), 2, 0, 10);
    expect(Array.from(h)).toEqual([1, 1]);
  });

  it('puede limitarse a un subconjunto de píxeles', () => {
    const h = histogram(Float32Array.of(1, 9, 1, 9), 2, 0, 10, [0, 2]);
    expect(Array.from(h)).toEqual([2, 0]);
  });
});

describe('findHotspots', () => {
  // 8×6 a 20 °C con dos zonas calientes: una de 2×2 hasta 80 °C y un píxel aislado a 60 °C
  const W = 8;
  const H = 6;
  const base = () => {
    const t = new Float32Array(W * H).fill(20);
    t[1 * W + 1] = 70;
    t[1 * W + 2] = 80;
    t[2 * W + 1] = 65;
    t[2 * W + 2] = 75;
    t[4 * W + 6] = 60;
    return t;
  };

  it('agrupa los píxeles calientes contiguos en una sola zona', () => {
    const spots = findHotspots(base(), W, H, { threshold: 50, minArea: 1 });
    expect(spots).toHaveLength(2);
  });

  it('ordena las zonas de la más caliente a la menos caliente', () => {
    const spots = findHotspots(base(), W, H, { threshold: 50, minArea: 1 });
    expect(spots[0].max).toBe(80);
    expect(spots[1].max).toBe(60);
  });

  it('informa posición del máximo, área, promedio y recuadro de cada zona', () => {
    const [first] = findHotspots(base(), W, H, { threshold: 50, minArea: 1 });
    expect(first).toMatchObject({ x: 2, y: 1, area: 4, mean: 72.5, bounds: { x: 1, y: 1, w: 2, h: 2 } });
  });

  it('descarta las zonas más chicas que el área mínima', () => {
    const spots = findHotspots(base(), W, H, { threshold: 50, minArea: 2 });
    expect(spots).toHaveLength(1);
    expect(spots[0].max).toBe(80);
  });

  it('limita la cantidad de zonas devueltas', () => {
    expect(findHotspots(base(), W, H, { threshold: 50, minArea: 1, maxCount: 1 })).toHaveLength(1);
  });

  it('une zonas que se tocan en diagonal', () => {
    const t = new Float32Array(9).fill(0);
    t[0] = 9;
    t[4] = 9;
    t[8] = 9;
    expect(findHotspots(t, 3, 3, { threshold: 5, minArea: 1 })).toHaveLength(1);
  });

  it('sin píxeles sobre el umbral no hay zonas', () => {
    expect(findHotspots(base(), W, H, { threshold: 200 })).toEqual([]);
  });
});

describe('suggestHotspotThreshold', () => {
  it('propone un umbral dentro de la parte más caliente del objeto, no del fondo', () => {
    // 90 % cielo a −40 °C; objeto entre 10 y 20 °C
    const t = new Float32Array(2000);
    for (let i = 0; i < 2000; i++) t[i] = i < 1800 ? -40 : 10 + ((i - 1800) / 200) * 10;
    const thr = suggestHotspotThreshold(t);
    expect(thr).toBeGreaterThan(18);
    expect(thr).toBeLessThan(20);
  });
});

describe('classifyDelta (criterio de severidad por ΔT)', () => {
  const similar = CRITERIA.find((c) => c.id === 'neta-similar')!;
  const ambient = CRITERIA.find((c) => c.id === 'neta-ambient')!;

  it('bajo 1 °C entre componentes similares es normal', () => {
    expect(classifyDelta(0.6, similar).severity).toBe(0);
  });

  it.each([
    [1, 1],
    [3, 1],
    [3.1, 2],
    [15, 2],
    [15.1, 3],
    [60, 3],
  ])('ΔT de %s °C entre componentes similares es nivel %s', (delta, level) => {
    expect(classifyDelta(delta, similar).severity).toBe(level);
  });

  it.each([
    [0.5, 0],
    [10, 1],
    [10.5, 2],
    [20, 2],
    [21, 3],
    [40, 3],
    [41, 4],
  ])('ΔT de %s °C sobre el ambiente es nivel %s', (delta, level) => {
    expect(classifyDelta(delta, ambient).severity).toBe(level);
  });

  it('cada nivel trae una etiqueta y una acción recomendada', () => {
    const r = classifyDelta(20, similar);
    expect(r.label.length).toBeGreaterThan(3);
    expect(r.action.length).toBeGreaterThan(3);
  });

  it('un ΔT negativo o sin dato es normal', () => {
    expect(classifyDelta(-5, similar).severity).toBe(0);
    expect(classifyDelta(NaN, similar).severity).toBe(0);
  });
});

describe('tamaño de píxel sobre el objeto', () => {
  it('Mavic 3T (9,1 mm, 12 µm) a 10 m: unos 13,2 mm por píxel', () => {
    expect(pixelFootprint(10, 9.1, 12)).toBeCloseTo(13.187, 2);
  });

  it('el objeto más chico medible con confianza abarca 3 píxeles', () => {
    expect(measurableSize(10, 9.1, 12)).toBeCloseTo(39.56, 1);
  });

  it('sin datos de óptica no se puede calcular', () => {
    expect(pixelFootprint(10, 0, 12)).toBeNaN();
  });
});
