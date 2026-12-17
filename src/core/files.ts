/** Tipo de imagen según la letra final del nombre que pone el dron. */
export type DjiImageKind = 'thermal' | 'wide' | 'zoom' | 'unknown';

export interface DjiName {
  /** Parte común a las imágenes de una misma captura (fecha, hora y secuencia); null si el nombre no la trae. */
  key: string | null;
  kind: DjiImageKind;
  /** Número de secuencia de la captura; null si el nombre no trae fecha. */
  sequence: number | null;
  /** Fecha y hora del nombre, en milisegundos; solo sirve para comparar nombres entre sí. */
  time: number | null;
}

const KIND: Record<string, DjiImageKind> = { T: 'thermal', R: 'thermal', V: 'wide', W: 'wide', Z: 'zoom' };

/**
 * Interpreta un nombre de archivo DJI.
 * Formato actual: DJI_AAAAMMDDhhmmss_0001_T.JPG (T térmica, V/W gran angular, Z zoom).
 * Formato antiguo: DJI_0001_R.JPG, sin fecha: no sirve para emparejar.
 */
export function parseDjiName(name: string): DjiName {
  const modern = name.match(/^(DJI_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_(\d{3,5}))_([A-Za-z])(?:[_-][^.]*)?\.jpe?g$/i);
  if (modern) {
    const [, key, y, mo, d, h, mi, sec, sequence, letter] = modern;
    return {
      key,
      kind: KIND[letter.toUpperCase()] ?? 'unknown',
      sequence: Number(sequence),
      time: Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec)),
    };
  }
  const legacy = name.match(/^DJI_\d{3,5}_([A-Za-z])\.jpe?g$/i);
  return { key: null, kind: legacy ? (KIND[legacy[1].toUpperCase()] ?? 'unknown') : 'unknown', sequence: null, time: null };
}

/** Clave para emparejar una térmica con sus fotos visibles. */
export function pairKey(name: string): string | null {
  return parseDjiName(name).key;
}

/**
 * Diferencia máxima entre la hora del nombre de una termografía y la de su foto visible, en segundos.
 * El dron graba las dos imágenes de una captura una tras otra: el nombre de la segunda suele traer un
 * segundo más que el de la primera.
 */
export const PAIR_TOLERANCE_S = 3;

/**
 * Entre varias fotos visibles, elige la que corresponde a una termografía: mismo número de secuencia y
 * hora del nombre casi igual. Si hay varias, la más cercana en el tiempo y, a igual distancia, el gran
 * angular (cubre todo el encuadre de la térmica; el zoom, solo una parte).
 * @returns la posición en `visibleNames`, o −1 si ninguna corresponde
 */
export function pickVisible(thermalName: string, visibleNames: string[]): number {
  const thermal = parseDjiName(thermalName);
  if (thermal.sequence === null || thermal.time === null) return -1;
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < visibleNames.length; i++) {
    const v = parseDjiName(visibleNames[i]);
    if (v.sequence !== thermal.sequence || v.time === null || v.kind === 'thermal') continue;
    const apart = Math.abs(v.time - thermal.time) / 1000;
    if (apart > PAIR_TOLERANCE_S) continue;
    const score = apart * 2 + (v.kind === 'wide' ? 0 : 1);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export interface Frame35 {
  width: number;
  height: number;
  /** Distancia focal equivalente en 35 mm, si se conoce. */
  focal35?: number;
}

/** Dónde dibujar la foto visible, en coordenadas de la termografía: esquina superior izquierda y escala. */
export interface Placement {
  dx: number;
  dy: number;
  /** Píxeles térmicos por cada píxel de la foto. */
  scale: number;
}

/**
 * Corrección de la ubicación estimada por focales para un modelo de dron, medida con pares reales.
 * La cámara térmica y la gran angular no apuntan exactamente al mismo centro ni cubren exactamente el
 * ángulo que declaran sus focales equivalentes.
 */
interface FusionCalibration {
  /** Modelo de la cámara térmica, como viene en el archivo. */
  model: RegExp;
  /** Ancho de la foto visible y focal equivalente a los que se aplica. */
  visibleWidth: number;
  visibleFocal35: number;
  /** Factor sobre la escala estimada por focales. */
  scale: number;
  /** Dónde queda el centro de la termografía respecto del centro de la foto, en píxeles térmicos. */
  offsetX: number;
  offsetY: number;
}

/**
 * Mavic 3T: mediana de 21 pares con foto de 48 MP y de 3 pares con foto de 12 MP de un mismo dron,
 * registrados por correlación de bordes. Entre pares varía ±2 px y ±2 % de escala, y puede cambiar algo
 * de un dron a otro: es un mejor punto de partida, no un reemplazo del ajuste fino.
 */
const FUSION_CALIBRATIONS: FusionCalibration[] = [
  { model: /^M3T$/i, visibleWidth: 8000, visibleFocal35: 24, scale: 0.95, offsetX: -9.5, offsetY: 4 },
  { model: /^M3T$/i, visibleWidth: 4000, visibleFocal35: 24, scale: 0.87, offsetX: 9.3, offsetY: 1.5 },
];

/**
 * Ubicación inicial de la foto visible sobre la termografía. Si se conocen las dos focales equivalentes,
 * iguala el ángulo que cubre cada píxel (las cámaras del dron apuntan casi al mismo centro) y, para los
 * modelos calibrados, aplica la corrección medida; si no, ajusta la foto para que cubra la termografía
 * completa. Es un punto de partida: el ajuste fino es manual.
 */
export function fusionPlacement(thermal: Frame35 & { model?: string }, visible: Frame35): Placement {
  let scale: number;
  let offsetX = 0;
  let offsetY = 0;
  if (thermal.focal35 && visible.focal35) {
    scale = (thermal.focal35 * Math.hypot(thermal.width, thermal.height)) / (visible.focal35 * Math.hypot(visible.width, visible.height));
    const model = thermal.model ?? '';
    const cal = FUSION_CALIBRATIONS.find((c) => c.model.test(model) && c.visibleWidth === visible.width && c.visibleFocal35 === visible.focal35);
    if (cal) {
      scale *= cal.scale;
      offsetX = cal.offsetX;
      offsetY = cal.offsetY;
    }
  } else {
    scale = Math.max(thermal.width / visible.width, thermal.height / visible.height);
  }
  return { scale, dx: (thermal.width - visible.width * scale) / 2 - offsetX, dy: (thermal.height - visible.height * scale) / 2 - offsetY };
}

/** Orden de los archivos por nombre, con los números por su valor: «(7)» va antes que «(12)». */
export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, 'es', { numeric: true });
}
