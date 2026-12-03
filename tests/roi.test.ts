import { describe, expect, it } from 'vitest';
import { dragHandle, hitTest, lineProfile, moveShape, shapeBounds, shapeHandles, shapePixelCount, shapeStats, type Shape } from '../src/core/roi';

// Imagen 6×4 cuyo valor es 10·fila + columna: cada píxel es identificable.
const W = 6;
const H = 4;
const img = Float32Array.from({ length: W * H }, (_, i) => 10 * Math.floor(i / W) + (i % W));

describe('shapeStats: punto', () => {
  it('lee el píxel que contiene la coordenada', () => {
    const s = shapeStats(img, W, H, { type: 'spot', x: 2.7, y: 1.2, radius: 0 })!;
    expect(s.count).toBe(1);
    expect(s.mean).toBe(12);
    expect(s.maxAt).toEqual({ x: 2, y: 1 });
  });

  it('con radio 1 promedia la ventana de 3×3 centrada en el píxel', () => {
    const s = shapeStats(img, W, H, { type: 'spot', x: 2.5, y: 1.5, radius: 1 })!;
    expect(s.count).toBe(9);
    expect(s.mean).toBe(12);
    expect(s.min).toBe(1);
    expect(s.max).toBe(23);
  });

  it('recorta la ventana en el borde de la imagen', () => {
    const s = shapeStats(img, W, H, { type: 'spot', x: 0.5, y: 0.5, radius: 1 })!;
    expect(s.count).toBe(4);
  });

  it('fuera de la imagen no hay medición', () => {
    expect(shapeStats(img, W, H, { type: 'spot', x: -3, y: 9, radius: 0 })).toBeNull();
  });
});

describe('shapeStats: rectángulo', () => {
  it('incluye los píxeles cuyo centro cae dentro', () => {
    const s = shapeStats(img, W, H, { type: 'rect', x: 1, y: 1, w: 3, h: 2 })!;
    expect(s.count).toBe(6); // columnas 1–3, filas 1–2
    expect(s.min).toBe(11);
    expect(s.max).toBe(23);
    expect(s.mean).toBe(17);
    expect(s.minAt).toEqual({ x: 1, y: 1 });
    expect(s.maxAt).toEqual({ x: 3, y: 2 });
  });

  it('acepta rectángulos dibujados hacia atrás (ancho o alto negativos)', () => {
    const a = shapeStats(img, W, H, { type: 'rect', x: 4, y: 3, w: -3, h: -2 })!;
    const b = shapeStats(img, W, H, { type: 'rect', x: 1, y: 1, w: 3, h: 2 })!;
    expect(a).toEqual(b);
  });

  it('calcula la desviación estándar poblacional', () => {
    const s = shapeStats(Float32Array.of(2, 4, 4, 4, 5, 5, 7, 9), 8, 1, { type: 'rect', x: 0, y: 0, w: 8, h: 1 })!;
    expect(s.std).toBeCloseTo(2, 9);
  });

  it('ignora los píxeles sin dato', () => {
    const s = shapeStats(Float32Array.of(1, NaN, 3), 3, 1, { type: 'rect', x: 0, y: 0, w: 3, h: 1 })!;
    expect(s.count).toBe(2);
    expect(s.mean).toBe(2);
  });
});

describe('shapeStats: elipse y polígono', () => {
  it('la elipse incluye solo los centros dentro de su contorno', () => {
    // círculo de radio 1 centrado en el centro del píxel (2,1): solo ese píxel y sus 4 vecinos directos
    const s = shapeStats(img, W, H, { type: 'ellipse', cx: 2.5, cy: 1.5, rx: 1, ry: 1 })!;
    expect(s.count).toBe(5);
    expect(s.mean).toBe(12);
  });

  it('el polígono usa la regla par-impar sobre los centros de píxel', () => {
    // triángulo rectángulo con vértices (0,0), (4,0), (0,4)
    const tri: Shape = { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }] };
    // centros (i+0,5, j+0,5) con i + j + 1 < 4: fila 0 → 3, fila 1 → 2, fila 2 → 1
    expect(shapePixelCount(tri, W, H)).toBe(6);
  });

  it('un polígono con menos de tres vértices no mide nada', () => {
    expect(shapeStats(img, W, H, { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 3, y: 3 }] })).toBeNull();
  });
});

describe('shapeStats: línea', () => {
  it('recorre los píxeles entre los dos extremos', () => {
    const s = shapeStats(img, W, H, { type: 'line', x1: 0.5, y1: 2.5, x2: 5.5, y2: 2.5 })!;
    expect(s.count).toBe(6);
    expect(s.min).toBe(20);
    expect(s.max).toBe(25);
    expect(s.maxAt).toEqual({ x: 5, y: 2 });
  });

  it('una diagonal pasa por un píxel por paso', () => {
    const s = shapeStats(img, W, H, { type: 'line', x1: 0.5, y1: 0.5, x2: 3.5, y2: 3.5 })!;
    expect(s.count).toBe(4);
    expect(s.max).toBe(33);
  });
});

describe('lineProfile', () => {
  it('entrega la temperatura a lo largo de la línea con su distancia en píxeles', () => {
    const p = lineProfile(img, W, H, { type: 'line', x1: 0.5, y1: 1.5, x2: 5.5, y2: 1.5 });
    expect(p.distance[0]).toBe(0);
    expect(p.distance[p.distance.length - 1]).toBeCloseTo(5, 6);
    expect(p.temp[0]).toBeCloseTo(10, 6);
    expect(p.temp[p.temp.length - 1]).toBeCloseTo(15, 6);
  });

  it('interpola entre píxeles vecinos', () => {
    const p = lineProfile(Float32Array.of(0, 10), 2, 1, { type: 'line', x1: 0.5, y1: 0.5, x2: 1.5, y2: 0.5 }, 3);
    expect(Array.from(p.temp)).toEqual([0, 5, 10]);
  });
});

describe('geometría para la interfaz', () => {
  it('shapeBounds da el rectángulo que contiene la forma', () => {
    expect(shapeBounds({ type: 'ellipse', cx: 10, cy: 20, rx: 4, ry: 2 })).toEqual({ x: 6, y: 18, w: 8, h: 4 });
    expect(shapeBounds({ type: 'line', x1: 5, y1: 9, x2: 1, y2: 2 })).toEqual({ x: 1, y: 2, w: 4, h: 7 });
  });

  it('moveShape desplaza todas las coordenadas', () => {
    expect(moveShape({ type: 'rect', x: 1, y: 2, w: 3, h: 4 }, 10, -1)).toEqual({ type: 'rect', x: 11, y: 1, w: 3, h: 4 });
    expect(moveShape({ type: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 2 }] }, 2, 3)).toEqual({
      type: 'polygon',
      points: [{ x: 2, y: 3 }, { x: 3, y: 4 }, { x: 2, y: 5 }],
    });
  });

  it('hitTest: una línea se selecciona cerca de su trazo, no lejos', () => {
    const line: Shape = { type: 'line', x1: 0, y1: 0, x2: 10, y2: 0 };
    expect(hitTest(line, 5, 1, 2)).toBe(true);
    expect(hitTest(line, 5, 4, 2)).toBe(false);
    expect(hitTest(line, 14, 0, 2)).toBe(false);
  });

  it('hitTest: un rectángulo se selecciona en su interior y en su borde', () => {
    const rect: Shape = { type: 'rect', x: 10, y: 10, w: 20, h: 10 };
    expect(hitTest(rect, 20, 15, 2)).toBe(true);
    expect(hitTest(rect, 31, 15, 2)).toBe(true);
    expect(hitTest(rect, 35, 15, 2)).toBe(false);
  });

  it('hitTest: un punto se selecciona dentro de la tolerancia', () => {
    expect(hitTest({ type: 'spot', x: 5, y: 5, radius: 0 }, 6, 6, 3)).toBe(true);
    expect(hitTest({ type: 'spot', x: 5, y: 5, radius: 0 }, 12, 5, 3)).toBe(false);
  });

  it('arrastrar una esquina del rectángulo lo redimensiona dejando fija la opuesta', () => {
    const rect: Shape = { type: 'rect', x: 10, y: 10, w: 20, h: 10 };
    const handles = shapeHandles(rect);
    expect(handles).toHaveLength(4);
    // manija 2 = esquina inferior derecha (30, 20)
    expect(handles[2]).toEqual({ x: 30, y: 20 });
    expect(dragHandle(rect, 2, 40, 30)).toEqual({ type: 'rect', x: 10, y: 10, w: 30, h: 20 });
  });

  it('arrastrar un extremo de la línea mueve solo ese extremo', () => {
    const line: Shape = { type: 'line', x1: 0, y1: 0, x2: 10, y2: 0 };
    expect(dragHandle(line, 1, 12, 5)).toEqual({ type: 'line', x1: 0, y1: 0, x2: 12, y2: 5 });
  });

  it('arrastrar un vértice del polígono mueve solo ese vértice', () => {
    const poly: Shape = { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }] };
    expect(dragHandle(poly, 1, 6, 1)).toEqual({ type: 'polygon', points: [{ x: 0, y: 0 }, { x: 6, y: 1 }, { x: 0, y: 4 }] });
  });

  it('arrastrar una manija de la elipse cambia su radio en ese eje', () => {
    const e: Shape = { type: 'ellipse', cx: 10, cy: 10, rx: 4, ry: 2 };
    // manijas: derecha, abajo, izquierda, arriba
    expect(shapeHandles(e)[0]).toEqual({ x: 14, y: 10 });
    expect(dragHandle(e, 0, 18, 10)).toEqual({ type: 'ellipse', cx: 10, cy: 10, rx: 8, ry: 2 });
    expect(dragHandle(e, 1, 10, 15)).toEqual({ type: 'ellipse', cx: 10, cy: 10, rx: 4, ry: 5 });
  });
});
