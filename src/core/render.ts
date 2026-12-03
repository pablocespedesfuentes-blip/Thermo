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
  const counts = new Uint32Array(BINS);
  const scale = max > min ? (BINS - 1) / (max - min) : 0;
  for (let i = 0; i < temps.length; i++) {
    const t = temps[i];
    if (t === t) counts[((t - min) * scale) | 0]++;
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
 * (varianza entre clases / varianza total: 1 = perfectamente bimodal).
 */
function otsu(h: Histogram): { bin: number; separation: number } {
  let sumAll = 0;
  for (let b = 0; b < BINS; b++) sumAll += b * h.counts[b];
  const meanAll = sumAll / h.total;
  let varAll = 0;
  for (let b = 0; b < BINS; b++) varAll += h.counts[b] * (b - meanAll) ** 2;
  let best = 0;
  let bestBin = 0;
  let w0 = 0;
  let sum0 = 0;
  for (let b = 0; b < BINS - 1; b++) {
    w0 += h.counts[b];
    sum0 += b * h.counts[b];
    const w1 = h.total - w0;
    if (w0 === 0 || w1 === 0) continue;
    const between = w0 * w1 * (sum0 / w0 - (sumAll - sum0) / w1) ** 2;
    if (between > best) {
      best = between;
      bestBin = b;
    }
  }
  return { bin: bestBin, separation: varAll > 0 ? best / h.total / varAll : 0 };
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
/** Aunque la imagen sea bimodal, el corte entre cielo y objeto nunca se pone sobre este valor (°C). */
const SKY_CUTOFF_MAX = -5;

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
 * Hay dos formas de encontrar un fondo:
 * - por rango: si parte del cuadro marca bajo el rango de la cámara, eso es cielo, por delgado que sea
 *   el objeto (un conductor a mitad de vano ocupa menos del 1 % de la imagen);
 * - por forma del histograma: dos poblaciones bien separadas. Sin cielo, puede ser un equipo sobre un
 *   suelo más frío; sirve para la escala de color, pero no se excluye de las mediciones por defecto.
 */
export function objectProfile(temps: Float32Array): ObjectProfile | null {
  const h = histogramOf(temps);
  if (!h) return null;
  const none: ObjectProfile = { hasBackground: false, sky: false, min: quantile(h, 0.01), max: h.max, median: quantile(h, 0.5), cutoff: -Infinity };
  const { bin, separation } = otsu(h);
  let below = 0;
  for (let b = 0; b <= bin; b++) below += h.counts[b];
  const above = h.total - below;
  // Dos poblaciones claramente separadas, y la más caliente ocupa una parte apreciable de la imagen.
  const bimodal = separation > 0.8 && above > h.total * 0.01;
  const otsuCutoff = h.min + ((bin + 1) / BINS) * (h.max - h.min);

  let cold = 0;
  for (let i = 0; i < temps.length; i++) if (temps[i] <= SKY_LIMIT) cold++;
  if (cold >= h.total * SKY_MIN_FRACTION) {
    // Si el histograma separa justamente el cielo, se usa ese corte, que deja fuera más píxeles mezclados.
    // Si separa otra cosa (suelo y un equipo muy caliente), el cielo es solo lo que está bajo el rango.
    const byShape = bimodal && otsuCutoff > SKY_LIMIT && otsuCutoff <= SKY_CUTOFF_MAX;
    const cutoff = byShape ? otsuCutoff : SKY_LIMIT + 0.01;
    const from = byShape ? bin + 1 : Math.min(BINS - 1, Math.max(0, Math.floor(((cutoff - h.min) / (h.max - h.min)) * BINS)));
    const object = byShape ? above : h.total - cold;
    if (h.max <= cutoff || object < Math.max(4, h.total * 0.0002)) return none;
    return {
      hasBackground: true,
      sky: true,
      // En estructuras delgadas muchos píxeles son mezcla de objeto y cielo: se dejan bajo la escala.
      min: quantile(h, 0.1, from, object),
      max: h.max,
      median: quantile(h, 0.5, from, object),
      cutoff,
    };
  }
  if (bimodal) {
    return { hasBackground: true, sky: false, min: quantile(h, 0.1, bin + 1, above), max: h.max, median: quantile(h, 0.5, bin + 1, above), cutoff: otsuCutoff };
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
