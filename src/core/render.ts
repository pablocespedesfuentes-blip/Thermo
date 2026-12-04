import { objectMask } from './roi';

/** Resaltado de un intervalo de temperatura. */
export interface Isotherm {
  /** Qué se selecciona: sobre `high`, bajo `low`, o entre ambos. */
  mode: 'above' | 'below' | 'between';
  low: number;
  high: number;
  /**
   * 'gray-rest': lo seleccionado conserva la paleta y el resto queda en gris (como en la app de vuelo de DJI).
   * 'solid': lo seleccionado se pinta de un color fijo sobre la imagen normal.
   */
  style: 'gray-rest' | 'solid';
  color?: [number, number, number];
}

export interface RenderOptions {
  /** Temperatura (°C) que corresponde al primer color de la paleta. */
  min: number;
  /** Temperatura (°C) que corresponde al último color. */
  max: number;
  /** Paleta de 256 colores empaquetados (ver buildPaletteLut). */
  lut: Uint32Array;
  isotherm?: Isotherm | null;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function selected(iso: Isotherm, t: number): boolean {
  if (iso.mode === 'above') return t >= iso.high;
  if (iso.mode === 'below') return t <= iso.low;
  return t >= iso.low && t <= iso.high;
}

/**
 * Convierte temperaturas en píxeles RGBA con la paleta y la escala indicadas.
 * @param out búfer de salida (largo = 4 × píxeles); si se omite se crea uno nuevo.
 */
export function renderRgba(temps: Float32Array, options: RenderOptions, out?: Uint8ClampedArray): Uint8ClampedArray {
  const pixels = out ?? new Uint8ClampedArray(temps.length * 4);
  const view = new Uint32Array(pixels.buffer, pixels.byteOffset, temps.length);
  const { min, max, lut } = options;
  const iso = options.isotherm ?? null;
  const scale = max > min ? 255 / (max - min) : 0;
  let solid = 0;
  if (iso?.style === 'solid') {
    const [r, g, b] = iso.color ?? [255, 0, 0];
    solid = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  for (let i = 0; i < temps.length; i++) {
    const t = temps[i];
    let idx = (t - min) * scale;
    idx = idx > 0 ? (idx < 255 ? (idx + 0.5) | 0 : 255) : 0; // NaN → 0
    let color = lut[idx];
    if (iso !== null && t === t) {
      const hit = selected(iso, t);
      if (iso.style === 'solid') {
        if (hit) color = solid;
      } else if (!hit) {
        color = ((255 << 24) | (idx << 16) | (idx << 8) | idx) >>> 0;
      }
    }
    view[i] = color;
  }
  if (!LITTLE_ENDIAN) {
    // Plataformas big-endian: reordena los bytes a R, G, B, A.
    for (let i = 0; i < view.length; i++) {
      const v = view[i];
      view[i] = ((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >> 8) & 0xff00) | (v >>> 24);
    }
  }
  return pixels;
}

export type AutoRangeMode =
  /** Mínimo y máximo de toda la imagen. */
  | { mode: 'full' }
  /** Percentiles (por defecto 1 % y 99 %): ignora píxeles extremos aislados. */
  | { mode: 'percentile'; low?: number; high?: number }
  /**
   * Solo el objeto: si la imagen tiene un fondo frío bien separado (el cielo detrás de una línea eléctrica),
   * la escala se ajusta a los objetos y el fondo queda saturado en el color más frío.
   */
  | { mode: 'object' };

const BINS = 2048;

interface Histogram {
  counts: Uint32Array;
  min: number;
  max: number;
  total: number;
}

function histogramOf(temps: Float32Array): Histogram | null {
  let min = Infinity;
  let max = -Infinity;
  let total = 0;
  for (let i = 0; i < temps.length; i++) {
    const t = temps[i];
    if (t !== t) continue;
    if (t < min) min = t;
    if (t > max) max = t;
    total++;
  }
  if (total === 0) return null;
  // El bin b cubre desde min + b·ancho hasta min + (b + 1)·ancho; la máxima cae en el último.
  const counts = new Uint32Array(BINS);
  const scale = max > min ? BINS / (max - min) : 0;
  for (let i = 0; i < temps.length; i++) {
    const t = temps[i];
    if (t === t) counts[Math.min(BINS - 1, ((t - min) * scale) | 0)]++;
  }
  return { counts, min, max, total };
}

function binValue(h: Histogram, bin: number): number {
  return h.min + ((bin + 0.5) / BINS) * (h.max - h.min);
}

/** Valor bajo el cual queda la fracción `fraction` de los píxeles, contando desde el bin `from`. */
function quantile(h: Histogram, fraction: number, from = 0, population = h.total): number {
  const target = fraction * population;
  let acc = 0;
  for (let b = from; b < BINS; b++) {
    acc += h.counts[b];
    if (acc >= target) return binValue(h, b);
  }
  return h.max;
}

/**
 * Umbral de Otsu entre dos poblaciones, con una medida de qué tan separadas están
 * (varianza entre clases / varianza total: 1 = perfectamente bimodal) y el valor medio de cada una.
 * @param from primer bin que se considera; los anteriores se ignoran
 */
function otsu(h: Histogram, from = 0): { bin: number; separation: number; meanBelow: number; meanAbove: number } {
  let total = 0;
  let sumAll = 0;
  for (let b = from; b < BINS; b++) {
    total += h.counts[b];
    sumAll += b * h.counts[b];
  }
  if (total === 0) return { bin: from, separation: 0, meanBelow: NaN, meanAbove: NaN };
  const meanAll = sumAll / total;
  let varAll = 0;
  for (let b = from; b < BINS; b++) varAll += h.counts[b] * (b - meanAll) ** 2;
  let best = 0;
  let first = from;
  let last = from;
  let bestMeans: [number, number] = [meanAll, meanAll];
  let w0 = 0;
  let sum0 = 0;
  for (let b = from; b < BINS - 1; b++) {
    w0 += h.counts[b];
    sum0 += b * h.counts[b];
    const w1 = total - w0;
    if (w0 === 0 || w1 === 0) continue;
    const m0 = sum0 / w0;
    const m1 = (sumAll - sum0) / w1;
    const between = w0 * w1 * (m0 - m1) ** 2;
    if (between > best) {
      best = between;
      first = b;
      last = b;
      bestMeans = [m0, m1];
    } else if (between === best) {
      // bins vacíos entre las dos poblaciones: cualquiera separa igual
      last = b;
    }
  }
  // Si entre las dos poblaciones hay un tramo vacío, el corte va al medio y no pegado a la más fría.
  return { bin: (first + last) >> 1, separation: varAll > 0 ? best / total / varAll : 0, meanBelow: binValue(h, bestMeans[0]), meanAbove: binValue(h, bestMeans[1]) };
}

/** Bin del histograma que contiene una temperatura. */
function binAt(h: Histogram, value: number): number {
  if (!(h.max > h.min)) return 0;
  return Math.min(BINS - 1, Math.max(0, Math.floor(((value - h.min) / (h.max - h.min)) * BINS)));
}

/**
 * Bin menos poblado entre dos temperaturas, con el histograma suavizado sobre cerca de 1 °C:
 * el fondo del valle que separa dos poblaciones. Si el mínimo se extiende por varios bins, su centro.
 */
function valleyBin(h: Histogram, low: number, high: number): number {
  const a = binAt(h, low);
  const b = binAt(h, high);
  if (b - a < 2) return a;
  const half = Math.max(1, Math.round((0.5 / (h.max - h.min)) * BINS));
  let min = Infinity;
  let first = a;
  let last = a;
  for (let i = a + 1; i < b; i++) {
    let sum = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(BINS - 1, i + half); k++) sum += h.counts[k];
    if (sum < min) {
      min = sum;
      first = i;
      last = i;
    } else if (sum === min && i === last + 1) {
      last = i;
    }
  }
  return (first + last) >> 1;
}

/** Mediana de los píxeles del interior del objeto: los que no tocan al fondo. null si son muy pocos. */
function interiorMedian(temps: Float32Array, width: number, height: number, cutoff: number): number | null {
  const mask = objectMask(temps, width, height, cutoff);
  const values: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i] === 2) values.push(temps[i]);
  if (values.length < Math.max(4, temps.length * 0.0002)) return null;
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

function widen(min: number, max: number): { min: number; max: number } {
  if (max - min >= 0.5) return { min, max };
  const mid = (min + max) / 2;
  return { min: mid - 0.25, max: mid + 0.25 };
}

/**
 * Límite inferior del rango de medición de estas cámaras (°C). Un objeto real no marca menos que esto;
 * el cielo despejado sí, así que lo que queda a este valor o por debajo es cielo.
 */
export const SKY_LIMIT = -20;
/** El cielo se reconoce cuando ocupa al menos esta fracción del cuadro. */
const SKY_MIN_FRACTION = 0.05;
/**
 * El corte automático entre cielo y objeto nunca se pone sobre este valor (°C): hacia el horizonte el
 * cielo se acerca a la temperatura del aire y ya no se distingue del suelo por temperatura.
 */
const SKY_CUTOFF_MAX = 0;

export interface ObjectProfile {
  /** true si la imagen tiene un fondo frío claramente separado del objeto. */
  hasBackground: boolean;
  /**
   * true si ese fondo es cielo: una parte apreciable del cuadro marca bajo el rango de la cámara.
   * Solo en ese caso el fondo se deja fuera de las mediciones sin que el usuario lo pida.
   */
  sky: boolean;
  /** Límite inferior del objeto, sin contar los píxeles de borde mezclados con el fondo. */
  min: number;
  /** Temperatura máxima (siempre el máximo real: un punto caliente puede ocupar muy pocos píxeles). */
  max: number;
  /** Temperatura típica del objeto. */
  median: number;
  /** Temperatura que separa el fondo del objeto; −Infinity si no hay un fondo separado. */
  cutoff: number;
}

/**
 * Separa el objeto del fondo. En una línea eléctrica vista contra el cielo, el cielo ocupa casi toda la
 * imagen y es mucho más frío: aquí se identifica para dejarlo fuera de la escala y de los promedios.
 *
 * Hay cielo cuando una parte apreciable del cuadro marca bajo el rango de la cámara. Pero el cielo no
 * termina ahí: hacia el horizonte sube varios grados, y los bordes de una estructura delgada (una torre
 * de celosía, un conductor) son píxeles mezclados de cielo y objeto que caen en cualquier punto
 * intermedio. Por eso el corte se busca en el valle que queda entre esa cola fría y el objeto resuelto.
 *
 * Sin cielo, dos poblaciones bien separadas pueden ser un equipo sobre un suelo más frío: sirve para la
 * escala de color, pero no se excluye de las mediciones por defecto.
 *
 * @param width con el ancho y el alto, la temperatura típica se toma del interior del objeto (los
 *              píxeles que no tocan al fondo); sin ellos, de todos los píxeles sobre el corte
 */
export function objectProfile(temps: Float32Array, width?: number, height?: number): ObjectProfile | null {
  const h = histogramOf(temps);
  if (!h) return null;
  const none: ObjectProfile = { hasBackground: false, sky: false, min: quantile(h, 0.01), max: h.max, median: quantile(h, 0.5), cutoff: -Infinity };

  let cold = 0;
  for (let i = 0; i < temps.length; i++) if (temps[i] <= SKY_LIMIT) cold++;
  if (cold >= h.total * SKY_MIN_FRACTION) {
    const limit = SKY_LIMIT + 0.01;
    const inRange = h.total - cold;
    if (h.max <= limit || inRange < Math.max(4, h.total * 0.0002)) return none;
    const limitBin = binAt(h, limit);
    // Entre lo que queda sobre el rango: ¿hay una cola fría separada del objeto?
    const split = otsu(h, limitBin);
    const separated = split.separation >= 0.7 && split.meanAbove - split.meanBelow >= 10;
    // Otsu tiende a cortar dentro de la población más ancha: el corte se lleva al fondo del valle entre las dos.
    const valley = h.min + ((valleyBin(h, split.meanBelow, split.meanAbove) + 1) / BINS) * (h.max - h.min);
    const cutoff = separated ? Math.min(valley, SKY_CUTOFF_MAX) : limit;
    const from = binAt(h, cutoff);
    let object = 0;
    for (let b = from; b < BINS; b++) object += h.counts[b];
    const interior = width && height ? interiorMedian(temps, width, height, cutoff) : null;
    return {
      hasBackground: true,
      sky: true,
      // La escala parte más abajo que el corte, para que las estructuras delgadas (casi puro borde) sigan a la
      // vista, pero no tanto como para que la franja del horizonte se lleve la mitad de la paleta.
      min: Math.max(quantile(h, 0.1, limitBin, inRange), cutoff - 0.6 * (h.max - cutoff)),
      max: h.max,
      median: interior ?? quantile(h, 0.5, from, object),
      cutoff,
    };
  }

  const { bin, separation } = otsu(h);
  let below = 0;
  for (let b = 0; b <= bin; b++) below += h.counts[b];
  const above = h.total - below;
  // Dos poblaciones claramente separadas, y la más caliente ocupa una parte apreciable de la imagen.
  if (separation > 0.8 && above > h.total * 0.01) {
    return { hasBackground: true, sky: false, min: quantile(h, 0.1, bin + 1, above), max: h.max, median: quantile(h, 0.5, bin + 1, above), cutoff: h.min + ((bin + 1) / BINS) * (h.max - h.min) };
  }
  return none;
}

/** Calcula una escala de color adecuada para la imagen. */
export function autoRange(temps: Float32Array, options: AutoRangeMode): { min: number; max: number } {
  if (options.mode === 'object') {
    const p = objectProfile(temps);
    return p ? widen(p.min, p.max) : { min: 0, max: 1 };
  }
  const h = histogramOf(temps);
  if (!h) return { min: 0, max: 1 };
  if (options.mode === 'full') {
    return h.max > h.min ? { min: h.min, max: h.max } : widen(h.min, h.max);
  }
  const low = (options.low ?? 1) / 100;
  const high = (options.high ?? 99) / 100;
  return widen(quantile(h, low), quantile(h, high));
}
