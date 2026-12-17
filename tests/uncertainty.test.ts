import { describe, expect, it } from 'vitest';
import { makeConverter, type MeasureParams, type RadiometricModel } from '../src/core/radiometry';
import type { ParamLimits } from '../src/core/rjpeg';
import { DEFAULT_TOLERANCE, hasFactoryParams, MIN_RESOLVED_WIDTH, pixelIssue, readingSensitivity } from '../src/core/uncertainty';

const model: RadiometricModel = { grid: null, humidityVersion: 0, reflectionTerm: false, ambientParam: false, emissivityTable: false };
const limits: ParamLimits = { emissivity: [0.1, 1], distance: [1, 25], humidity: [1, 100], reflected: [-40, 100], ambient: [-40, 80] };
const params: MeasureParams = { emissivity: 0.9, distance: 10, humidity: 50, reflected: 20, ambient: 20 };
const code = Math.round((60 + 273.15) * 16); // aparente 60 °C

describe('parámetros de fábrica', () => {
  it('reconoce los valores con que sale la cámara: ε 0,95 · 5 m · 50 % · 25 °C', () => {
    expect(hasFactoryParams({ emissivity: Math.fround(0.95), distance: 5, humidity: 50, reflected: 25, ambient: 25 })).toBe(true);
  });

  it('basta que uno esté cambiado para que ya no sean de fábrica', () => {
    const factory = { emissivity: 0.95, distance: 5, humidity: 50, reflected: 25, ambient: 25 };
    expect(hasFactoryParams({ ...factory, reflected: 12 })).toBe(false);
    expect(hasFactoryParams({ ...factory, distance: 15 })).toBe(false);
    expect(hasFactoryParams({ ...factory, emissivity: 0.9 })).toBe(false);
    expect(hasFactoryParams({ ...factory, humidity: 35 })).toBe(false);
  });

  it('la temperatura ambiente no cuenta: algunas cámaras la miden solas', () => {
    expect(hasFactoryParams({ emissivity: 0.95, distance: 5, humidity: 50, reflected: 25, ambient: 16.4 })).toBe(true);
  });
});

describe('sensibilidad de una lectura a sus parámetros', () => {
  const s = readingSensitivity(model, params, limits, code);

  it('la lectura base es la del cálculo normal', () => {
    expect(s.value).toBe(makeConverter(model, params)(code));
  });

  it('con menos emisividad un objeto más caliente que su entorno marca más', () => {
    const [lowE, highE] = s.emissivity;
    expect(lowE).toBeGreaterThan(s.value);
    expect(highE).toBeLessThan(s.value);
    expect(lowE).toBe(makeConverter(model, { ...params, emissivity: 0.85 })(code));
  });

  it('con la temperatura reflejada más alta, la lectura baja', () => {
    const [cold, warm] = s.reflected;
    expect(cold).toBeGreaterThan(s.value);
    expect(warm).toBeLessThan(s.value);
  });

  it('el rango combinado contiene la lectura y cada variación por separado', () => {
    expect(s.low).toBeLessThanOrEqual(s.value);
    expect(s.high).toBeGreaterThanOrEqual(s.value);
    for (const pair of [s.emissivity, s.reflected, s.distance, s.humidity]) {
      expect(Math.min(...pair)).toBeGreaterThanOrEqual(s.low);
      expect(Math.max(...pair)).toBeLessThanOrEqual(s.high);
    }
    expect(s.high - s.low).toBeGreaterThan(Math.abs(s.emissivity[0] - s.emissivity[1]) - 1e-9);
  });

  it('las variaciones respetan los límites de la cámara', () => {
    const top = readingSensitivity(model, { ...params, emissivity: 0.98 }, limits, code);
    expect(top.emissivity[1]).toBe(makeConverter(model, { ...params, emissivity: 1 })(code));
    const near = readingSensitivity(model, { ...params, distance: 1 }, limits, code);
    expect(Number.isFinite(near.distance[0])).toBe(true);
  });

  it('sin tolerancia, no hay rango', () => {
    const none = readingSensitivity(model, params, limits, code, { emissivity: 0, reflected: 0, distanceFraction: 0, humidity: 0 });
    expect(none.low).toBe(none.value);
    expect(none.high).toBe(none.value);
  });

  it('con varios píxeles (un punto de 3×3) trabaja sobre el promedio, que es lo que la medición muestra', () => {
    const codes = [code - 300, code, code + 500];
    const block = readingSensitivity(model, params, limits, codes);
    const convert = makeConverter(model, params);
    expect(block.value).toBeCloseTo((convert(codes[0]) + convert(codes[1]) + convert(codes[2])) / 3, 9);
  });

  it('la tolerancia por defecto: ε ±0,05 · reflejada ±5 °C · distancia ±25 % · humedad ±20 puntos', () => {
    expect(DEFAULT_TOLERANCE).toEqual({ emissivity: 0.05, reflected: 5, distanceFraction: 0.25, humidity: 20 });
  });
});

describe('qué tan bien resuelve la cámara el objeto en el píxel medido', () => {
  // 60×40 con cielo a −40 °C
  const W = 60;
  const H = 40;
  const scene = () => new Float32Array(W * H).fill(-40);
  const fill = (t: Float32Array, x0: number, y0: number, w: number, h: number, value: number) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) t[y * W + x] = value;
  };
  const temps = scene();
  fill(temps, 3, 3, 14, 14, -15); // halo de píxeles mezclados alrededor del bloque
  fill(temps, 4, 4, 12, 12, 10); // bloque de 12×12 a 10 °C
  fill(temps, 25, 5, 30, 1, 10); // conductor de 1 píxel
  fill(temps, 25, 12, 30, 3, 10); // barra de 3 píxeles
  fill(temps, 25, 22, 30, 4, 10); // barra de 4 píxeles
  const at = (x: number, y: number) => pixelIssue(temps, W, H, x, y);

  it('en el interior de un objeto amplio no hay nada que advertir', () => {
    expect(at(10, 10)).toBeNull();
  });

  it('en un píxel lleno del borde o de la esquina de un objeto amplio tampoco', () => {
    expect(at(4, 10)).toBeNull();
    expect(at(4, 4)).toBeNull();
  });

  it('un píxel mezclado del borde, que marca a medio camino entre objeto y cielo, se advierte', () => {
    expect(at(3, 10)).toEqual({ kind: 'edge' });
  });

  it('sobre un conductor de un píxel avisa su ancho', () => {
    expect(at(40, 5)).toEqual({ kind: 'narrow', width: 1 });
  });

  it('tres píxeles de ancho todavía no alcanzan; cuatro sí', () => {
    expect(at(40, 13)).toEqual({ kind: 'narrow', width: 3 });
    expect(at(40, 23)).toBeNull();
    expect(MIN_RESOLVED_WIDTH).toBe(4);
  });

  it('el cielo se mide sin advertencia, lejos o al lado de un objeto', () => {
    expect(at(22, 30)).toBeNull();
    expect(at(40, 4)).toBeNull();
  });

  it('una línea diagonal de un píxel también es angosta', () => {
    const d = scene();
    for (let i = 5; i < 35; i++) d[i * W + i] = 10;
    expect(pixelIssue(d, W, H, 20, 20)).toEqual({ kind: 'narrow', width: 1 });
  });

  it('un punto caliente de 2×2 sobre un equipo, sin cielo: la lectura queda corta', () => {
    const t = new Float32Array(W * H).fill(20);
    fill(t, 30, 20, 2, 2, 60);
    expect(pixelIssue(t, W, H, 30, 20)).toEqual({ kind: 'narrow', width: 2 });
    // el cuerpo del equipo, al lado del punto caliente, se mide sin advertencia
    expect(pixelIssue(t, W, H, 28, 20)).toBeNull();
  });

  it('con poco contraste alrededor (un equipo tibio sobre un suelo parecido) no hay advertencia', () => {
    const t = new Float32Array(W * H).fill(15);
    fill(t, 30, 20, 2, 2, 20);
    expect(pixelIssue(t, W, H, 30, 20)).toBeNull();
  });

  it('un gradiente suave, como el cielo hacia el horizonte, no se confunde con un borde', () => {
    const t = Float32Array.from({ length: W * H }, (_, i) => -30 + Math.floor(i / W) * 0.4);
    expect(pixelIssue(t, W, H, 30, 20)).toBeNull();
  });
});
