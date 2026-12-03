import { ThermoError } from './errors';

export interface JpegSegment {
  /** Segundo byte del marcador (0xE1 = APP1, 0xE3 = APP3, ...). */
  marker: number;
  /** Posición del marcador dentro del archivo. */
  offset: number;
  /** Carga útil del segmento, sin el marcador ni los dos bytes de longitud. Vista sobre el archivo original. */
  data: Uint8Array;
}

const SOI = 0xd8;
const SOS = 0xda;
const EOI = 0xd9;

/**
 * Lee los segmentos de cabecera de un JPEG, desde el inicio hasta el comienzo de los datos de imagen (SOS).
 * No decodifica la imagen: solo separa los bloques APPn, donde DJI guarda los datos térmicos.
 */
export function parseSegments(bytes: Uint8Array): JpegSegment[] {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) {
    throw new ThermoError('not-jpeg', 'El archivo no es una imagen JPEG.');
  }
  const segments: JpegSegment[] = [];
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      throw new ThermoError('corrupt', 'El archivo JPEG está dañado: se esperaba un marcador.', `posición ${pos}`);
    }
    const markerStart = pos;
    // Puede haber varios 0xFF de relleno antes del byte de marcador.
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === SOS || marker === EOI) break;
    if (pos + 2 > bytes.length) {
      throw new ThermoError('corrupt', 'El archivo JPEG está truncado.', `posición ${pos}`);
    }
    const length = (bytes[pos] << 8) | bytes[pos + 1];
    const end = pos + length;
    if (length < 2 || end > bytes.length) {
      throw new ThermoError('corrupt', 'El archivo JPEG está truncado o dañado.', `segmento en ${markerStart}`);
    }
    segments.push({ marker, offset: markerStart, data: bytes.subarray(pos + 2, end) });
    pos = end;
  }
  return segments;
}

/** Une las cargas útiles de todos los segmentos con el marcador indicado (DJI reparte los datos crudos en varios APP3). */
export function joinSegments(segments: JpegSegment[], marker: number): Uint8Array {
  const parts = segments.filter((s) => s.marker === marker);
  if (parts.length === 1) return parts[0].data;
  const total = parts.reduce((n, p) => n + p.data.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p.data, off);
    off += p.data.length;
  }
  return out;
}

/** Ancho y alto de la imagen, leídos del marcador SOF; null si no está entre los segmentos. */
export function jpegSize(segments: JpegSegment[]): { width: number; height: number } | null {
  for (const s of segments) {
    // SOF0…SOF15, salvo DHT (C4), JPG (C8) y DAC (CC)
    if (s.marker >= 0xc0 && s.marker <= 0xcf && s.marker !== 0xc4 && s.marker !== 0xc8 && s.marker !== 0xcc && s.data.length >= 5) {
      return { height: (s.data[1] << 8) | s.data[2], width: (s.data[3] << 8) | s.data[4] };
    }
  }
  return null;
}
