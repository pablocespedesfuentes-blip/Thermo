import { describe, expect, it } from 'vitest';
import { bestOffset, edgeMap, shrink } from '../src/core/register';

/** Generador de números repetible. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Escena de bloques de distinto brillo, con bordes en todas direcciones. */
function scene(width: number, height: number, seed: number): Float32Array {
  const rand = prng(seed);
  const out = new Float32Array(width * height).fill(50);
  for (let k = 0; k < 40; k++) {
    const x0 = Math.floor(rand() * width);
    const y0 = Math.floor(rand() * height);
    const w = 4 + Math.floor(rand() * 30);
    const h = 4 + Math.floor(rand() * 30);
    const value = rand() * 255;
    for (let y = y0; y < Math.min(height, y0 + h); y++) for (let x = x0; x < Math.min(width, x0 + w); x++) out[y * width + x] = value;
  }
  return out;
}

function crop(data: Float32Array, width: number, x0: number, y0: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = data[(y0 + y) * width + x0 + x];
  return out;
}

describe('mapa de bordes', () => {
  it('una imagen pareja no tiene bordes', () => {
    const e = edgeMap(new Float32Array(100).fill(7), 10, 10);
    expect(Array.from(e).every((v) => v === 0)).toBe(true);
  });

  it('marca el borde entre dos zonas y queda con media cero', () => {
    const img = Float32Array.from({ length: 200 }, (_, i) => (i % 20 < 10 ? 0 : 100));
    const e = edgeMap(img, 20, 10);
    expect(e[5 * 20 + 9]).toBeGreaterThan(e[5 * 20 + 3]);
    expect(Math.abs(e.reduce((a, b) => a + b, 0))).toBeLessThan(1e-3);
  });

  it('no depende de si lo caliente es claro u oscuro: importa dónde está el borde', () => {
    const img = scene(60, 40, 5);
    const inverted = img.map((v) => 300 - 2 * v);
    const a = edgeMap(img, 60, 40);
    const b = edgeMap(inverted, 60, 40);
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    expect(dot / Math.sqrt(na * nb)).toBeGreaterThan(0.95);
  });

  it('ignora los píxeles sin dato', () => {
    const img = new Float32Array(100).fill(5);
    img[55] = NaN;
    expect(Array.from(edgeMap(img, 10, 10)).every((v) => Number.isFinite(v))).toBe(true);
  });
});

describe('shrink', () => {
  it('promedia bloques y descarta el resto que no completa uno', () => {
    const img = Float32Array.from({ length: 6 * 5 }, (_, i) => i % 6);
    const s = shrink(img, 6, 5, 2);
    expect([s.width, s.height]).toEqual([3, 2]);
    expect(Array.from(s.data)).toEqual([0.5, 2.5, 4.5, 0.5, 2.5, 4.5]);
  });
});

describe('bestOffset: dónde calza una imagen dentro de otra', () => {
  const W = 220;
  const H = 170;
  const visible = scene(W, H, 11);
  const searchEdges = edgeMap(visible, W, H);

  it('encuentra el recorte aunque la otra cámara vea los brillos al revés', () => {
    // la "térmica" es un recorte de 120×90 en (37, 29), con otra escala de valores
    const thermal = crop(visible, W, 37, 29, 120, 90).map((v) => 80 - v * 0.2);
    const m = bestOffset(edgeMap(thermal, 120, 90), 120, 90, searchEdges, W, H, 40, 30, 8);
    expect([m.dx, m.dy]).toEqual([-3, -1]);
    expect(m.score).toBeGreaterThan(0.8);
  });

  it('si ya está en su lugar, el desplazamiento es cero', () => {
    const thermal = crop(visible, W, 50, 40, 120, 90);
    const m = bestOffset(edgeMap(thermal, 120, 90), 120, 90, searchEdges, W, H, 50, 40, 6);
    expect([m.dx, m.dy]).toEqual([0, 0]);
    expect(m.score).toBeGreaterThan(0.95);
  });

  it('con una imagen que no tiene nada que ver, la coincidencia es baja', () => {
    const other = edgeMap(scene(120, 90, 99), 120, 90);
    const m = bestOffset(other, 120, 90, searchEdges, W, H, 50, 40, 8);
    expect(m.score).toBeLessThan(0.3);
  });

  it('no busca fuera de la imagen', () => {
    const thermal = crop(visible, W, 0, 0, 120, 90);
    const m = bestOffset(edgeMap(thermal, 120, 90), 120, 90, searchEdges, W, H, 2, 2, 8);
    expect([m.dx, m.dy]).toEqual([-2, -2]);
  });

  it('una imagen sin bordes no calza con nada', () => {
    const flat = edgeMap(new Float32Array(120 * 90).fill(3), 120, 90);
    expect(bestOffset(flat, 120, 90, searchEdges, W, H, 50, 40, 4).score).toBe(0);
  });
});
