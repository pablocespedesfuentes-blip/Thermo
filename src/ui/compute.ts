import { CRITERIA, classifyDelta, criterionFromCustom, loadCorrectedDelta, type Classification, type Criterion } from '../core/analysis';
import { applyFloor, type MeasureParams } from '../core/radiometry';
import { autoRange, objectProfile } from '../core/render';
import { temperaturesFor, type ThermalFrame } from '../core/rjpeg';
import { objectMask, objectStats, shapeStats, type RoiStats } from '../core/roi';
import type { AppSettings, DisplaySettings, ImageDoc, Measurement, Reference } from './store';

/** Temperatura mínima que entrega el SDK reciente de DJI. */
export const SDK_FLOOR = -20;

/** Resultado de una medición. */
export interface MeasurementResult {
  m: Measurement;
  stats: RoiStats | null;
  /** Valor característico: la lectura de un punto, o el máximo de una línea o área. */
  value: number;
  /** Emisividad usada. */
  emissivity: number;
}

export interface DeltaResult {
  /** Diferencia medida respecto de la referencia. */
  delta: number;
  /** Diferencia estimada a plena carga; null si no se informó la carga. */
  corrected: number | null;
  /** Severidad según la diferencia a plena carga si existe, o la medida. */
  classification: Classification;
}

/** Temperaturas (°C) de una imagen con sus parámetros y los ajustes globales. */
export function computeTemps(frame: ThermalFrame, params: MeasureParams, clampLow: boolean): Float32Array {
  const t = temperaturesFor(frame, params);
  return clampLow ? applyFloor(t, SDK_FLOOR) : t;
}

/** Entrega temperaturas con una emisividad distinta a la de la imagen, reutilizando cálculos. */
export function emissivityCache(frame: ThermalFrame, params: MeasureParams, clampLow: boolean): (emissivity: number) => Float32Array {
  const cache = new Map<string, Float32Array>();
  return (emissivity) => {
    const key = emissivity.toFixed(3);
    let t = cache.get(key);
    if (!t) {
      t = computeTemps(frame, { ...params, emissivity }, clampLow);
      cache.set(key, t);
    }
    return t;
  };
}

const masks = new WeakMap<Float32Array, { cutoff: number; mask: Uint8Array }>();

/** Máscara de objeto de una imagen para un umbral dado; se guarda mientras exista la matriz de temperaturas. */
export function maskFor(base: Float32Array, width: number, height: number, cutoff: number): Uint8Array | null {
  if (!Number.isFinite(cutoff)) return null;
  const known = masks.get(base);
  if (known && known.cutoff === cutoff) return known.mask;
  const mask = objectMask(base, width, height, cutoff);
  masks.set(base, { cutoff, mask });
  return mask;
}

/** Máscara que deja el cielo fuera de las áreas, o null si la imagen no la usa o no tiene un fondo separado. */
export function backgroundMask(doc: ImageDoc, base: Float32Array): Uint8Array | null {
  return doc.ignoreBackground ? maskFor(base, doc.width, doc.height, objectProfile(base)?.cutoff ?? -Infinity) : null;
}

/**
 * Estadísticas de todas las mediciones de una imagen.
 * @param mask si se indica, las áreas y líneas no cuentan el fondo (ver `objectStats`)
 */
export function computeResults(doc: ImageDoc, base: Float32Array, withEmissivity: (e: number) => Float32Array, mask: Uint8Array | null): MeasurementResult[] {
  return doc.measurements.map((m) => {
    const emissivity = m.emissivity ?? doc.params.emissivity;
    const t = m.emissivity === undefined ? base : withEmissivity(m.emissivity);
    const spot = m.shape.type === 'spot';
    const stats = spot || !mask ? shapeStats(t, doc.width, doc.height, m.shape) : objectStats(t, doc.width, doc.height, m.shape, mask);
    const value = stats ? (spot ? stats.mean : stats.max) : NaN;
    return { m, stats, value, emissivity };
  });
}

/** Criterios disponibles: los incluidos más el definido por el usuario. */
export function allCriteria(settings: AppSettings): Criterion[] {
  return settings.customCriterion ? [...CRITERIA, criterionFromCustom(settings.customCriterion)] : CRITERIA;
}

export function criterionFor(reference: Reference, settings: AppSettings): Criterion {
  const id = reference.type === 'ambient' ? settings.criterionAmbient : settings.criterionSimilar;
  const list = allCriteria(settings);
  return list.find((c) => c.id === id) ?? list[0];
}

/** Temperatura de referencia para ΔT, o NaN si no hay. */
export function referenceValue(doc: ImageDoc, list: MeasurementResult[]): number {
  const ref = doc.reference;
  if (ref.type === 'manual') return ref.value;
  if (ref.type === 'ambient') return doc.ambientParam ? doc.params.ambient : doc.params.reflected;
  if (ref.type === 'measurement') return list.find((r) => r.m.id === ref.id)?.value ?? NaN;
  return NaN;
}

/** ΔT y severidad de cada medición respecto de la referencia de la imagen. */
export function computeDeltas(doc: ImageDoc, list: MeasurementResult[], settings: AppSettings): Map<string, DeltaResult> {
  const out = new Map<string, DeltaResult>();
  if (doc.reference.type === 'none') return out;
  const ref = referenceValue(doc, list);
  if (!Number.isFinite(ref)) return out;
  const criterion = criterionFor(doc.reference, settings);
  for (const r of list) {
    if (doc.reference.type === 'measurement' && doc.reference.id === r.m.id) continue;
    if (!Number.isFinite(r.value)) continue;
    const delta = r.value - ref;
    const corrected = doc.loadPercent !== null && doc.loadPercent > 0 ? loadCorrectedDelta(delta, doc.loadPercent, settings.loadExponent) : null;
    out.set(r.m.id, { delta, corrected, classification: classifyDelta(corrected ?? delta, criterion) });
  }
  return out;
}

/** Escala de color (°C) para unas temperaturas según los ajustes de visualización. */
export function rangeFor(t: Float32Array | null, d: DisplaySettings): { min: number; max: number } {
  if (d.rangeMode === 'manual') return { min: d.manualMin, max: Math.max(d.manualMax, d.manualMin + 0.1) };
  if (!t) return { min: 0, max: 1 };
  if (d.rangeMode === 'full') return autoRange(t, { mode: 'full' });
  if (d.rangeMode === 'percentile') return autoRange(t, { mode: 'percentile', low: 1, high: 99 });
  return autoRange(t, { mode: 'object' });
}

/** Mayor severidad entre las mediciones de una imagen (0 si no hay hallazgos) y la diferencia que la produce. */
export function worstSeverity(deltas: Map<string, DeltaResult>): { severity: number; delta: number; label: string } {
  let severity = -1;
  let delta = NaN;
  let label = '';
  for (const d of deltas.values()) {
    const value = d.corrected ?? d.delta;
    if (d.classification.severity > severity || (d.classification.severity === severity && value > delta)) {
      severity = d.classification.severity;
      delta = value;
      label = d.classification.label;
    }
  }
  return { severity: Math.max(severity, 0), delta, label };
}

/** Todo el análisis de una imagen: temperaturas, mediciones y diferencias. */
export function analyzeImage(
  doc: ImageDoc,
  frame: ThermalFrame,
  settings: AppSettings,
): { temps: Float32Array; results: MeasurementResult[]; deltas: Map<string, DeltaResult> } {
  const temps = computeTemps(frame, doc.params, settings.clampLow);
  const results = computeResults(doc, temps, emissivityCache(frame, doc.params, settings.clampLow), backgroundMask(doc, temps));
  return { temps, results, deltas: computeDeltas(doc, results, settings) };
}
