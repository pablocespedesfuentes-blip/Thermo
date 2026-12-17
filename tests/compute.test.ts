import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { objectProfile, type ObjectProfile } from '../src/core/render';
import { decodeRjpeg, temperaturesFor } from '../src/core/rjpeg';
import { ThermoError } from '../src/core/errors';
import {
  allCriteria,
  analyzeImage,
  backgroundCutoff,
  backgroundMask,
  computeDeltas,
  computeResults,
  criterionFor,
  excludesBackground,
  groupOf,
  issueText,
  needsConditions,
  referenceIds,
  worstSeverity,
  type MeasurementResult,
} from '../src/ui/compute';
import { buildIirpRjpeg, celsiusToRaw } from './helpers/synth';
import type { AppSettings, ImageDoc } from '../src/ui/store';
import { samplesDir } from './helpers/samples';

const settings = {
  unit: 'C',
  pixelPitch: 12,
  criterionSimilar: 'neta-similar',
  criterionAmbient: 'neta-ambient',
  customCriterion: null,
  loadExponent: 2,
  clampLow: false,
} as unknown as AppSettings;

/** Imagen mínima para probar los cálculos: solo los campos que usan. */
function docWith(patch: Partial<ImageDoc>): ImageDoc {
  return {
    width: 20,
    height: 10,
    params: { emissivity: 0.95, distance: 5, humidity: 50, reflected: 20, ambient: 20 },
    measurements: [],
    reference: { type: 'none' },
    ignoreBackground: null,
    backgroundCutoff: null,
    conditionsSet: false,
    loadPercent: null,
    ambientParam: false,
    ...patch,
  } as ImageDoc;
}

const result = (id: string, value: number): MeasurementResult => ({ m: { id, label: id, shape: { type: 'spot', x: 1, y: 1, radius: 0 } }, stats: null, value, emissivity: 0.95 });

describe('cuándo se deja el fondo fuera de las áreas', () => {
  const sky: ObjectProfile = { hasBackground: true, sky: true, min: 5, max: 40, median: 12, cutoff: -15 };
  const ground: ObjectProfile = { hasBackground: true, sky: false, min: 18, max: 40, median: 20, cutoff: 15 };
  const flat: ObjectProfile = { hasBackground: false, sky: false, min: 18, max: 40, median: 20, cutoff: -Infinity };

  it('sin elección del usuario, solo cuando el fondo es cielo', () => {
    expect(excludesBackground({ ignoreBackground: null }, sky)).toBe(true);
    expect(excludesBackground({ ignoreBackground: null }, ground)).toBe(false);
  });

  it('la elección del usuario manda en los dos sentidos', () => {
    expect(excludesBackground({ ignoreBackground: false }, sky)).toBe(false);
    expect(excludesBackground({ ignoreBackground: true }, ground)).toBe(true);
  });

  it('el umbral es el automático, salvo que el usuario fije el suyo', () => {
    expect(backgroundCutoff({ backgroundCutoff: null }, sky)).toBe(-15);
    expect(backgroundCutoff({ backgroundCutoff: 2.5 }, sky)).toBe(2.5);
  });

  it('con un umbral propio, la máscara usa ese valor', () => {
    const W = 20;
    const H = 10;
    // cielo a −40 °C arriba, una franja de horizonte a −3 °C y el objeto a 10 °C abajo
    const temps = Float32Array.from({ length: W * H }, (_, i) => (i < 60 ? -40 : i < 120 ? -3 : 10));
    const whole = { id: 'r', label: 'R1', shape: { type: 'rect' as const, x: 0, y: 0, w: W, h: H } };
    const auto = docWith({ measurements: [whole], ignoreBackground: true });
    const manual = docWith({ measurements: [whole], ignoreBackground: true, backgroundCutoff: 5 });
    const mean = (doc: ImageDoc) => computeResults(doc, temps, () => temps, backgroundMask(doc, temps))[0].stats!.mean;
    expect(mean(manual)).toBe(10);
    expect(mean(auto)).toBeLessThanOrEqual(10);
  });

  it('sin un fondo separado no hay nada que excluir', () => {
    expect(excludesBackground({ ignoreBackground: true }, flat)).toBe(false);
    expect(excludesBackground({ ignoreBackground: null }, null)).toBe(false);
  });

  it('una escena sin cielo (suelo a 12 °C, equipo a 20 °C) se mide completa por defecto', () => {
    const W = 20;
    const H = 10;
    const temps = Float32Array.from({ length: W * H }, (_, i) => (i % W < 10 ? 12 + (i % 3) * 0.1 : 20 + (i % 3) * 0.1));
    const doc = docWith({ measurements: [{ id: 'r', label: 'R1', shape: { type: 'rect', x: 0, y: 0, w: 10, h: 10 } }] });
    expect(backgroundMask(doc, temps)).toBeNull();
    const [r] = computeResults(doc, temps, () => temps, backgroundMask(doc, temps));
    expect(r.stats!.count).toBe(100);
    expect(r.stats!.mean).toBeCloseTo(12.1, 1);
    // si el usuario lo pide, el suelo sí se deja fuera; una forma puesta entera sobre él lo sigue midiendo
    const chosen = { ...doc, ignoreBackground: true };
    expect(backgroundMask(chosen, temps)).not.toBeNull();
    expect(computeResults(chosen, temps, () => temps, backgroundMask(chosen, temps))[0].stats!.count).toBe(100);
  });
});

describe('parámetros de fábrica sin revisar', () => {
  const factory = { emissivity: 0.95, distance: 5, humidity: 50, reflected: 25, ambient: 25 };

  it('una imagen con los valores de fábrica necesita que alguien fije sus condiciones', () => {
    expect(needsConditions({ params: factory, conditionsSet: false, demo: false })).toBe(true);
  });

  it('deja de avisar cuando cambia algún parámetro', () => {
    expect(needsConditions({ params: { ...factory, reflected: 12 }, conditionsSet: false, demo: false })).toBe(false);
  });

  it('la imagen de ejemplo no avisa: no viene de una inspección', () => {
    expect(needsConditions({ params: factory, conditionsSet: false, demo: true })).toBe(false);
  });

  it('o cuando el usuario confirma que esos valores son los de su inspección', () => {
    expect(needsConditions({ params: factory, conditionsSet: true, demo: false })).toBe(false);
  });
});

describe('análisis completo de una imagen: sensibilidad y objetos angostos', () => {
  // 40×20: cielo a −40 °C, un bloque de 10×10 a 30 °C y un conductor de 1 píxel a 20 °C
  const W = 40;
  const H = 20;
  const raw = new Uint16Array(W * H).fill(celsiusToRaw(-40));
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) raw[y * W + x] = celsiusToRaw(30);
  for (let x = 20; x < 40; x++) raw[10 * W + x] = celsiusToRaw(20);
  const frame = decodeRjpeg(buildIirpRjpeg({ width: W, height: H, raw, params: [20, 1, 1, 0.5, 20] }));
  const doc = docWith({
    width: W,
    height: H,
    params: { ...frame.stored },
    limits: frame.limits,
    measurements: [
      { id: 'bloque', label: 'P1', shape: { type: 'spot', x: 10.5, y: 10.5, radius: 0 } },
      { id: 'conductor', label: 'P2', shape: { type: 'spot', x: 30.5, y: 10.5, radius: 0 } },
      { id: 'cielo', label: 'P3', shape: { type: 'spot', x: 30.5, y: 2.5, radius: 0 } },
      { id: 'area', label: 'R1', shape: { type: 'rect', x: 18, y: 8, w: 20, h: 5 } },
    ],
  });
  const analysis = analyzeImage(doc, frame, settings);

  it('cada medición trae el rango de su lectura si los parámetros están algo errados', () => {
    const s = analysis.sensitivities.get('bloque')!;
    expect(s.value).toBeCloseTo(30, 1);
    expect(s.low).toBeLessThan(s.value);
    expect(s.high).toBeGreaterThan(s.value);
    expect(analysis.sensitivities.size).toBe(4);
  });

  it('usa la emisividad propia de la medición', () => {
    const own = analyzeImage({ ...doc, measurements: [{ ...doc.measurements[0], emissivity: 0.6 }] }, frame, settings);
    expect(own.sensitivities.get('bloque')!.value).toBeCloseTo(own.results[0].value, 6);
    expect(own.sensitivities.get('bloque')!.value).toBeGreaterThan(31);
  });

  it('avisa de las mediciones sobre un objeto de menos de 3 píxeles: el punto y el área sobre el conductor', () => {
    expect(analysis.issues.get('conductor')).toEqual({ kind: 'narrow', width: 1 });
    expect(analysis.issues.get('area')).toEqual({ kind: 'narrow', width: 1 });
    expect(issueText(analysis.issues.get('conductor')!)).toMatch(/un píxel de ancho/);
  });

  it('no avisa sobre un objeto resuelto ni sobre el cielo', () => {
    expect(analysis.issues.has('bloque')).toBe(false);
    expect(analysis.issues.has('cielo')).toBe(false);
  });

  it('un punto sobre un píxel mezclado del borde se advierte', () => {
    const halo = raw.slice();
    halo[10 * W + 4] = celsiusToRaw(-10); // a medio camino entre el bloque (30 °C) y el cielo (−40 °C)
    const blurred = decodeRjpeg(buildIirpRjpeg({ width: W, height: H, raw: halo, params: [20, 1, 1, 0.5, 20] }));
    const edge = analyzeImage({ ...doc, measurements: [{ id: 'borde', label: 'P9', shape: { type: 'spot', x: 4.5, y: 10.5, radius: 0 } }] }, blurred, settings);
    expect(edge.issues.get('borde')).toEqual({ kind: 'edge' });
    expect(issueText(edge.issues.get('borde')!)).toMatch(/borde/);
  });
});

describe('ΔT, carga y severidad', () => {
  const list = [result('ref', 30), result('a', 34.7), result('b', 31.5)];
  const base = { measurements: list.map((r) => r.m), reference: { type: 'measurement', id: 'ref' } } as Partial<ImageDoc>;

  it('sin carga informada se clasifica lo medido', () => {
    const d = computeDeltas(docWith(base), list, settings).get('a')!;
    expect(d.delta).toBeCloseTo(4.7, 9);
    expect(d.corrected).toBeNull();
    expect(d.classification.label).toBe('Deficiencia probable');
  });

  it('al 50 % de carga se clasifica la diferencia estimada a plena carga', () => {
    const d = computeDeltas(docWith({ ...base, loadPercent: 50 }), list, settings).get('a')!;
    expect(d.delta).toBeCloseTo(4.7, 9);
    expect(d.corrected).toBeCloseTo(18.8, 9);
    expect(d.classification.label).toBe('Discrepancia mayor');
  });

  it('sobre el 100 % de carga no se rebaja la severidad', () => {
    const hot = [result('ref', 30), result('a', 46)];
    const d = computeDeltas(docWith({ ...base, loadPercent: 120 }), hot, settings).get('a')!;
    expect(d.corrected).toBeNull();
    expect(d.classification.label).toBe('Discrepancia mayor');
  });

  it('bajo el 40 % de carga no se extrapola', () => {
    const d = computeDeltas(docWith({ ...base, loadPercent: 5 }), list, settings).get('a')!;
    expect(d.corrected).toBeNull();
    expect(d.classification.label).toBe('Deficiencia probable');
  });

  it('el peor hallazgo entrega la diferencia medida y, aparte, la estimada a plena carga', () => {
    const worst = worstSeverity(computeDeltas(docWith({ ...base, loadPercent: 50 }), list, settings));
    expect(worst.delta).toBeCloseTo(4.7, 9);
    expect(worst.corrected).toBeCloseTo(18.8, 9);
    expect(worst.label).toBe('Discrepancia mayor');
    expect(worstSeverity(new Map())).toEqual({ severity: 0, delta: NaN, corrected: null, label: '' });
  });
});

describe('comparación entre fases: cada medición contra la más fría de su grupo', () => {
  const phases = [result('r', 30), result('s', 34.7), result('t', 31.5)];
  const doc = (list: MeasurementResult[], patch: Partial<ImageDoc> = {}) => docWith({ measurements: list.map((r) => r.m), reference: { type: 'coolest' }, ...patch });

  it('la más fría hace de referencia y las otras dos se clasifican contra ella', () => {
    const d = computeDeltas(doc(phases), phases, settings);
    expect(d.has('r')).toBe(false);
    expect(d.get('s')!.delta).toBeCloseTo(4.7, 9);
    expect(d.get('s')!.classification.label).toBe('Deficiencia probable');
    expect(d.get('t')!.delta).toBeCloseTo(1.5, 9);
    expect(d.get('t')!.classification.label).toBe('Posible deficiencia');
    expect([...referenceIds(doc(phases), phases)]).toEqual(['r']);
  });

  it('con dos grupos (aisladores y conectores), cada uno tiene su propia referencia', () => {
    const list = [result('a1', 30), result('a2', 34.7), { ...result('b1', 52), m: { ...result('b1', 52).m, group: 'B' as const } }, { ...result('b2', 50), m: { ...result('b2', 50).m, group: 'B' as const } }];
    const d = computeDeltas(doc(list), list, settings);
    expect(d.get('a2')!.delta).toBeCloseTo(4.7, 9);
    expect(d.get('b1')!.delta).toBeCloseTo(2, 9);
    expect(d.has('a1')).toBe(false);
    expect(d.has('b2')).toBe(false);
    expect([...referenceIds(doc(list), list)].sort()).toEqual(['a1', 'b2']);
  });

  it('una medición dejada fuera (un punto sobre el cielo) ni se compara ni hace de referencia', () => {
    const sky = { ...result('cielo', -40), m: { ...result('cielo', -40).m, group: null } };
    const list = [...phases, sky];
    const d = computeDeltas(doc(list), list, settings);
    expect(d.has('cielo')).toBe(false);
    expect(d.get('s')!.delta).toBeCloseTo(4.7, 9);
    expect([...referenceIds(doc(list), list)]).toEqual(['r']);
  });

  it('un punto sobre el cielo (bajo el rango de la cámara) queda fuera por sí solo', () => {
    const list = [...phases, result('cielo', -40.6)];
    const d = computeDeltas(doc(list), list, settings);
    expect(d.has('cielo')).toBe(false);
    expect(d.get('s')!.delta).toBeCloseTo(4.7, 9);
    expect([...referenceIds(doc(list), list)]).toEqual(['r']);
    expect(groupOf(list[3].m, list[3].value)).toBeNull();
  });

  it('salvo que el usuario lo ponga en un grupo a propósito', () => {
    const sky = { ...result('cielo', -40.6), m: { ...result('cielo', -40.6).m, group: 'A' as const } };
    const list = [...phases, sky];
    expect([...referenceIds(doc(list), list)]).toEqual(['cielo']);
    expect(groupOf(sky.m, sky.value)).toBe('A');
  });

  it('un grupo con una sola medición no tiene con qué compararse', () => {
    const list = [result('sola', 30)];
    expect(computeDeltas(doc(list), list, settings).size).toBe(0);
    expect(referenceIds(doc(list), list).size).toBe(0);
  });

  it('si dos empatan como la más fría, la primera es la referencia y la otra queda en cero', () => {
    const list = [result('a', 30), result('b', 30), result('c', 33)];
    const d = computeDeltas(doc(list), list, settings);
    expect(d.has('a')).toBe(false);
    expect(d.get('b')!.delta).toBe(0);
    expect(d.get('b')!.classification.severity).toBe(0);
  });

  it('la corrección por carga se aplica igual', () => {
    const d = computeDeltas(doc(phases, { loadPercent: 50 }), phases, settings);
    expect(d.get('s')!.corrected).toBeCloseTo(18.8, 9);
    expect(d.get('s')!.classification.label).toBe('Discrepancia mayor');
  });

  it('con otra referencia, las que hacen de referencia son las de siempre', () => {
    expect([...referenceIds(docWith({ reference: { type: 'measurement', id: 's' } }), phases)]).toEqual(['s']);
    expect(referenceIds(docWith({ reference: { type: 'ambient' } }), phases).size).toBe(0);
  });
});

describe('criterio propio en uso', () => {
  const custom = { name: 'Interno', normalBelow: 5, levels: [{ label: 'Atención', upTo: 10, action: '' }, { label: 'Crítico', upTo: null, action: '' }] };

  it('un criterio propio válido queda disponible', () => {
    const s = { ...settings, customCriterion: custom, criterionSimilar: 'custom' };
    expect(allCriteria(s).some((c) => c.id === 'custom')).toBe(true);
    expect(criterionFor({ type: 'manual', value: 20 }, s).name).toBe('Interno');
  });

  it('con umbrales desordenados no se usa: vuelve al criterio incluido para ese tipo de referencia', () => {
    const broken = { ...settings, customCriterion: { ...custom, normalBelow: 12 }, criterionSimilar: 'custom', criterionAmbient: 'custom' };
    expect(allCriteria(broken).some((c) => c.id === 'custom')).toBe(false);
    expect(criterionFor({ type: 'manual', value: 20 }, broken).id).toBe('neta-similar');
    expect(criterionFor({ type: 'ambient' }, broken).id).toBe('neta-ambient');
  });
});

describe.skipIf(samplesDir() === null)('muestras oficiales de DJI: ninguna tiene cielo', () => {
  it('ninguna escena se trata como cielo, así que por defecto ninguna área pierde píxeles', () => {
    const root = samplesDir()!;
    let decoded = 0;
    for (const camera of readdirSync(root)) {
      for (const file of readdirSync(join(root, camera)).filter((n) => /\.jpe?g$/i.test(n))) {
        let temps: Float32Array;
        try {
          const frame = decodeRjpeg(new Uint8Array(readFileSync(join(root, camera, file))));
          temps = temperaturesFor(frame, frame.stored);
        } catch (err) {
          if (err instanceof ThermoError) continue; // cámara todavía no admitida
          throw err;
        }
        decoded++;
        const profile = objectProfile(temps)!;
        expect(profile.sky, `${camera}/${file}`).toBe(false);
        expect(backgroundMask(docWith({ width: 1, height: 1 }), temps, profile), `${camera}/${file}`).toBeNull();
      }
    }
    expect(decoded).toBeGreaterThanOrEqual(18);
  });
});
