import { describe, expect, it } from 'vitest';
import { PALETTES, buildPaletteLut, paletteById } from '../src/core/palettes';
import { autoRange, objectProfile, renderRgba, type RenderOptions } from '../src/core/render';

const rgba = (lut: Uint32Array, i: number) => [lut[i] & 0xff, (lut[i] >> 8) & 0xff, (lut[i] >> 16) & 0xff, lut[i] >>> 24];

describe('paletas', () => {
  it('hay al menos doce paletas, con identificadores únicos', () => {
    expect(PALETTES.length).toBeGreaterThanOrEqual(12);
    expect(new Set(PALETTES.map((p) => p.id)).size).toBe(PALETTES.length);
  });

  it('cada paleta genera 256 colores opacos', () => {
    for (const p of PALETTES) {
      const lut = buildPaletteLut(p);
      expect(lut).toHaveLength(256);
      for (let i = 0; i < 256; i++) expect(lut[i] >>> 24).toBe(255);
    }
  });

  it('blanco caliente va de negro a blanco', () => {
    const lut = buildPaletteLut(paletteById('white-hot'));
    expect(rgba(lut, 0)).toEqual([0, 0, 0, 255]);
    expect(rgba(lut, 255)).toEqual([255, 255, 255, 255]);
    expect(rgba(lut, 128)[0]).toBe(128);
  });

  it('invertir una paleta la recorre al revés', () => {
    const p = paletteById('iron');
    const normal = buildPaletteLut(p);
    const inverted = buildPaletteLut(p, true);
    for (let i = 0; i < 256; i++) expect(inverted[i]).toBe(normal[255 - i]);
  });

  it('un identificador desconocido devuelve la primera paleta', () => {
    expect(paletteById('no-existe')).toBe(PALETTES[0]);
  });
});

describe('renderRgba', () => {
  const lut = buildPaletteLut(paletteById('white-hot'));
  const opts = (o: Partial<RenderOptions> = {}): RenderOptions => ({ min: 0, max: 100, lut, ...o });
  const px = (out: Uint8ClampedArray, i: number) => Array.from(out.subarray(i * 4, i * 4 + 4));

  it('mapea el mínimo al primer color y el máximo al último', () => {
    const out = renderRgba(Float32Array.of(0, 100, 50), opts());
    expect(px(out, 0)).toEqual([0, 0, 0, 255]);
    expect(px(out, 1)).toEqual([255, 255, 255, 255]);
    expect(px(out, 2)[0]).toBeGreaterThan(120);
    expect(px(out, 2)[0]).toBeLessThan(135);
  });

  it('satura los valores fuera de la escala', () => {
    const out = renderRgba(Float32Array.of(-50, 500), opts());
    expect(px(out, 0)).toEqual([0, 0, 0, 255]);
    expect(px(out, 1)).toEqual([255, 255, 255, 255]);
  });

  it('pinta los píxeles sin dato (NaN) con el primer color', () => {
    expect(px(renderRgba(Float32Array.of(NaN), opts()), 0)).toEqual([0, 0, 0, 255]);
  });

  it('no falla si mínimo y máximo coinciden', () => {
    const out = renderRgba(Float32Array.of(20, 20), opts({ min: 20, max: 20 }));
    expect(px(out, 0)[3]).toBe(255);
  });

  it('isoterma "sobre": deja en gris lo que está bajo el umbral y en color lo que lo supera', () => {
    const color = buildPaletteLut(paletteById('iron'));
    const out = renderRgba(Float32Array.of(20, 80), opts({ lut: color, isotherm: { mode: 'above', low: 60, high: 60, style: 'gray-rest' } }));
    const cold = px(out, 0);
    expect(cold[0]).toBe(cold[1]);
    expect(cold[1]).toBe(cold[2]);
    const hot = px(out, 1);
    expect(hot[0] === hot[1] && hot[1] === hot[2]).toBe(false);
  });

  it('isoterma "entre" con color sólido: pinta solo el intervalo', () => {
    const out = renderRgba(
      Float32Array.of(10, 50, 90),
      opts({ isotherm: { mode: 'between', low: 40, high: 60, style: 'solid', color: [255, 0, 0] } }),
    );
    expect(px(out, 1)).toEqual([255, 0, 0, 255]);
    expect(px(out, 0)).not.toEqual([255, 0, 0, 255]);
    expect(px(out, 2)).not.toEqual([255, 0, 0, 255]);
  });

  it('isoterma "bajo": selecciona lo que está en el umbral o por debajo', () => {
    const out = renderRgba(
      Float32Array.of(10, 50),
      opts({ isotherm: { mode: 'below', low: 20, high: 20, style: 'solid', color: [0, 0, 255] } }),
    );
    expect(px(out, 0)).toEqual([0, 0, 255, 255]);
    expect(px(out, 1)).not.toEqual([0, 0, 255, 255]);
  });
});

describe('autoRange', () => {
  it('modo completo: mínimo y máximo de la imagen, ignorando NaN', () => {
    expect(autoRange(Float32Array.of(5, NaN, 42, 17), { mode: 'full' })).toEqual({ min: 5, max: 42 });
  });

  it('modo percentil: descarta los extremos', () => {
    const temps = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) temps[i] = i / 10; // 0 … 99,9
    temps[0] = -200;
    temps[999] = 900;
    const r = autoRange(temps, { mode: 'percentile', low: 1, high: 99 });
    expect(r.min).toBeGreaterThan(0);
    expect(r.min).toBeLessThan(2);
    expect(r.max).toBeGreaterThan(97);
    expect(r.max).toBeLessThan(100);
  });

  it('modo objeto: con cielo frío de fondo, la escala parte en los objetos y no en el cielo', () => {
    // 80 % cielo a −40 °C, 20 % estructura entre 8 y 14 °C
    const temps = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) temps[i] = i < 800 ? -40 + (i % 5) * 0.2 : 8 + ((i - 800) / 200) * 6;
    const r = autoRange(temps, { mode: 'object' });
    expect(r.min).toBeGreaterThan(5);
    expect(r.min).toBeLessThan(9);
    expect(r.max).toBeGreaterThan(13);
  });

  it('modo objeto: un punto caliente de pocos píxeles queda dentro de la escala', () => {
    // 80 % cielo, estructura a 10–14 °C y un conector de 3 píxeles a 60 °C
    const temps = new Float32Array(4000);
    for (let i = 0; i < 4000; i++) temps[i] = i < 3200 ? -40 : 10 + ((i - 3200) / 800) * 4;
    temps[3990] = 60;
    temps[3991] = 59;
    temps[3992] = 58;
    expect(autoRange(temps, { mode: 'object' }).max).toBe(60);
  });

  it('modo objeto: los píxeles de borde, mezcla de objeto y cielo, no arrastran el mínimo', () => {
    // estructura delgada: muchos píxeles a medio camino entre el cielo (−40) y el objeto (12 °C)
    const temps = new Float32Array(4000);
    for (let i = 0; i < 4000; i++) temps[i] = -40;
    for (let i = 0; i < 600; i++) temps[i] = 12 + (i % 7) * 0.3;
    for (let i = 600; i < 700; i++) temps[i] = -30 + ((i - 600) / 100) * 40; // bordes: −30 … 10
    const r = autoRange(temps, { mode: 'object' });
    expect(r.min).toBeGreaterThan(0);
    expect(r.min).toBeLessThan(12.5);
  });

  it('modo objeto: en una escena sin fondo frío separado se comporta como el percentil', () => {
    const temps = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) temps[i] = 20 + i / 100; // 20 … 30 continuo
    const r = autoRange(temps, { mode: 'object' });
    expect(r.min).toBeLessThan(21);
    expect(r.max).toBeGreaterThan(29);
  });

  it('una imagen sin datos válidos devuelve un rango por defecto', () => {
    expect(autoRange(Float32Array.of(NaN, NaN), { mode: 'full' })).toEqual({ min: 0, max: 1 });
  });

  it('si todos los valores son iguales abre el rango para que sea utilizable', () => {
    const r = autoRange(Float32Array.of(20, 20, 20), { mode: 'full' });
    expect(r.max).toBeGreaterThan(r.min);
  });
});

describe('objectProfile', () => {
  it('la temperatura típica del objeto ignora el cielo de fondo', () => {
    const temps = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) temps[i] = i < 800 ? -40 : 10 + ((i - 800) / 200) * 4; // objeto 10 … 14
    const p = objectProfile(temps)!;
    expect(p.hasBackground).toBe(true);
    expect(p.median).toBeGreaterThan(11.5);
    expect(p.median).toBeLessThan(12.5);
    expect(p.max).toBeCloseTo(13.98, 2);
  });

  it('sin fondo separado, la temperatura típica es la mediana de toda la imagen', () => {
    const temps = new Float32Array(1001);
    for (let i = 0; i <= 1000; i++) temps[i] = 20 + i / 100; // 20 … 30
    const p = objectProfile(temps)!;
    expect(p.hasBackground).toBe(false);
    expect(p.median).toBeGreaterThan(24.8);
    expect(p.median).toBeLessThan(25.2);
  });

  it('sin datos válidos devuelve null', () => {
    expect(objectProfile(Float32Array.of(NaN))).toBeNull();
  });
});
