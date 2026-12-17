import { CRITERIA, classifyDelta, criterionFromCustom, customCriterionProblem, loadCorrectedDelta, loadCorrectionState, type Classification, type Criterion } from '../core/analysis';
import { applyFloor, type MeasureParams } from '../core/radiometry';
import { autoRange, objectProfile, SKY_LIMIT, type ObjectProfile } from '../core/render';
import { temperaturesFor, type ThermalFrame } from '../core/rjpeg';
import { hasFactoryParams, MIN_RESOLVED_WIDTH, pixelIssue, readingSensitivity, type PixelIssue, type ReadingSensitivity } from '../core/uncertainty';
import { objectMask, objectStats, shapeIndices, shapeStats, type RoiStats } from '../core/roi';
import type { AppSettings, DisplaySettings, Group, ImageDoc, Measurement, Reference } from './store';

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
  /** Diferencia estimada a plena carga; null si no se informó la carga o no corresponde corregir. */
  corrected: number | null;
  /** Severidad según la diferencia a plena carga si existe, o la medida. */
  classification: Classification;
}

/**
 * true si la imagen sigue con los parámetros de fábrica de la cámara y nadie los ha fijado ni confirmado:
 * su temperatura absoluta no corresponde a las condiciones de la inspección.
 */
export function needsConditions(doc: Pick<ImageDoc, 'params' | 'conditionsSet' | 'demo'>): boolean {
  // La imagen de ejemplo no viene de ninguna inspección: no hay condiciones que fijarle.
  return !doc.demo && !doc.conditionsSet && hasFactoryParams(doc.params);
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

/**
 * true si las líneas y áreas de la imagen dejan fuera el fondo frío.
 * Vale lo que haya elegido el usuario; sin elección, solo se excluye cuando el fondo es cielo.
 */
export function excludesBackground(doc: Pick<ImageDoc, 'ignoreBackground'>, profile: ObjectProfile | null): boolean {
  if (!profile?.hasBackground) return false;
  return doc.ignoreBackground ?? profile.sky;
}

/** Temperatura bajo la cual un píxel de la imagen cuenta como fondo: la que fijó el usuario o la automática. */
export function backgroundCutoff(doc: Pick<ImageDoc, 'backgroundCutoff'>, profile: ObjectProfile): number {
  return doc.backgroundCutoff ?? profile.cutoff;
}

/** Máscara que deja el fondo fuera de las áreas, o null si la imagen no la usa o no tiene un fondo separado. */
export function backgroundMask(doc: ImageDoc, base: Float32Array, profile: ObjectProfile | null = objectProfile(base, doc.width, doc.height)): Uint8Array | null {
  return profile && excludesBackground(doc, profile) ? maskFor(base, doc.width, doc.height, backgroundCutoff(doc, profile)) : null;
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

/** Píxel del que sale el valor de una medición: el centro de un punto, o el más caliente de una línea o área. */
export function readingPixel(r: MeasurementResult): { x: number; y: number } | null {
  if (r.m.shape.type === 'spot') return { x: Math.floor(r.m.shape.x), y: Math.floor(r.m.shape.y) };
  return r.stats ? { x: r.stats.maxAt.x, y: r.stats.maxAt.y } : null;
}

/**
 * Cuánto cambia el valor de cada medición si sus parámetros están algo errados (ver `readingSensitivity`).
 * Para un punto se usa su bloque de píxeles; para una línea o área, su píxel más caliente.
 */
export function computeSensitivities(doc: ImageDoc, frame: ThermalFrame, list: MeasurementResult[]): Map<string, ReadingSensitivity> {
  const out = new Map<string, ReadingSensitivity>();
  for (const r of list) {
    const at = readingPixel(r);
    if (!at || !Number.isFinite(r.value)) continue;
    const indices = r.m.shape.type === 'spot' ? shapeIndices(r.m.shape, doc.width, doc.height) : [at.y * doc.width + at.x];
    if (indices.length === 0) continue;
    const codes = indices.map((i) => frame.raw[i] >> 2);
    out.set(r.m.id, readingSensitivity(frame.model, { ...doc.params, emissivity: r.emissivity }, frame.limits, codes));
  }
  return out;
}

/**
 * Mediciones cuyo píxel no muestra de verdad la temperatura del objeto: está sobre algo demasiado angosto
 * o en un borde (ver `pixelIssue`).
 * @param base temperaturas de la imagen con sus parámetros
 */
export function computeIssues(doc: ImageDoc, list: MeasurementResult[], base: Float32Array): Map<string, PixelIssue> {
  const out = new Map<string, PixelIssue>();
  for (const r of list) {
    const at = readingPixel(r);
    if (!at) continue;
    const issue = pixelIssue(base, doc.width, doc.height, at.x, at.y);
    if (issue) out.set(r.m.id, issue);
  }
  return out;
}

/** La advertencia de una medición, en palabras para quien lee la pantalla o el informe. */
export function issueText(issue: PixelIssue): string {
  if (issue.kind === 'narrow') {
    return `El objeto mide ${issue.width === 1 ? 'un píxel' : `unos ${issue.width} píxeles`} de ancho en el punto medido. Con menos de ${MIN_RESOLVED_WIDTH}, la cámara no lo resuelve: mezcla su temperatura con la de alrededor y la lectura queda por debajo de la real.`;
  }
  return 'El punto medido está en un borde: ese píxel mezcla la temperatura del objeto con la de lo que tiene al lado, y su lectura no es la de ninguno.';
}

/** Criterios disponibles: los incluidos más el definido por el usuario, si sus umbrales son válidos. */
export function allCriteria(settings: AppSettings): Criterion[] {
  const custom = settings.customCriterion;
  return custom && customCriterionProblem(custom) === null ? [...CRITERIA, criterionFromCustom(custom)] : CRITERIA;
}

/** Criterio con que se clasifica una referencia. Si el elegido no está disponible, el incluido para ese tipo de referencia. */
export function criterionFor(reference: Reference, settings: AppSettings): Criterion {
  const ambient = reference.type === 'ambient';
  const id = ambient ? settings.criterionAmbient : settings.criterionSimilar;
  const list = allCriteria(settings);
  return list.find((c) => c.id === id) ?? list.find((c) => c.basis === (ambient ? 'ambient' : 'similar')) ?? list[0];
}

/**
 * Grupo de comparación de una medición: el que eligió el usuario; si no eligió, A. null = fuera.
 * Una medición sin grupo elegido que marca bajo el rango de la cámara está sobre el cielo: queda fuera
 * por sí sola, porque de otro modo sería siempre «la más fría» y todo se compararía contra el cielo.
 */
export function groupOf(m: Measurement, value?: number): Group | null {
  if (m.group !== undefined) return m.group;
  return value !== undefined && value <= SKY_LIMIT ? null : 'A';
}

/**
 * La medición más fría de cada grupo, que hace de referencia en la comparación entre fases.
 * Un grupo necesita al menos dos mediciones con valor; si hay empate, la primera.
 */
function coolestByGroup(list: MeasurementResult[]): Map<Group, MeasurementResult> {
  const members = new Map<Group, MeasurementResult[]>();
  for (const r of list) {
    const group = groupOf(r.m, r.value);
    if (group === null || !Number.isFinite(r.value)) continue;
    members.set(group, [...(members.get(group) ?? []), r]);
  }
  const out = new Map<Group, MeasurementResult>();
  for (const [group, items] of members) {
    if (items.length < 2) continue;
    out.set(group, items.reduce((coolest, r) => (r.value < coolest.value ? r : coolest)));
  }
  return out;
}

/** Mediciones que hacen de referencia en la imagen: la elegida, o la más fría de cada grupo. */
export function referenceIds(doc: Pick<ImageDoc, 'reference'>, list: MeasurementResult[]): Set<string> {
  const ref = doc.reference;
  if (ref.type === 'measurement') return new Set(list.some((r) => r.m.id === ref.id) ? [ref.id] : []);
  if (ref.type === 'coolest') return new Set([...coolestByGroup(list).values()].map((r) => r.m.id));
  return new Set();
}

/** Temperatura de referencia para ΔT, o NaN si no hay una sola (sin referencia, o una por grupo). */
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
  const single = referenceValue(doc, list);
  const coolest = doc.reference.type === 'coolest' ? coolestByGroup(list) : null;
  if (!coolest && !Number.isFinite(single)) return out;
  const criterion = criterionFor(doc.reference, settings);
  for (const r of list) {
    if (doc.reference.type === 'measurement' && doc.reference.id === r.m.id) continue;
    if (!Number.isFinite(r.value)) continue;
    let ref = single;
    if (coolest) {
      const group = groupOf(r.m, r.value);
      const reference = group === null ? undefined : coolest.get(group);
      if (!reference || reference.m.id === r.m.id) continue;
      ref = reference.value;
    }
    const delta = r.value - ref;
    // Solo se estima a plena carga entre el 40 % y el 100 %: con menos no es confiable y con más no se rebaja lo medido.
    const corrected = loadCorrectionState(doc.loadPercent) === 'applied' ? loadCorrectedDelta(delta, doc.loadPercent, settings.loadExponent) : null;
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

export interface WorstFinding {
  /** Mayor severidad entre las mediciones (0 si no hay hallazgos). */
  severity: number;
  /** Diferencia medida de la medición que la produce; NaN si no hay ninguna. */
  delta: number;
  /** La misma diferencia estimada a plena carga, si se corrigió por carga. */
  corrected: number | null;
  label: string;
}

/** La medición más severa de una imagen. A igual severidad, la de mayor diferencia. */
export function worstSeverity(deltas: Map<string, DeltaResult>): WorstFinding {
  let worst: DeltaResult | null = null;
  for (const d of deltas.values()) {
    if (
      !worst ||
      d.classification.severity > worst.classification.severity ||
      (d.classification.severity === worst.classification.severity && (d.corrected ?? d.delta) > (worst.corrected ?? worst.delta))
    ) {
      worst = d;
    }
  }
  if (!worst) return { severity: 0, delta: NaN, corrected: null, label: '' };
  return { severity: worst.classification.severity, delta: worst.delta, corrected: worst.corrected, label: worst.classification.label };
}

/** Todo el análisis de una imagen: temperaturas, mediciones y diferencias. */
export function analyzeImage(
  doc: ImageDoc,
  frame: ThermalFrame,
  settings: AppSettings,
): {
  temps: Float32Array;
  results: MeasurementResult[];
  deltas: Map<string, DeltaResult>;
  sensitivities: Map<string, ReadingSensitivity>;
  issues: Map<string, PixelIssue>;
} {
  const temps = computeTemps(frame, doc.params, settings.clampLow);
  const profile = objectProfile(temps, doc.width, doc.height);
  const results = computeResults(doc, temps, emissivityCache(frame, doc.params, settings.clampLow), backgroundMask(doc, temps, profile));
  return {
    temps,
    results,
    deltas: computeDeltas(doc, results, settings),
    sensitivities: computeSensitivities(doc, frame, results),
    issues: computeIssues(doc, results, temps),
  };
}
