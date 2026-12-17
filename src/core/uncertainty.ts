import { makeConverter, type MeasureParams, type RadiometricModel } from './radiometry';
import { clampParams, type ParamLimits } from './rjpeg';

/**
 * Parámetros con que salen de fábrica las cámaras térmicas de DJI. Si el piloto no los cambia antes de
 * volar, quedan guardados así en cada imagen, sea cual sea la distancia o la temperatura real.
 */
export const FACTORY_PARAMS = { emissivity: 0.95, distance: 5, humidity: 50, reflected: 25 } as const;

/**
 * true si los parámetros son exactamente los de fábrica. La temperatura ambiente no se mira: las cámaras
 * que la usan la miden con su propio sensor.
 */
export function hasFactoryParams(params: MeasureParams): boolean {
  return (
    Math.abs(params.emissivity - FACTORY_PARAMS.emissivity) < 0.005 &&
    Math.abs(params.distance - FACTORY_PARAMS.distance) < 0.05 &&
    Math.abs(params.humidity - FACTORY_PARAMS.humidity) < 0.5 &&
    Math.abs(params.reflected - FACTORY_PARAMS.reflected) < 0.05
  );
}

/** Cuánto puede estar errado cada parámetro en una inspección normal. */
export interface ParamTolerance {
  /** Emisividad, en unidades (±0,05). */
  emissivity: number;
  /** Temperatura reflejada y ambiente, en °C. */
  reflected: number;
  /** Distancia, como fracción (0,25 = ±25 %). */
  distanceFraction: number;
  /** Humedad relativa, en puntos porcentuales. */
  humidity: number;
}

export const DEFAULT_TOLERANCE: ParamTolerance = { emissivity: 0.05, reflected: 5, distanceFraction: 0.25, humidity: 20 };

/** Lectura al bajar y al subir un parámetro, con los demás fijos. */
export type Swing = [low: number, high: number];

export interface ReadingSensitivity {
  /** Lectura con los parámetros dados (°C). */
  value: number;
  emissivity: Swing;
  reflected: Swing;
  distance: Swing;
  humidity: Swing;
  /** Menor y mayor lectura al combinar todas las variaciones a la vez. */
  low: number;
  high: number;
}

/**
 * Cuánto cambia una lectura si sus parámetros están algo errados. No es la exactitud de la cámara: es
 * lo que aporta no conocer bien la emisividad, la temperatura reflejada, la distancia y la humedad.
 * @param codes el píxel de la medición o, si promedia varios (un punto de 3×3), todos ellos
 */
export function readingSensitivity(
  model: RadiometricModel,
  params: MeasureParams,
  limits: ParamLimits,
  codes: number | ArrayLike<number>,
  tolerance: ParamTolerance = DEFAULT_TOLERANCE,
): ReadingSensitivity {
  const list = typeof codes === 'number' ? [codes] : Array.from(codes);
  const read = (p: MeasureParams) => {
    const convert = makeConverter(model, clampParams(p, limits));
    let sum = 0;
    for (const code of list) sum += convert(code);
    return list.length ? sum / list.length : NaN;
  };
  const vary = (sign: -1 | 1, which: Array<keyof ParamTolerance>): MeasureParams => {
    const p = { ...params };
    if (which.includes('emissivity')) p.emissivity += sign * tolerance.emissivity;
    if (which.includes('reflected')) {
      p.reflected += sign * tolerance.reflected;
      p.ambient += sign * tolerance.reflected;
    }
    if (which.includes('distanceFraction')) p.distance *= 1 + sign * tolerance.distanceFraction;
    if (which.includes('humidity')) p.humidity += sign * tolerance.humidity;
    return p;
  };
  const swing = (key: keyof ParamTolerance): Swing => [read(vary(-1, [key])), read(vary(1, [key]))];

  const value = read(params);
  const keys: Array<keyof ParamTolerance> = ['emissivity', 'reflected', 'distanceFraction', 'humidity'];
  let low = value;
  let high = value;
  // Todas las combinaciones de subir o bajar cada parámetro: la lectura no es lineal en ellos.
  for (let corner = 0; corner < 1 << keys.length; corner++) {
    let p = { ...params };
    keys.forEach((key, bit) => {
      const sign = corner & (1 << bit) ? 1 : -1;
      const moved = vary(sign, [key]);
      if (key === 'emissivity') p = { ...p, emissivity: moved.emissivity };
      else if (key === 'reflected') p = { ...p, reflected: moved.reflected, ambient: moved.ambient };
      else if (key === 'distanceFraction') p = { ...p, distance: moved.distance };
      else p = { ...p, humidity: moved.humidity };
    });
    const t = read(p);
    if (t < low) low = t;
    if (t > high) high = t;
  }
  return { value, emissivity: swing('emissivity'), reflected: swing('reflected'), distance: swing('distanceFraction'), humidity: swing('humidity'), low, high };
}

/**
 * Ancho mínimo, en píxeles, para que la cámara muestre la temperatura real de un objeto. Se mide a media
 * altura entre el objeto y lo que lo rodea, así que incluye el desenfoque propio de la óptica: un objeto
 * de 3 píxeles reales se ve de 3 o 4.
 */
export const MIN_RESOLVED_WIDTH = 4;

/** Contraste mínimo con el entorno (°C) para que tenga sentido hablar de bordes o de objetos angostos. */
const MIN_CONTRAST = 8;

/** Por qué la lectura de un píxel no es la temperatura del objeto. */
export type PixelIssue =
  /** El objeto es más angosto de lo que la cámara resuelve; `width` es su ancho a media altura, en píxeles. */
  | { kind: 'narrow'; width: number }
  /** El píxel está en un borde: mezcla la temperatura del objeto con la de lo que tiene al lado. */
  | { kind: 'edge' };

/**
 * Revisa si el píxel de una medición muestra de verdad la temperatura del objeto, mirando su entorno.
 *
 * Cada píxel de la cámara promedia lo que cae dentro de él. Si el objeto es más angosto que unos pocos
 * píxeles, ninguno queda lleno: todos mezclan objeto y fondo, y marcan menos que el objeto (si este es
 * el más caliente). Lo mismo pasa en los bordes de un objeto amplio. No depende de que haya cielo: un
 * conector caliente de 2 píxeles sobre un equipo tibio tampoco se resuelve.
 *
 * Solo se revisa lo que sobresale en caliente respecto de su entorno, que es lo que se busca en una
 * inspección; un punto puesto sobre el fondo (el cielo, por ejemplo) no se advierte.
 */
export function pixelIssue(temps: Float32Array, width: number, height: number, x: number, y: number): PixelIssue | null {
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const t = temps[y * width + x];
  if (t !== t) return null;
  const extreme = (radius: number, pick: (a: number, b: number) => number, start: number) => {
    let value = start;
    for (let cy = Math.max(0, y - radius); cy <= Math.min(height - 1, y + radius); cy++) {
      for (let cx = Math.max(0, x - radius); cx <= Math.min(width - 1, x + radius); cx++) {
        const v = temps[cy * width + cx];
        if (v === v) value = pick(value, v);
      }
    }
    return value;
  };
  const floor = extreme(5, Math.min, Infinity); // lo más frío en 11×11: el fondo local
  const peak = extreme(2, Math.max, -Infinity); // lo más caliente en 5×5: a qué pertenece el píxel (la óptica reparte un borde en 2 o 3 píxeles)
  const contrast = peak - floor;
  if (!(contrast >= MIN_CONTRAST)) return null;
  const level = (t - floor) / contrast;
  if (level < 0.25) return null; // el píxel es fondo
  if (level < 0.8) return { kind: 'edge' };
  // Ancho a media altura: el tramo más corto de píxeles sobre la mitad entre el fondo y esta lectura.
  const half = floor + (t - floor) / 2;
  const run = (dx: number, dy: number): number => {
    let count = 1;
    for (const sign of [-1, 1]) {
      let cx = x + sign * dx;
      let cy = y + sign * dy;
      while (count < 2 * MIN_RESOLVED_WIDTH && cx >= 0 && cy >= 0 && cx < width && cy < height && temps[cy * width + cx] >= half) {
        count++;
        cx += sign * dx;
        cy += sign * dy;
      }
    }
    return count;
  };
  // En horizontal y en vertical basta: una línea diagonal delgada también da tramos cortos en las dos, y
  // así la esquina de un objeto amplio no se confunde con algo angosto.
  const w = Math.min(run(1, 0), run(0, 1));
  return w < MIN_RESOLVED_WIDTH ? { kind: 'narrow', width: w } : null;
}
