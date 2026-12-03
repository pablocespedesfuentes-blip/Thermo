import { ThermoError } from './errors';
import { joinSegments, parseSegments, type JpegSegment } from './jpeg';
import {
  applyLut,
  buildTemperatureLut,
  type MeasureParams,
  type RadiometricModel,
  type TransmissionGrid,
} from './radiometry';

/** Familias de R-JPEG que DJI usa según la cámara. */
export type RjpegFamily = 'iirp' | 'iirp-legacy' | 'girp' | 'hirp' | 'dirp' | 'xts';

/** Rango [mínimo, máximo] que la cámara acepta para cada parámetro. */
export interface ParamLimits {
  emissivity: [number, number];
  distance: [number, number];
  humidity: [number, number];
  reflected: [number, number];
  ambient: [number, number];
}

/** Avisos sobre la exactitud del resultado. */
export type FrameWarning =
  /** El archivo no trae la tabla de transmisión atmosférica: se asume transmisión 1. */
  | 'no-calibration'
  /** La cámara corrige la emisividad con una tabla interna de DJI que Thermo no incluye. */
  | 'emissivity-table';

/** Una termografía decodificada: datos crudos más todo lo necesario para convertirlos a temperatura. */
export interface ThermalFrame {
  width: number;
  height: number;
  /** Palabras crudas de 16 bits, por filas. La temperatura aparente es (valor >> 2) / 16 kelvin. */
  raw: Uint16Array;
  family: 'iirp' | 'iirp-legacy';
  /** Versión de la cabecera térmica (0x200 en el Mavic 3T). */
  headerVersion: number;
  /** Versión de la tabla de calibración. */
  calibrationVersion: number;
  /** Modo de ganancia registrado por la cámara. */
  gain: number;
  model: RadiometricModel;
  /** Parámetros con los que la cámara guardó la imagen. */
  stored: MeasureParams;
  limits: ParamLimits;
  /** true si el resultado es una aproximación (ver warnings). */
  approximate: boolean;
  warnings: FrameWarning[];
}

const APP2 = 0xe2;
const APP3 = 0xe3;
const APP4 = 0xe4;
const APP5 = 0xe5;

const FAMILY_NAMES: Record<Exclude<RjpegFamily, 'iirp' | 'iirp-legacy'>, string> = {
  hirp: 'Matrice 3TD / Matrice 4T (formato hirp)',
  girp: 'Matrice 30T en modo de doble ganancia (formato girp)',
  dirp: 'Zenmuse H20T (formato dirp)',
  xts: 'Zenmuse XT S',
};

function startsWith(data: Uint8Array, bytes: number[], offset = 0): boolean {
  if (data.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) if (data[offset + i] !== bytes[i]) return false;
  return true;
}

function asciiAt(data: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = offset; i < offset + length && i < data.length; i++) out += String.fromCharCode(data[i]);
  return out;
}

const DJI_MAGIC = [0xff, 0xd2, 0xd1, 0xff];

/** Identifica la familia térmica de un JPEG, o null si no es un R-JPEG de DJI. */
export function detectFamily(segments: JpegSegment[]): RjpegFamily | null {
  if (segments.some((s) => s.marker === APP2 && asciiAt(s.data, 0, 4) === 'Plug')) return 'xts';
  const rawBytes = segments.reduce((n, s) => (s.marker === APP3 ? n + s.data.length : n), 0);
  for (const seg of segments) {
    if (seg.marker !== APP4) continue;
    if (startsWith(seg.data, DJI_MAGIC)) {
      const tag = asciiAt(seg.data, 4, 4);
      if (tag === 'iirp' || tag === 'girp' || tag === 'hirp') return tag;
    }
    if (startsWith(seg.data, [0xaa, 0x55, 0x12, 0x06])) return 'dirp';
    // Mavic 2 Enterprise Advanced: cabecera de 224 bytes sin etiqueta, con el nombre del sensor.
    if (seg.data.length === 224 && asciiAt(seg.data, 101, 8) === 'Mini_640' && rawBytes === 640 * 512 * 2) {
      return 'iirp-legacy';
    }
  }
  return null;
}

/** Eje construido con valores decimales exactos (entero / divisor), como los literales del SDK. */
function ladder(runs: Array<[start: number, step: number, last: number, divisor: number]>): Float64Array {
  const out: number[] = [];
  for (const [start, step, last, divisor] of runs) {
    for (let v = start; v <= last; v += step) out.push(v / divisor);
  }
  return Float64Array.from(out);
}

const DIST_NEAR: Array<[number, number, number, number]> = [
  [25, 5, 120, 100], // 0,25 … 1,20 m
  [13, 1, 20, 10], // 1,3 … 2,0 m
  [22, 2, 40, 10], // 2,2 … 4,0 m
  [45, 5, 80, 10], // 4,5 … 8,0 m
  [9, 1, 14, 1],
  [16, 2, 30, 1],
  [35, 5, 50, 1],
];
const DIST_FAR: Array<[number, number, number, number]> = [
  [60, 10, 100, 1],
  [120, 20, 300, 1],
  [350, 50, 500, 1],
  [600, 100, 1000, 1],
];

/** Ejes de la tabla de transmisión según la versión de calibración. */
function gridAxes(calibrationVersion: number): { temperatures: Float64Array; distances: Float64Array } {
  if (calibrationVersion < 0x40) {
    return { temperatures: ladder([[24815, 2500, 162315, 100]]), distances: ladder(DIST_NEAR) };
  }
  if (calibrationVersion < 0x101) {
    return { temperatures: ladder([[24815, 2500, 127315, 100]]), distances: ladder([...DIST_NEAR, ...DIST_FAR]) };
  }
  return {
    temperatures: ladder([
      [24815, 2500, 82315, 100],
      [87315, 5000, 187315, 100],
    ]),
    distances: ladder([...DIST_NEAR, ...DIST_FAR]),
  };
}

function u16At(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8);
}

function toU16(bytes: Uint8Array): Uint16Array {
  const out = new Uint16Array(bytes.length >> 1);
  for (let i = 0, j = 0; i < out.length; i++, j += 2) out[i] = bytes[j] | (bytes[j + 1] << 8);
  return out;
}

function decodeIirp(segments: JpegSegment[], family: 'iirp' | 'iirp-legacy'): ThermalFrame {
  const header = segments.find((s) => s.marker === APP4)!.data;
  const calibrationSegment = segments.find((s) => s.marker === APP5);
  const tagged = family === 'iirp';
  const base = tagged ? 0x20 : 0;
  if (header.length < base + 0x80 || !calibrationSegment) {
    throw new ThermoError('corrupt', 'La cabecera térmica del archivo está incompleta.');
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const fieldAir = view.getFloat32(base, true);
  const fieldDistance = view.getFloat32(base + 4, true);
  const fieldEmissivity = view.getFloat32(base + 8, true);
  const fieldHumidity = view.getFloat32(base + 12, true);
  const fieldReflected = view.getFloat32(base + 16, true);

  const block = base + 0x60;
  const gain = header[block];
  let headerVersion = 0x100;
  let width = 640;
  let height = 512;
  if (tagged) {
    if (header.length < block + 0x21) {
      throw new ThermoError('corrupt', 'La cabecera térmica del archivo está incompleta.');
    }
    headerVersion = view.getUint32(block + 0x19, true);
    width = view.getUint16(block + 0x1d, true);
    height = view.getUint16(block + 0x1f, true);
  }
  if (gain === 3) {
    throw new ThermoError(
      'unsupported',
      'La imagen fue tomada en un modo de ganancia que no permite medir temperatura.',
      'iirp gain=3',
    );
  }
  if (tagged && headerVersion === 0x40300 && [5, 12].includes(u16At(header, 94))) {
    throw new ThermoError(
      'unsupported',
      'Las imágenes de esta cámara (Matrice 5T) todavía no se pueden medir en Thermo.',
      'iirp snr',
    );
  }
  if (width === 0 || height === 0) {
    throw new ThermoError('corrupt', 'La cabecera térmica declara un tamaño de imagen inválido.');
  }
  const rawBytes = joinSegments(segments, APP3);
  if (rawBytes.length !== width * height * 2) {
    throw new ThermoError(
      'corrupt',
      'Los datos térmicos no coinciden con el tamaño de la imagen: el archivo está incompleto o dañado.',
      `${rawBytes.length} bytes para ${width}×${height}`,
    );
  }
  const raw = toU16(rawBytes);

  // --- tabla de transmisión atmosférica (APP5) ---
  const calibration = calibrationSegment.data;
  const warnings: FrameWarning[] = [];
  let distanceMax = 25;
  let table: Uint16Array | null = null;
  if (startsWith(calibration, [0xff, 0xff, 0xff, 0xff])) {
    // Bloque borrado: el SDK usa una tabla interna por defecto que Thermo no incluye.
    warnings.push('no-calibration');
  } else {
    const oldLayout = ((headerVersion - 0x100) & 0xfffffeff) === 0;
    const tauLength = oldLayout ? 0x1c00 : 0x1f00;
    if (!oldLayout && calibration.length >= 4) distanceMax = u16At(calibration, 2) > 0x3f ? 300 : 25;
    const padded = new Uint8Array(0x100 + 0x1f00);
    padded.set(calibration.subarray(0, Math.min(calibration.length, 0x100 + tauLength)));
    table = toU16(padded);
  }

  let calibrationVersion = 0;
  let emissivityOn = 0;
  let humidityOn = 0;
  let humidityVersion = 0;
  let reflectionOn = 0;
  let reflectionVersion = 0;
  let grid: TransmissionGrid | null = null;
  if (table) {
    let cells = table;
    if (table[2] === 0xffff && table[3] === 0xffff) {
      calibrationVersion = table[1];
      emissivityOn = table[4];
      humidityOn = table[6];
      humidityVersion = table[7];
      reflectionOn = table[10];
      reflectionVersion = table[11];
      cells = table.subarray(0x80);
    }
    const axes = gridAxes(calibrationVersion);
    const count = axes.temperatures.length * axes.distances.length;
    grid = { ...axes, values: cells.slice(0, count) };
  }
  if (calibrationVersion === 0x101) emissivityOn = 1;
  if (calibrationVersion < 0x102) [humidityOn, humidityVersion] = [1, 1];
  if (calibrationVersion === 0x110) [humidityOn, humidityVersion] = [1, 2];
  if ([0x104, 0x113, 0x116, 0x119].includes(calibrationVersion)) [humidityOn, humidityVersion] = [1, 3];
  if (humidityOn === 1 && (humidityVersion < 1 || humidityVersion > 3)) {
    throw new ThermoError('unsupported', 'El archivo usa una corrección de humedad desconocida.', `hum v${humidityVersion}`);
  }
  if (reflectionOn === 1 && reflectionVersion !== 1) {
    throw new ThermoError('unsupported', 'El archivo usa una corrección de reflexión desconocida.', `refl v${reflectionVersion}`);
  }
  if (emissivityOn === 1) warnings.push('emissivity-table');

  // Cabeceras "v0300" (H30T, M4T): la temperatura del aire es un parámetro propio.
  const ambientParam = tagged && (headerVersion & 0xfffeffff) !== 0x200 && headerVersion !== 0x20200;
  const model: RadiometricModel = {
    grid,
    humidityVersion: (humidityOn === 1 ? humidityVersion : 0) as 0 | 1 | 2 | 3,
    reflectionTerm: reflectionOn === 1,
    ambientParam,
    emissivityTable: emissivityOn === 1,
  };
  const stored: MeasureParams = {
    emissivity: fieldEmissivity,
    distance: fieldDistance,
    humidity: Math.fround(fieldHumidity * 100),
    // Sin ambiente separado, el cálculo usa como entorno el primer campo de temperatura.
    reflected: ambientParam ? fieldReflected : fieldAir,
    ambient: fieldAir,
  };
  const limits: ParamLimits = {
    emissivity: [Math.fround(0.1), 1],
    distance: [1, distanceMax],
    humidity: [1, 100],
    reflected: [-40, 100],
    ambient: [-40, 80],
  };
  return {
    width,
    height,
    raw,
    family,
    headerVersion,
    calibrationVersion,
    gain,
    model,
    stored,
    limits,
    approximate: warnings.length > 0,
    warnings,
  };
}

/**
 * Decodifica un R-JPEG de DJI. Lanza ThermoError si el archivo no es una termografía medible.
 */
export function decodeRjpeg(bytes: Uint8Array): ThermalFrame {
  return decodeSegments(parseSegments(bytes));
}

export function decodeSegments(segments: JpegSegment[]): ThermalFrame {
  const family = detectFamily(segments);
  if (family === null) {
    throw new ThermoError(
      'not-radiometric',
      'La imagen no trae datos térmicos. Puede ser una foto visible, o una termografía que fue recomprimida ' +
        '(por ejemplo al enviarla por mensajería). Usa el archivo original de la tarjeta.',
    );
  }
  if (family !== 'iirp' && family !== 'iirp-legacy') {
    throw new ThermoError(
      'unsupported',
      `Las imágenes de esta cámara todavía no se pueden medir en Thermo: ${FAMILY_NAMES[family]}.`,
      family,
    );
  }
  return decodeIirp(segments, family);
}

/** Temperaturas en °C de todos los píxeles, con los parámetros indicados. */
export function temperaturesFor(frame: ThermalFrame, params: MeasureParams, out?: Float32Array): Float32Array {
  return applyLut(frame.raw, buildTemperatureLut(frame.model, params), out);
}

/** Recorta los parámetros a los límites que acepta la cámara. */
export function clampParams(params: MeasureParams, limits: ParamLimits): MeasureParams {
  const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(Math.max(v, lo), hi);
  return {
    emissivity: clamp(params.emissivity, limits.emissivity),
    distance: clamp(params.distance, limits.distance),
    humidity: clamp(params.humidity, limits.humidity),
    reflected: clamp(params.reflected, limits.reflected),
    ambient: clamp(params.ambient, limits.ambient),
  };
}
