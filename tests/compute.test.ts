import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { objectProfile, type ObjectProfile } from '../src/core/render';
import { decodeRjpeg, temperaturesFor } from '../src/core/rjpeg';
import { ThermoError } from '../src/core/errors';
import { allCriteria, backgroundCutoff, backgroundMask, computeDeltas, computeResults, criterionFor, excludesBackground, worstSeverity, type MeasurementResult } from '../src/ui/compute';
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
