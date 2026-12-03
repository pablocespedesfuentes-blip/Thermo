import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { criterionFromCustom, loadCorrectedDelta, classifyDelta } from '../src/core/analysis';
import { fusionPlacement } from '../src/core/files';
import { jpegSize, parseSegments } from '../src/core/jpeg';
import { applyFloor, buildTemperatureLut, makeConverter, solveEmissivity, type MeasureParams, type RadiometricModel } from '../src/core/radiometry';
import { objectProfile } from '../src/core/render';
import { objectMask, objectStats, shapeStats } from '../src/core/roi';
import { buildKml } from '../src/export/kml';
import { buildXlsx } from '../src/export/xlsx';
import { buildJpeg } from './helpers/synth';

describe('áreas sin cielo', () => {
  // 10×4: fila superior de objeto a 12–13 °C, el resto cielo a −40 °C
  const W = 10;
  const H = 4;
  const temps = Float32Array.from({ length: W * H }, (_, i) => (i < W ? 12 + (i % 2) : -40));

  it('objectProfile entrega el umbral que separa el objeto del fondo', () => {
    const p = objectProfile(temps)!;
    expect(p.hasBackground).toBe(true);
    expect(p.cutoff).toBeGreaterThan(-40);
    expect(p.cutoff).toBeLessThan(12);
  });

  it('sin fondo separado no hay umbral', () => {
    const flat = Float32Array.from({ length: 100 }, (_, i) => 20 + i / 10);
    expect(objectProfile(flat)!.cutoff).toBe(-Infinity);
  });

  it('shapeStats con filtro solo cuenta los píxeles aceptados', () => {
    const cutoff = objectProfile(temps)!.cutoff;
    const all = shapeStats(temps, W, H, { type: 'rect', x: 0, y: 0, w: W, h: H })!;
    const object = shapeStats(temps, W, H, { type: 'rect', x: 0, y: 0, w: W, h: H }, (i) => temps[i] >= cutoff)!;
    expect(all.count).toBe(40);
    expect(all.min).toBe(-40);
    expect(object.count).toBe(10);
    expect(object.min).toBe(12);
    expect(object.mean).toBe(12.5);
  });

  it('si el filtro descarta todo, no hay medición', () => {
    expect(shapeStats(temps, W, H, { type: 'rect', x: 0, y: 1, w: W, h: 3 }, (i) => temps[i] > 0)).toBeNull();
  });
});

describe('áreas sin cielo: los bordes mezclados no entran en el promedio ni en la mínima', () => {
  // 9×9 con cielo a −40 °C. Un bloque de 5×5 cuyo anillo exterior es mezcla de objeto y cielo (−10 °C)
  // y cuyo interior de 3×3 está a 10 °C. La fila inferior es un conductor de 1 píxel a 50 °C.
  const W = 9;
  const H = 9;
  const temps = new Float32Array(W * H).fill(-40);
  for (let y = 1; y <= 5; y++) for (let x = 2; x <= 6; x++) temps[y * W + x] = x === 2 || x === 6 || y === 1 || y === 5 ? -10 : 10;
  for (let x = 0; x < W; x++) temps[8 * W + x] = 50;
  const mask = objectMask(temps, W, H, -20);
  const whole = { type: 'rect', x: 0, y: 0, w: W, h: H } as const;

  it('la máscara distingue fondo, borde e interior', () => {
    expect(mask[0]).toBe(0);
    expect(mask[1 * W + 2]).toBe(1);
    expect(mask[3 * W + 2]).toBe(1);
    expect(mask[3 * W + 4]).toBe(2);
    expect(mask[2 * W + 3]).toBe(2);
    expect(Array.from(mask).filter((v) => v === 2).length).toBe(9);
  });

  it('el borde de la imagen no cuenta como cielo', () => {
    const solid = new Float32Array(9).fill(20);
    expect(Array.from(objectMask(solid, 3, 3, 0))).toEqual([2, 2, 2, 2, 2, 2, 2, 2, 2]);
  });

  it('un conductor de un píxel queda completo como borde', () => {
    for (let x = 0; x < W; x++) expect(mask[8 * W + x]).toBe(1);
  });

  it('promedio y mínima salen del interior; la máxima considera también los bordes', () => {
    const s = objectStats(temps, W, H, whole, mask)!;
    expect(s.min).toBe(10);
    expect(s.mean).toBe(10);
    expect(s.count).toBe(9);
    expect(s.max).toBe(50);
    expect(s.maxAt.y).toBe(8);
  });

  it('si la forma solo contiene una estructura delgada, usa sus píxeles de borde', () => {
    const s = objectStats(temps, W, H, { type: 'rect', x: 0, y: 8, w: W, h: 1 }, mask)!;
    expect(s.count).toBe(9);
    expect(s.min).toBe(50);
    expect(s.mean).toBe(50);
  });

  it('una forma que solo ve cielo no entrega medición', () => {
    expect(objectStats(temps, W, H, { type: 'rect', x: 0, y: 6, w: W, h: 2 }, mask)).toBeNull();
  });
});

describe('corrección por carga', () => {
  it('a media carga, un ΔT de 10 °C equivale a 40 °C a plena carga (exponente 2)', () => {
    expect(loadCorrectedDelta(10, 50, 2)).toBeCloseTo(40, 9);
  });

  it('usa el exponente indicado', () => {
    expect(loadCorrectedDelta(10, 50, 1.6)).toBeCloseTo(10 * 2 ** 1.6, 9);
  });

  it('a plena carga no cambia nada', () => {
    expect(loadCorrectedDelta(7.5, 100, 2)).toBe(7.5);
  });

  it('sin carga informada, o con un valor inválido, devuelve el ΔT medido', () => {
    expect(loadCorrectedDelta(7.5, null, 2)).toBe(7.5);
    expect(loadCorrectedDelta(7.5, 0, 2)).toBe(7.5);
    expect(loadCorrectedDelta(7.5, NaN, 2)).toBe(7.5);
  });

  it('una diferencia negativa no se amplifica', () => {
    expect(loadCorrectedDelta(-3, 50, 2)).toBe(-3);
  });
});

describe('criterio propio', () => {
  const custom = {
    name: 'Estándar interno',
    normalBelow: 5,
    levels: [
      { label: 'Atención', upTo: 10, action: 'Programar revisión.' },
      { label: 'Crítico', upTo: null, action: 'Intervenir.' },
    ],
  };

  it('se convierte en un criterio utilizable, con el último nivel sin tope', () => {
    const c = criterionFromCustom(custom);
    expect(c.id).toBe('custom');
    expect(c.levels[1].upTo).toBe(Infinity);
    expect(classifyDelta(4, c).severity).toBe(0);
    expect(classifyDelta(8, c).label).toBe('Atención');
    expect(classifyDelta(300, c).label).toBe('Crítico');
  });

  it('ordena los niveles por su tope aunque se ingresen desordenados', () => {
    const c = criterionFromCustom({ ...custom, levels: [custom.levels[1], custom.levels[0]] });
    expect(c.levels.map((l) => l.label)).toEqual(['Atención', 'Crítico']);
  });
});

describe('emisividad a partir de una temperatura conocida', () => {
  const model: RadiometricModel = { grid: null, humidityVersion: 0, reflectionTerm: false, ambientParam: false, emissivityTable: false };
  const params: MeasureParams = { emissivity: 0.95, distance: 5, humidity: 50, reflected: 20, ambient: 20 };
  const code = Math.round((60 + 273.15) * 16); // aparente 60 °C

  it('makeConverter da, código a código, lo mismo que la tabla completa', () => {
    const lut = buildTemperatureLut(model, params);
    const convert = makeConverter(model, params);
    for (const c of [0, 4000, code, 9000, 16383]) expect(convert(c)).toBe(lut[c]);
  });

  it('encuentra la emisividad que hace que la medición marque la temperatura conocida', () => {
    const truth = makeConverter(model, { ...params, emissivity: 0.62 })(code);
    const solved = solveEmissivity(model, params, code, truth)!;
    expect(solved).toBeCloseTo(0.62, 2);
  });

  it('funciona también con objetos más fríos que el entorno', () => {
    const cold = Math.round((5 + 273.15) * 16);
    const truth = makeConverter(model, { ...params, emissivity: 0.8 })(cold);
    expect(solveEmissivity(model, params, cold, truth)!).toBeCloseTo(0.8, 2);
  });

  it('devuelve null si ninguna emisividad entre 0,10 y 1,00 da esa temperatura', () => {
    expect(solveEmissivity(model, params, code, 20)).toBeNull(); // bajo la temperatura aparente
    expect(solveEmissivity(model, params, code, 900)).toBeNull();
  });
});

describe('applyFloor (recorte de temperaturas bajas)', () => {
  it('sube al piso los valores que quedan por debajo y deja el resto', () => {
    const out = applyFloor(Float32Array.of(-45, -20, -19.5, 30, NaN), -20);
    expect(Array.from(out.subarray(0, 4))).toEqual([-20, -20, -19.5, 30]);
    expect(Number.isNaN(out[4])).toBe(true);
  });
});

describe('tamaño de un JPEG y ubicación inicial de la foto visible', () => {
  it('lee ancho y alto desde el marcador SOF', () => {
    const sof = Uint8Array.of(8, 0x05, 0xdc, 0x07, 0xd0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1); // 1500 de alto, 2000 de ancho
    expect(jpegSize(parseSegments(buildJpeg([{ marker: 0xc0, payload: sof }])))).toEqual({ width: 2000, height: 1500 });
  });

  it('sin marcador SOF no hay tamaño', () => {
    expect(jpegSize(parseSegments(buildJpeg([])))).toBeNull();
  });

  it('con las focales equivalentes, escala la foto para que cubra el mismo ángulo que la térmica', () => {
    // térmica 640×512 a 40 mm eq.; visible 4000×3000 a 24 mm eq.
    const p = fusionPlacement({ width: 640, height: 512, focal35: 40 }, { width: 4000, height: 3000, focal35: 24 });
    const expected = (40 * Math.hypot(640, 512)) / (24 * Math.hypot(4000, 3000));
    expect(p.scale).toBeCloseTo(expected, 9);
    // centrada sobre la térmica
    expect(p.dx + (4000 * p.scale) / 2).toBeCloseTo(320, 6);
    expect(p.dy + (3000 * p.scale) / 2).toBeCloseTo(256, 6);
  });

  it('sin focales, ajusta la foto para que cubra la térmica completa', () => {
    const p = fusionPlacement({ width: 640, height: 512 }, { width: 2000, height: 1500 });
    expect(p.scale).toBeCloseTo(512 / 1500, 9);
    expect(p.dy).toBeCloseTo(0, 6);
    expect(p.dx).toBeLessThan(0);
  });
});

describe('buildXlsx', () => {
  const files = unzipSync(
    buildXlsx([
      { name: 'Resumen', rows: [['Imagen', 'Máxima (°C)'], ['DJI_0001_T.JPG', 45.5], ['a<b> & "c"', null]] },
      { name: 'Mediciones', rows: [['Medición'], ['P1']] },
    ]),
  );
  const text = (name: string) => strFromU8(files[name]);

  it('contiene las partes obligatorias de un libro Excel', () => {
    for (const name of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) {
      expect(Object.keys(files)).toContain(name);
    }
  });

  it('nombra las hojas en el orden dado', () => {
    const wb = text('xl/workbook.xml');
    expect(wb.indexOf('name="Resumen"')).toBeGreaterThan(0);
    expect(wb.indexOf('name="Mediciones"')).toBeGreaterThan(wb.indexOf('name="Resumen"'));
  });

  it('escribe los números como números y los textos como texto, escapados', () => {
    const sheet = text('xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="B2"><v>45.5</v></c>');
    expect(sheet).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">DJI_0001_T.JPG</t></is></c>');
    expect(sheet).toContain('a&lt;b&gt; &amp; "c"');
  });

  it('marca la primera fila como encabezado (estilo en negrita)', () => {
    expect(text('xl/worksheets/sheet1.xml')).toContain('<c r="A1" t="inlineStr" s="1">');
  });

  it('las celdas vacías no se escriben', () => {
    expect(text('xl/worksheets/sheet1.xml')).not.toContain('r="B3"');
  });

  it('limpia los nombres de hoja que Excel no acepta', () => {
    const wb = strFromU8(unzipSync(buildXlsx([{ name: 'Mediciones: [zona/1] con un nombre demasiado largo', rows: [['x']] }]))['xl/workbook.xml']);
    const name = wb.match(/<sheet name="([^"]*)"/)![1];
    expect(name.length).toBeLessThanOrEqual(31);
    expect(name).not.toMatch(/[:\\/?*[\]]/);
  });
});

describe('buildKml', () => {
  const kml = buildKml('Inspección <línea 66 kV>', [
    { name: 'DJI_0001_T.JPG', latitude: -34.170094, longitude: -70.741667, altitude: 612.4, description: 'Máxima 45,5 °C & ΔT +33' },
    { name: 'DJI_0002_T.JPG', latitude: -34.17, longitude: -70.74 },
  ]);

  it('escribe las coordenadas en el orden longitud, latitud, altitud', () => {
    expect(kml).toContain('<coordinates>-70.741667,-34.170094,612.4</coordinates>');
    expect(kml).toContain('<coordinates>-70.74,-34.17,0</coordinates>');
  });

  it('escapa nombres y descripciones', () => {
    expect(kml).toContain('Inspección &lt;línea 66 kV&gt;');
    expect(kml).toContain('Máxima 45,5 °C &amp; ΔT +33');
  });

  it('es un documento KML con un marcador por imagen', () => {
    expect(kml.startsWith('<?xml')).toBe(true);
    expect(kml.match(/<Placemark>/g)).toHaveLength(2);
    expect(kml.trim().endsWith('</kml>')).toBe(true);
  });
});
