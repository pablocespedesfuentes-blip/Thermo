import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { criterionFromCustom, customCriterionProblem, loadCorrectedDelta, loadCorrectionState, classifyDelta } from '../src/core/analysis';
import { fusionPlacement } from '../src/core/files';
import { jpegSize, parseSegments } from '../src/core/jpeg';
import { applyFloor, buildTemperatureLut, makeConverter, solveEmissivity, type MeasureParams, type RadiometricModel } from '../src/core/radiometry';
import { objectProfile, SKY_LIMIT } from '../src/core/render';
import { objectMask, objectStats, shapeStats } from '../src/core/roi';
import { buildKml } from '../src/export/kml';
import { buildXlsx } from '../src/export/xlsx';
import { xmlText } from '../src/export/xml';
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

  it('una forma puesta solo sobre el cielo mide el cielo (sirve para leer la temperatura reflejada)', () => {
    const s = objectStats(temps, W, H, { type: 'rect', x: 0, y: 6, w: W, h: 2 }, mask)!;
    expect(s.count).toBe(18);
    expect(s.mean).toBe(-40);
  });
});

describe('qué se considera cielo', () => {
  const W = 200;
  const H = 100;
  const scene = (fn: (x: number, y: number) => number) => Float32Array.from({ length: W * H }, (_, i) => fn(i % W, Math.floor(i / W)));

  it('una escena de dos temperaturas sin nada bajo −20 °C tiene fondo, pero no cielo', () => {
    // mitad suelo a 12 °C, mitad equipo a 20 °C: bien separados, pero ninguno es cielo
    const p = objectProfile(scene((x) => (x < 100 ? 12 + (x % 3) * 0.1 : 20 + (x % 3) * 0.1)))!;
    expect(p.hasBackground).toBe(true);
    expect(p.sky).toBe(false);
  });

  it('un fondo bajo el rango de la cámara (−20 °C) es cielo', () => {
    const p = objectProfile(scene((x, y) => (y < 70 ? -42 + y * 0.05 : 14 + (x % 5) * 0.2)))!;
    expect(p.sky).toBe(true);
    expect(p.cutoff).toBeGreaterThan(SKY_LIMIT);
    expect(p.cutoff).toBeLessThan(14);
    expect(p.median).toBeGreaterThan(13);
  });

  it('un conductor delgado contra un cielo con gradiente: la temperatura típica es la del conductor', () => {
    // cielo de −45 a −30 °C; conductor de 3 píxeles a 15 °C (0,3 % del cuadro) con bordes mezclados
    const p = objectProfile(
      scene((_x, y) => {
        if (y === 50) return 15;
        if (y === 49 || y === 51) return -8;
        return -45 + y * 0.15;
      }),
    )!;
    expect(p.sky).toBe(true);
    expect(p.hasBackground).toBe(true);
    // el corte deja fuera los bordes mezclados (−8 °C) y la típica es la del conductor
    expect(p.cutoff).toBeGreaterThan(-8);
    expect(p.cutoff).toBeLessThanOrEqual(0);
    expect(p.median).toBeCloseTo(15, 0);
    expect(p.max).toBe(15);
  });

  it('torre de celosía contra el cielo, como en una inspección real: el corte queda entre los píxeles mezclados y el objeto', () => {
    // 85 % de cielo saturado a −41 °C, su cola hasta −20 °C, un 5 % de píxeles mezclados de −20 a −6 °C
    // y solo un 4 % de objeto resuelto, entre 4 y 12 °C
    const p = objectProfile(
      scene((x, y) => {
        if (y < 85) return -41;
        if (y < 91) return -41 + ((y - 85) / 6) * 21;
        if (y < 96) return -20 + ((y - 91 + x / W) / 5) * 14;
        return 4 + (x / W) * 8;
      }),
      W,
      H,
    )!;
    expect(p.sky).toBe(true);
    expect(p.cutoff).toBeGreaterThan(-8);
    expect(p.cutoff).toBeLessThanOrEqual(0);
    expect(p.median).toBeGreaterThan(4);
    expect(p.median).toBeLessThan(12);
    // la escala de color sigue partiendo más abajo, para que las estructuras delgadas no desaparezcan
    expect(p.min).toBeLessThan(p.cutoff);
  });

  it('cielo que hacia el horizonte sube sobre −20 °C: esa franja también queda como cielo', () => {
    // un tercio del cuadro es cielo entre −20 y −9 °C; el objeto está entre 0 y 9 °C
    const p = objectProfile(
      scene((x, y) => {
        if (y < 30) return -41;
        if (y < 55) return -41 + ((y - 30) / 25) * 21;
        if (y < 90) return -20 + ((y - 55) / 35) * 11;
        return (x / W) * 9;
      }),
      W,
      H,
    )!;
    expect(p.sky).toBe(true);
    expect(p.cutoff).toBeGreaterThan(-9);
    expect(p.cutoff).toBeLessThanOrEqual(0);
    expect(p.median).toBeGreaterThan(0);
    expect(p.median).toBeLessThan(9);
    // la escala de color se concentra en el objeto: la franja del horizonte no se lleva la mitad de la paleta
    expect(p.min).toBeGreaterThan(-15);
    expect(p.min).toBeLessThan(p.cutoff);
  });

  it('un objeto frío y parejo contra el cielo no se parte en dos', () => {
    // objeto entre −12 y −2 °C: no hay cola de cielo que separar
    const p = objectProfile(scene((x, y) => (y < 70 ? -40 : -12 + (x / W) * 10)), W, H)!;
    expect(p.sky).toBe(true);
    expect(p.cutoff).toBeCloseTo(SKY_LIMIT, 1);
    expect(p.median).toBeGreaterThan(-9);
    expect(p.median).toBeLessThan(-5);
  });

  it('con el recorte a −20 °C activado el cielo se sigue reconociendo', () => {
    const p = objectProfile(scene((x, y) => (y < 70 ? -20 : 14 + (x % 5) * 0.2)))!;
    expect(p.sky).toBe(true);
    expect(p.cutoff).toBeGreaterThan(-20);
  });

  it('con cielo y además un equipo muy caliente, el suelo no se trata como cielo', () => {
    // 60 % cielo a −40, 39 % suelo a 15 °C, 1 % equipo a 90 °C
    const p = objectProfile(scene((x, y) => (y < 60 ? -40 : x < 5 && y > 80 ? 90 : 15 + (x % 4) * 0.1)), W, H)!;
    expect(p.sky).toBe(true);
    // el corte nunca sube de 0 °C por sí solo: el suelo a 15 °C sigue siendo objeto
    expect(p.cutoff).toBeLessThanOrEqual(0);
    expect(p.median).toBeCloseTo(15, 0);
  });

  it('un cuadro que es solo cielo no tiene objeto que separar', () => {
    const p = objectProfile(scene((_x, y) => -45 + y * 0.1))!;
    expect(p.hasBackground).toBe(false);
    expect(p.sky).toBe(false);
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

  it('sobre el 100 % de carga no se rebaja lo medido', () => {
    expect(loadCorrectedDelta(16, 120, 2)).toBe(16);
    expect(loadCorrectionState(120)).toBe('not-needed');
    expect(loadCorrectionState(100)).toBe('not-needed');
  });

  it('bajo el 40 % de carga no se extrapola', () => {
    expect(loadCorrectedDelta(1.2, 5, 2)).toBe(1.2);
    expect(loadCorrectedDelta(5, 39.9, 2)).toBe(5);
    expect(loadCorrectionState(5)).toBe('too-low');
  });

  it('entre 40 % y 100 % se aplica', () => {
    expect(loadCorrectionState(40)).toBe('applied');
    expect(loadCorrectionState(99)).toBe('applied');
    expect(loadCorrectedDelta(10, 40, 2)).toBeCloseTo(62.5, 9);
    expect(loadCorrectionState(null)).toBe('none');
    expect(loadCorrectionState(0)).toBe('none');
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

  it('un criterio con umbrales crecientes no tiene problemas', () => {
    expect(customCriterionProblem(custom)).toBeNull();
    expect(customCriterionProblem({ ...custom, levels: [{ label: 'A', upTo: 10, action: '' }, { label: 'B', upTo: 20, action: '' }, { label: 'C', upTo: null, action: '' }] })).toBeNull();
  });

  it('avisa si un umbral no supera al anterior', () => {
    expect(customCriterionProblem({ ...custom, normalBelow: 12 })).toMatch(/Atención/);
    expect(customCriterionProblem({ ...custom, levels: [{ label: 'A', upTo: 10, action: '' }, { label: 'B', upTo: 8, action: '' }, { label: 'C', upTo: null, action: '' }] })).toMatch(/B/);
  });

  it('avisa si «normal bajo» no es un número positivo', () => {
    expect(customCriterionProblem({ ...custom, normalBelow: 0 })).not.toBeNull();
    expect(customCriterionProblem({ ...custom, normalBelow: NaN })).not.toBeNull();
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

  it('con un punto de 3×3 o 5×5, ajusta el promedio del bloque, que es lo que muestra la medición', () => {
    const codes = [code - 400, code, code + 300, code + 900, code - 150];
    const meanAt = (emissivity: number) => {
      const convert = makeConverter(model, { ...params, emissivity });
      return codes.reduce((sum, c) => sum + convert(c), 0) / codes.length;
    };
    const target = meanAt(0.62);
    const solved = solveEmissivity(model, params, codes, target)!;
    expect(solved).toBeCloseTo(0.62, 3);
    expect(meanAt(solved)).toBeCloseTo(target, 2);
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
    expect(sheet).toContain('a&lt;b&gt; &amp; &quot;c&quot;');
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

describe('texto dentro de XML (Excel, Google Earth, Word)', () => {
  it('escapa los caracteres reservados', () => {
    expect(xmlText('a < b & c > "d"')).toBe('a &lt; b &amp; c &gt; &quot;d&quot;');
  });

  it('quita los caracteres de control que XML no admite, pero deja tabulación y saltos de línea', () => {
    expect(xmlText('uno\u000bdos\u0000tres\u001f')).toBe('unodostres');
    expect(xmlText('a\tb\nc\rd')).toBe('a\tb\nc\rd');
  });

  it('quita mitades sueltas de pares sustitutos y conserva los emojis completos', () => {
    expect(xmlText('ok \ud83d\udd25 fin')).toBe('ok \ud83d\udd25 fin');
    expect(xmlText('mal \ud83d fin')).toBe('mal  fin');
    expect(xmlText('mal \udd25 fin')).toBe('mal  fin');
  });

  it('una nota con un salto de línea manual de Word no rompe el libro Excel ni el KML', () => {
    const note = 'Conector\u000bcaliente';
    const sheet = strFromU8(unzipSync(buildXlsx([{ name: 'Hoja', rows: [[note]] }]))['xl/worksheets/sheet1.xml']);
    expect(sheet).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    expect(sheet).toContain('Conectorcaliente');
    const kml = buildKml('Lote', [{ name: note, description: note, latitude: -34.1, longitude: -70.7 }]);
    expect(kml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  });
});
