import { autoRange } from './render';
import type { Bounds } from './roi';

/** Histograma de temperaturas en `bins` intervalos iguales entre min y max. */
export function histogram(
  temps: Float32Array,
  bins: number,
  min: number,
  max: number,
  indices?: ArrayLike<number>,
): Uint32Array {
  const counts = new Uint32Array(bins);
  if (!(max > min)) return counts;
  const scale = bins / (max - min);
  const add = (t: number) => {
    if (t !== t || t < min || t > max) return;
    const b = ((t - min) * scale) | 0;
    counts[b < bins ? b : bins - 1]++;
  };
  if (indices) for (let k = 0; k < indices.length; k++) add(temps[indices[k]]);
  else for (let i = 0; i < temps.length; i++) add(temps[i]);
  return counts;
}

/** Zona caliente: grupo de píxeles contiguos sobre un umbral. */
export interface Hotspot {
  /** Píxel (columna, fila) del máximo. */
  x: number;
  y: number;
  max: number;
  mean: number;
  /** Área en píxeles. */
  area: number;
  bounds: Bounds;
}

export interface HotspotOptions {
  /** Temperatura (°C) desde la cual un píxel se considera caliente. */
  threshold: number;
  /** Área mínima en píxeles para informar una zona (por defecto 3). */
  minArea?: number;
  /** Máximo de zonas a devolver (por defecto 10). */
  maxCount?: number;
}

/** Encuentra las zonas calientes de la imagen, ordenadas de mayor a menor temperatura máxima. */
export function findHotspots(temps: Float32Array, width: number, height: number, options: HotspotOptions): Hotspot[] {
  const { threshold, minArea = 3, maxCount = 10 } = options;
  const seen = new Uint8Array(temps.length);
  const stack: number[] = [];
  const spots: Hotspot[] = [];
  for (let start = 0; start < temps.length; start++) {
    if (seen[start] || !(temps[start] >= threshold)) continue;
    seen[start] = 1;
    stack.push(start);
    let area = 0;
    let sum = 0;
    let max = -Infinity;
    let maxIndex = start;
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    while (stack.length) {
      const index = stack.pop()!;
      const t = temps[index];
      const x = index % width;
      const y = (index - x) / width;
      area++;
      sum += t;
      if (t > max) {
        max = t;
        maxIndex = index;
      }
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const n = ny * width + nx;
          if (seen[n] || !(temps[n] >= threshold)) continue;
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    if (area >= minArea) {
      const mx = maxIndex % width;
      spots.push({
        x: mx,
        y: (maxIndex - mx) / width,
        max,
        mean: sum / area,
        area,
        bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 },
      });
    }
  }
  spots.sort((a, b) => b.max - a.max);
  return spots.slice(0, maxCount);
}

/**
 * Umbral inicial para buscar zonas calientes: el 10 % superior del rango de temperaturas del objeto
 * (sin contar un fondo frío como el cielo).
 */
export function suggestHotspotThreshold(temps: Float32Array): number {
  const { min, max } = autoRange(temps, { mode: 'object' });
  return max - 0.1 * (max - min);
}

// ---------------------------------------------------------------------------------------------
// Criterios de severidad por diferencia de temperatura

export interface SeverityLevel {
  /** Límite superior del nivel, inclusive (°C de diferencia). El último nivel usa Infinity. */
  upTo: number;
  label: string;
  action: string;
}

export interface Criterion {
  id: string;
  name: string;
  /** Contra qué se compara: un componente similar con carga similar, o la temperatura ambiente. */
  basis: 'similar' | 'ambient';
  /** Bajo este ΔT la condición se considera normal. */
  normalBelow: number;
  levels: SeverityLevel[];
}

/**
 * Criterios por defecto, con los umbrales habituales de la tabla 100.18 de NETA MTS para equipos
 * eléctricos. Son un punto de partida editable: cada empresa debe usar su propio estándar.
 */
export const CRITERIA: Criterion[] = [
  {
    id: 'neta-similar',
    name: 'Entre componentes similares (tipo NETA MTS)',
    basis: 'similar',
    normalBelow: 1,
    levels: [
      { upTo: 3, label: 'Posible deficiencia', action: 'Investigar.' },
      { upTo: 15, label: 'Deficiencia probable', action: 'Reparar cuando la operación lo permita.' },
      { upTo: Infinity, label: 'Discrepancia mayor', action: 'Reparar de inmediato.' },
    ],
  },
  {
    id: 'neta-ambient',
    name: 'Sobre temperatura ambiente (tipo NETA MTS)',
    basis: 'ambient',
    normalBelow: 1,
    levels: [
      { upTo: 10, label: 'Posible deficiencia', action: 'Investigar.' },
      { upTo: 20, label: 'Deficiencia probable', action: 'Reparar cuando la operación lo permita.' },
      { upTo: 40, label: 'Deficiencia', action: 'Monitorear hasta poder corregir.' },
      { upTo: Infinity, label: 'Discrepancia mayor', action: 'Reparar de inmediato.' },
    ],
  },
];

export interface Classification {
  /** 0 = normal; 1 en adelante = nivel del criterio. */
  severity: number;
  label: string;
  action: string;
}

export function classifyDelta(deltaT: number, criterion: Criterion): Classification {
  if (!(deltaT >= criterion.normalBelow)) return { severity: 0, label: 'Normal', action: 'Sin acción.' };
  for (let k = 0; k < criterion.levels.length; k++) {
    const level = criterion.levels[k];
    if (deltaT <= level.upTo) return { severity: k + 1, label: level.label, action: level.action };
  }
  const last = criterion.levels[criterion.levels.length - 1];
  return { severity: criterion.levels.length, label: last.label, action: last.action };
}

/** Criterio definido por el usuario, tal como se guarda en los ajustes (el último nivel no tiene tope). */
export interface CustomCriterion {
  name: string;
  normalBelow: number;
  levels: Array<{ label: string; upTo: number | null; action: string }>;
}

/** Convierte el criterio guardado por el usuario en uno utilizable por classifyDelta. */
export function criterionFromCustom(custom: CustomCriterion): Criterion {
  const levels = custom.levels
    .map((l) => ({ label: l.label, action: l.action, upTo: l.upTo === null || !Number.isFinite(l.upTo) ? Infinity : l.upTo }))
    .sort((a, b) => a.upTo - b.upTo);
  if (levels.length > 0) levels[levels.length - 1].upTo = Infinity;
  return { id: 'custom', name: custom.name || 'Criterio propio', basis: 'similar', normalBelow: custom.normalBelow, levels };
}

/**
 * Revisa un criterio propio antes de usarlo.
 * @returns el problema en palabras, o null si los umbrales son válidos y crecientes
 */
export function customCriterionProblem(custom: CustomCriterion): string | null {
  if (!(custom.normalBelow > 0)) return '«Normal bajo» debe ser un número mayor que cero.';
  let previous = custom.normalBelow;
  for (let k = 0; k < custom.levels.length - 1; k++) {
    const level = custom.levels[k];
    const name = level.label || `Nivel ${k + 1}`;
    if (level.upTo === null || !Number.isFinite(level.upTo)) return `Falta el tope del nivel «${name}».`;
    if (!(level.upTo > previous)) return `El tope del nivel «${name}» debe ser mayor que el umbral anterior.`;
    previous = level.upTo;
  }
  return null;
}

/** Carga mínima con la que se estima el ΔT a plena carga. Con menos, la extrapolación no es confiable. */
export const LOAD_MIN = 40;

/**
 * Qué pasa con la corrección por carga para un porcentaje dado:
 * - `none`: no se informó la carga;
 * - `too-low`: bajo el mínimo, no se extrapola (conviene repetir la inspección con más carga);
 * - `applied`: se estima el ΔT a plena carga;
 * - `not-needed`: a plena carga o sobre ella, vale lo medido (nunca se rebaja).
 */
export type LoadCorrection = 'none' | 'too-low' | 'applied' | 'not-needed';

export function loadCorrectionState(loadPercent: number | null): LoadCorrection {
  if (loadPercent === null || !(loadPercent > 0)) return 'none';
  if (loadPercent < LOAD_MIN) return 'too-low';
  return loadPercent < 100 ? 'applied' : 'not-needed';
}

/**
 * Lleva una diferencia de temperatura medida con carga parcial a la que habría a plena carga.
 * El calentamiento de una conexión crece aproximadamente con el cuadrado de la corriente:
 * ΔT₁₀₀ = ΔT × (100 / carga %)ⁿ, con n entre 1,6 y 2 según la norma que se siga.
 * Solo se aplica entre el 40 % y el 100 % de carga; fuera de ese rango devuelve lo medido.
 */
export function loadCorrectedDelta(delta: number, loadPercent: number | null, exponent: number): number {
  if (loadCorrectionState(loadPercent) !== 'applied' || !(delta > 0)) return delta;
  return delta * (100 / (loadPercent as number)) ** exponent;
}

// ---------------------------------------------------------------------------------------------
// Resolución espacial

/**
 * Tamaño que cubre un píxel sobre el objeto, en milímetros.
 * @param distance distancia al objeto en metros
 * @param focalLength distancia focal del lente en mm
 * @param pixelPitch tamaño del píxel del sensor en micrómetros (12 µm en las cámaras térmicas DJI actuales)
 */
export function pixelFootprint(distance: number, focalLength: number, pixelPitch: number): number {
  if (!(focalLength > 0) || !(pixelPitch > 0) || !(distance > 0)) return NaN;
  return (distance * 1000 * (pixelPitch / 1000)) / focalLength;
}

/**
 * Tamaño mínimo (mm) que debe tener un objeto para medirlo con confianza: debe cubrir al menos 3×3 píxeles.
 * Objetos más angostos (un cable visto de lejos) se mezclan con el fondo y marcan menos de lo real.
 */
export function measurableSize(distance: number, focalLength: number, pixelPitch: number): number {
  return 3 * pixelFootprint(distance, focalLength, pixelPitch);
}
