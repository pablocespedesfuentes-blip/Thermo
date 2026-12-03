/**
 * Modelo radiométrico de la familia "IIRP" de DJI (Mavic 3T, Matrice 30T, H20N, Mavic 2 Enterprise Advanced...).
 *
 * El archivo guarda, para cada píxel, la temperatura aparente de cuerpo negro (K × 64). Para obtener la
 * temperatura real del objeto se descuenta la radiación que no viene de él, usando potencia radiante ∝ T⁴:
 *
 *   W_medida = ε·τ·W_objeto + (1 − ε)·τ·W_reflejada + (1 − τ)·W_aire
 *
 * donde ε es la emisividad del objeto y τ la transmisión de la atmósfera, que la cámara trae tabulada
 * (según temperatura y distancia) dentro del propio archivo y que se ajusta por humedad.
 *
 * El procedimiento numérico (dos pasadas, tabla Q14, redondeos en precisión simple) sigue el comportamiento
 * del Thermal SDK de DJI tal como lo documentan los proyectos abiertos dji-thermal-cli y
 * dji-thermal-measurement. Las pruebas de este repositorio comparan el resultado, bit a bit, con las
 * huellas que dji-thermal-cli registró contra el SDK v1.8.
 */

/** Parámetros de medición que el usuario puede ajustar. */
export interface MeasureParams {
  /** Emisividad del objeto, 0,10 a 1,00. */
  emissivity: number;
  /** Distancia al objeto, en metros. */
  distance: number;
  /** Humedad relativa del aire, en porcentaje (1 a 100). */
  humidity: number;
  /** Temperatura reflejada, en °C. En cámaras sin ambiente separado también hace de temperatura del aire. */
  reflected: number;
  /** Temperatura del aire, en °C. Solo la usan las cámaras con ambiente separado (H30T, M4T). */
  ambient: number;
}

/** Tabla de transmisión atmosférica guardada por la cámara, en punto fijo Q14 (16384 = 1,0). */
export interface TransmissionGrid {
  /** Eje de filas: temperatura en kelvin, creciente. */
  temperatures: Float64Array;
  /** Eje de columnas: distancia en metros, creciente. */
  distances: Float64Array;
  /** Valores por filas (temperatura) y columnas (distancia). */
  values: Uint16Array;
}

export interface RadiometricModel {
  /** Tabla de transmisión; null si el archivo no la trae (se asume transmisión 1). */
  grid: TransmissionGrid | null;
  /** Versión de la corrección por humedad (0 = desactivada). */
  humidityVersion: 0 | 1 | 2 | 3;
  /** true si la ecuación descuenta por separado la radiación reflejada y la del aire. */
  reflectionTerm: boolean;
  /** true si la temperatura del aire es un parámetro propio; si no, se usa la temperatura reflejada. */
  ambientParam: boolean;
  /**
   * true si la cámara remapea la emisividad con una tabla interna de DJI que Thermo no incluye.
   * En ese caso el resultado es una aproximación.
   */
  emissivityTable: boolean;
}

export const KELVIN = 273.15;
export const Q14_ONE = 16384;
/** Cantidad de códigos crudos distintos (14 bits). */
export const CODE_COUNT = 1 << 14;
/** Límites aceptados para la emisividad. */
export const EMISSIVITY_MIN = 0.1;
export const EMISSIVITY_MAX = 1;

const f32 = Math.fround;

/** Índice de la celda de la tabla que contiene a x, con la tolerancia de 0,0001 que usa el SDK. */
function axisIndex(x: number, axis: Float64Array): number {
  const n = axis.length;
  if (x < axis[0]) return 0;
  if (x >= axis[n - 1]) return n - 1;
  let k = 0;
  while (k < n && axis[k] - 0.0001 < x) k++;
  return Math.max(k - 1, 0);
}

/** Transmisión atmosférica Q14 para una temperatura (K) y una distancia (m), interpolada en la tabla. */
export function transmissionQ14(grid: TransmissionGrid | null, kelvin: number, distance: number): number {
  if (!grid) return Q14_ONE;
  const { temperatures: tg, distances: dg, values } = grid;
  const nt = tg.length;
  const nd = dg.length;
  const x = kelvin;
  const y = distance;
  const i = axisIndex(x, tg);
  const j = axisIndex(y, dg);
  const c00 = values[j + i * nd];
  if (i < nt - 1) {
    const c10 = values[j + (i + 1) * nd];
    if (j < nd - 1) {
      const c01 = values[j + 1 + i * nd];
      const c11 = values[j + 1 + (i + 1) * nd];
      const area = Math.abs(dg[j + 1] - dg[j]) * Math.abs(tg[i + 1] - tg[i]);
      const v =
        c00 * (((dg[j + 1] - y) * (tg[i + 1] - x)) / area) +
        c01 * (((y - dg[j]) * (tg[i + 1] - x)) / area) +
        c10 * (((dg[j + 1] - y) * (x - tg[i])) / area) +
        c11 * (((y - dg[j]) * (x - tg[i])) / area) +
        0.5;
      return Math.trunc(v) & 0xffff;
    }
    const span = Math.abs(tg[i + 1] - tg[i]);
    return Math.trunc(c10 * ((x - tg[i]) / span) + c00 * ((tg[i + 1] - x) / span)) & 0xffff;
  }
  if (j < nd - 1) {
    // Última fila de temperatura: el SDK pondera dos veces la misma celda.
    const span = Math.abs(dg[j + 1] - dg[j]);
    return Math.trunc(c00 * ((y - dg[j]) / span) + c00 * ((dg[j + 1] - y) / span)) & 0xffff;
  }
  return c00;
}

/**
 * Transmisión Q14 corregida por humedad.
 * @param version versión de la corrección (0 = sin corrección)
 * @param celsius temperatura estimada del objeto en la primera pasada (°C)
 * @param tau transmisión Q14 leída de la tabla
 * @param distance distancia en metros
 * @param humidityFraction humedad relativa como fracción (0–1)
 * @param airCelsius temperatura del aire en °C
 */
export function humidityTau(
  version: number,
  celsius: number,
  tau: number,
  distance: number,
  humidityFraction: number,
  airCelsius: number,
): number {
  if (version !== 1 && version !== 2 && version !== 3) return tau;
  // Presión parcial de vapor de agua (Pa), fórmula de Magnus; el SDK la acota y la trunca a entero.
  let vapor = f32(humidityFraction * 611.2 * Math.exp(17.67 * (airCelsius / (243.5 + airCelsius))));
  vapor = f32(Math.min(Math.max(vapor, 800), version === 1 ? 3000 : 4000));
  const kelvin = f32(f32(celsius) + KELVIN);
  let coef: number;
  if (kelvin < KELVIN) coef = 0;
  else if (kelvin < 410.15) coef = f32((Math.pow(410.15 / kelvin, 4) - 1) * 0.01 - 0.04);
  else if (kelvin < 1273.1501) coef = f32((Math.pow(kelvin / 410.15, 4) - 1) * -0.003 - 0.04);
  else coef = 0;
  if (version === 2) coef = f32(0.6 * coef);
  else if (version === 3) coef = f32(0.3 * coef);
  let dist = Math.max(Math.min(distance, 1000), 1);
  if (version !== 1 && dist > 10) dist = 10;
  const base = f32(f32(Math.trunc(vapor)) / f32(1425));
  const factor = Math.pow(base, Math.log(f32(dist)) * 1.4427 * coef);
  return Math.trunc(f32(f32(tau) * f32(factor))) & 0xffff;
}

/**
 * Temperatura real del objeto (K) a partir de la temperatura aparente, en doble precisión.
 * Es la ecuación física del modelo; `buildTemperatureLut` la aplica con los redondeos del SDK.
 */
export function objectKelvin(
  apparentK: number,
  emissivity: number,
  tau: number,
  reflectedK: number,
  airK: number,
): number {
  const radiance = apparentK ** 4 - (1 - emissivity) * tau * reflectedK ** 4 - (1 - tau) * airK ** 4;
  if (!(radiance > 0)) return 0;
  return Math.sqrt(Math.sqrt(radiance / (emissivity * tau)));
}

/**
 * Devuelve la función que convierte un código crudo de 14 bits (palabra de 16 bits >> 2) en temperatura (°C)
 * con los parámetros indicados.
 *
 * Los píxeles sin radiación atribuible al objeto valen −273,15 °C (igual que el SDK); si la tabla de
 * calibración da transmisión cero el resultado es NaN.
 */
export function makeConverter(model: RadiometricModel, params: MeasureParams): (code: number) => number {
  const ems = f32(params.emissivity);
  const dist = f32(params.distance);
  const hum = f32(f32(params.humidity) / 100);
  const refl = f32(params.reflected);
  const air = model.ambientParam ? f32(params.ambient) : refl;
  const airPow = Math.pow(air + KELVIN, 4);
  const reflPow = Math.pow(refl + KELVIN, 4);
  const { grid, humidityVersion, reflectionTerm } = model;

  const readTau = (celsius: number): number => transmissionQ14(grid, f32(f32(celsius) + KELVIN), dist);

  const correct = (celsius: number, tau: number): number => {
    if (ems < 0.0001 || tau === 0) return NaN;
    const a = Math.pow(f32(celsius + KELVIN), 4);
    let v: number;
    if (reflectionTerm) {
      v = a - (reflPow * (1 - ems) * tau) / Q14_ONE - airPow * (1 - tau / Q14_ONE);
    } else {
      v = a - airPow * (1 - (tau * ems) / Q14_ONE);
    }
    if (!(v > 0)) v = 0;
    const kelvin = f32(Math.sqrt(Math.sqrt(v / f32(f32(f32(tau) * ems) / Q14_ONE))));
    return f32(kelvin - KELVIN);
  };

  return (code) => {
    const apparent = f32(code * 0.0625 - KELVIN);
    // Primera pasada con la transmisión a temperatura aparente; segunda, con la temperatura estimada.
    const first = correct(apparent, readTau(apparent));
    if (Number.isNaN(first)) return NaN;
    return correct(apparent, humidityTau(humidityVersion, first, readTau(first), dist, hum, air));
  };
}

/**
 * Tabla de conversión: la temperatura en °C de cada uno de los 16 384 códigos crudos.
 * Convertir una imagen completa es después una consulta por píxel.
 */
export function buildTemperatureLut(model: RadiometricModel, params: MeasureParams): Float32Array {
  const lut = new Float32Array(CODE_COUNT);
  const convert = makeConverter(model, params);
  for (let code = 0; code < CODE_COUNT; code++) lut[code] = convert(code);
  return lut;
}

/**
 * Emisividad con la que una medición marcaría una temperatura conocida (por ejemplo, medida con un
 * termómetro de contacto o sobre un trozo de cinta de emisividad conocida).
 * @param codes el píxel de la medición o, si promedia varios (un punto de 3×3 o 5×5), todos ellos:
 *              se ajusta el promedio, que es el valor que la medición muestra
 * @returns la emisividad entre 0,10 y 1,00, o null si ninguna da esa temperatura
 */
export function solveEmissivity(model: RadiometricModel, params: MeasureParams, codes: number | ArrayLike<number>, targetCelsius: number): number | null {
  const list = typeof codes === 'number' ? [codes] : Array.from(codes);
  if (list.length === 0) return null;
  const at = (emissivity: number) => {
    const convert = makeConverter(model, { ...params, emissivity });
    let sum = 0;
    for (const code of list) sum += convert(code);
    return sum / list.length;
  };
  let lo = EMISSIVITY_MIN;
  let hi = EMISSIVITY_MAX;
  const tLo = at(lo);
  const tHi = at(hi);
  if (Number.isNaN(tLo) || Number.isNaN(tHi)) return null;
  if (targetCelsius < Math.min(tLo, tHi) || targetCelsius > Math.max(tLo, tHi)) return null;
  // La temperatura es monótona en la emisividad; el sentido depende de si el objeto es más caliente que su entorno.
  const increasing = tHi > tLo;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    const below = at(mid) < targetCelsius;
    if (below === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Sube al piso indicado las temperaturas que queden por debajo (modifica el arreglo y lo devuelve). */
export function applyFloor(temps: Float32Array, floorCelsius: number): Float32Array {
  for (let i = 0; i < temps.length; i++) if (temps[i] < floorCelsius) temps[i] = floorCelsius;
  return temps;
}

/** Aplica la tabla de conversión a todos los píxeles crudos (palabras de 16 bits). */
export function applyLut(raw: Uint16Array, lut: Float32Array, out?: Float32Array): Float32Array {
  const temps = out ?? new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) temps[i] = lut[raw[i] >> 2];
  return temps;
}
