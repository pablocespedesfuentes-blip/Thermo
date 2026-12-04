import type { JpegSegment } from './jpeg';

/** Metadatos de captura leídos del EXIF y del XMP que escribe el dron. */
export interface ImageMetadata {
  make?: string;
  model?: string;
  /** Versión de firmware de la cámara. */
  software?: string;
  /** Descripción de la imagen; DJI guarda aquí la paleta usada en vuelo. */
  description?: string;
  /** Fecha y hora de captura, hora local del dron, formato AAAA-MM-DDTHH:mm:ss. */
  dateTime?: string;
  /** Número de serie de la cámara. */
  serial?: string;
  /** Distancia focal en mm. */
  focalLength?: number;
  /** Distancia focal equivalente en 35 mm. */
  focalLength35?: number;
  gps?: { latitude: number; longitude: number; altitude?: number };
  /** Altura sobre el punto de despegue, en metros. */
  relativeAltitude?: number;
  /** Altitud sobre el nivel del mar, en metros. */
  absoluteAltitude?: number;
  gimbal?: { yaw: number; pitch: number; roll: number };
  flight?: { yaw: number; pitch: number; roll: number };
  /** Distancia medida por el telémetro láser al centro de la imagen, en metros. */
  lrfDistance?: number;
  /** Todos los campos `drone-dji:` del XMP, sin interpretar. */
  dji: Record<string, string>;
}

const APP1 = 0xe1;

function ascii(data: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = start; i < start + length && i < data.length; i++) {
    if (data[i] === 0) break;
    out += String.fromCharCode(data[i]);
  }
  return out.trim();
}

function matches(data: Uint8Array, text: string): boolean {
  if (data.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (data[i] !== text.charCodeAt(i)) return false;
  return true;
}

type TagValue = string | number[];

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

/** Lee un directorio TIFF (IFD) y devuelve sus etiquetas. Las entradas inválidas se omiten. */
function readIfd(tiff: DataView, offset: number, little: boolean): Map<number, TagValue> {
  const tags = new Map<number, TagValue>();
  if (offset <= 0 || offset + 2 > tiff.byteLength) return tags;
  const count = tiff.getUint16(offset, little);
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    if (entry + 12 > tiff.byteLength) break;
    const tag = tiff.getUint16(entry, little);
    const type = tiff.getUint16(entry + 2, little);
    const n = tiff.getUint32(entry + 4, little);
    const size = (TYPE_SIZE[type] ?? 0) * n;
    if (size === 0) continue;
    const at = size <= 4 ? entry + 8 : tiff.getUint32(entry + 8, little);
    if (at + size > tiff.byteLength) continue;
    if (type === 2) {
      const bytes = new Uint8Array(tiff.buffer, tiff.byteOffset + at, n);
      tags.set(tag, ascii(bytes, 0, n));
      continue;
    }
    const values: number[] = [];
    const limit = Math.min(n, 16);
    for (let k = 0; k < limit; k++) {
      switch (type) {
        case 1:
        case 7:
          values.push(tiff.getUint8(at + k));
          break;
        case 3:
          values.push(tiff.getUint16(at + k * 2, little));
          break;
        case 4:
          values.push(tiff.getUint32(at + k * 4, little));
          break;
        case 9:
          values.push(tiff.getInt32(at + k * 4, little));
          break;
        case 5: {
          const den = tiff.getUint32(at + k * 8 + 4, little);
          values.push(den === 0 ? NaN : tiff.getUint32(at + k * 8, little) / den);
          break;
        }
        case 10: {
          const den = tiff.getInt32(at + k * 8 + 4, little);
          values.push(den === 0 ? NaN : tiff.getInt32(at + k * 8, little) / den);
          break;
        }
        default:
          break;
      }
    }
    tags.set(tag, values);
  }
  return tags;
}

function str(tags: Map<number, TagValue>, tag: number): string | undefined {
  const v = tags.get(tag);
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(tags: Map<number, TagValue>, tag: number): number | undefined {
  const v = tags.get(tag);
  return Array.isArray(v) && Number.isFinite(v[0]) ? v[0] : undefined;
}

/** "2024:03:15 10:42:05" → "2024-03-15T10:42:05" */
function isoDate(exifDate: string | undefined): string | undefined {
  const m = exifDate?.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : undefined;
}

function degrees(tags: Map<number, TagValue>, valueTag: number, refTag: number, negative: string): number | undefined {
  const v = tags.get(valueTag);
  if (!Array.isArray(v) || v.length < 3 || v.some((x) => !Number.isFinite(x))) return undefined;
  const deg = v[0] + v[1] / 60 + v[2] / 3600;
  return str(tags, refTag)?.toUpperCase() === negative ? -deg : deg;
}

function readExif(payload: Uint8Array, meta: ImageMetadata): void {
  const tiffStart = 6;
  if (payload.length < tiffStart + 8) return;
  const tiff = new DataView(payload.buffer, payload.byteOffset + tiffStart, payload.byteLength - tiffStart);
  const order = tiff.getUint16(0, false);
  if (order !== 0x4949 && order !== 0x4d4d) return;
  const little = order === 0x4949;
  const ifd0 = readIfd(tiff, tiff.getUint32(4, little), little);
  // Un archivo puede traer más de un bloque EXIF: al guardarlo, DJI Thermal Analysis Tool agrega uno
  // pequeño después del de la cámara. Vale el primer valor encontrado; los bloques siguientes solo completan.
  meta.description ??= str(ifd0, 0x010e);
  meta.make ??= str(ifd0, 0x010f);
  meta.model ??= str(ifd0, 0x0110);
  meta.software ??= str(ifd0, 0x0131);
  let date = isoDate(str(ifd0, 0x0132));

  const exifOffset = num(ifd0, 0x8769);
  if (exifOffset !== undefined) {
    const exif = readIfd(tiff, exifOffset, little);
    date = isoDate(str(exif, 0x9003)) ?? date;
    meta.focalLength ??= num(exif, 0x920a);
    meta.focalLength35 ??= num(exif, 0xa405);
    meta.serial ??= str(exif, 0xa431);
  }
  meta.dateTime ??= date;

  const gpsOffset = num(ifd0, 0x8825);
  if (gpsOffset !== undefined && !meta.gps) {
    const gps = readIfd(tiff, gpsOffset, little);
    const latitude = degrees(gps, 0x0002, 0x0001, 'S');
    const longitude = degrees(gps, 0x0004, 0x0003, 'W');
    if (latitude !== undefined && longitude !== undefined && (latitude !== 0 || longitude !== 0)) {
      let altitude = num(gps, 0x0006);
      if (altitude !== undefined && num(gps, 0x0005) === 1) altitude = -altitude;
      meta.gps = altitude === undefined ? { latitude, longitude } : { latitude, longitude, altitude };
    }
  }
}

function xmpNumber(dji: Record<string, string>, key: string): number | undefined {
  const raw = dji[key];
  if (raw === undefined) return undefined;
  const v = Number.parseFloat(raw);
  return Number.isFinite(v) ? v : undefined;
}

function readXmp(payload: Uint8Array, meta: ImageMetadata): void {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(payload);
  // DJI escribe los campos como atributos (drone-dji:Clave="valor"); algunos programas los reescriben como elementos.
  for (const m of text.matchAll(/drone-dji:([A-Za-z0-9_]+)\s*=\s*"([^"]*)"/g)) meta.dji[m[1]] = m[2];
  for (const m of text.matchAll(/<drone-dji:([A-Za-z0-9_]+)>([^<]*)<\/drone-dji:\1>/g)) meta.dji[m[1]] = m[2].trim();

  const dji = meta.dji;
  meta.relativeAltitude = xmpNumber(dji, 'RelativeAltitude');
  meta.absoluteAltitude = xmpNumber(dji, 'AbsoluteAltitude');
  const triple = (prefix: string) => {
    const yaw = xmpNumber(dji, `${prefix}YawDegree`);
    const pitch = xmpNumber(dji, `${prefix}PitchDegree`);
    const roll = xmpNumber(dji, `${prefix}RollDegree`);
    return yaw === undefined && pitch === undefined && roll === undefined
      ? undefined
      : { yaw: yaw ?? 0, pitch: pitch ?? 0, roll: roll ?? 0 };
  };
  meta.gimbal = triple('Gimbal');
  meta.flight = triple('Flight');

  const lrf = xmpNumber(dji, 'LRFTargetDistance');
  const status = dji.LRFStatus?.toLowerCase();
  if (lrf !== undefined && lrf > 0 && (status === undefined || status === 'normal')) meta.lrfDistance = lrf;

  if (!meta.gps) {
    const latitude = xmpNumber(dji, 'GpsLatitude');
    // algunos firmwares escriben "GpsLongtitude" (sic)
    const longitude = xmpNumber(dji, 'GpsLongitude') ?? xmpNumber(dji, 'GpsLongtitude');
    if (latitude !== undefined && longitude !== undefined && (latitude !== 0 || longitude !== 0)) {
      meta.gps = { latitude, longitude };
    }
  }
}

/** Quita las claves sin valor para que el resultado sea fácil de comparar y serializar. */
function compact(meta: ImageMetadata): ImageMetadata {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) if (v !== undefined) out[k] = v;
  return out as unknown as ImageMetadata;
}

/** Lee los metadatos de captura. Nunca lanza: lo que no se puede leer simplemente queda sin valor. */
export function readMetadata(segments: JpegSegment[]): ImageMetadata {
  const meta: ImageMetadata = { dji: {} };
  for (const seg of segments) {
    if (seg.marker !== APP1) continue;
    try {
      if (matches(seg.data, 'Exif\0\0')) readExif(seg.data, meta);
      else if (matches(seg.data, 'http://ns.adobe.com/xap/1.0/')) readXmp(seg.data, meta);
    } catch {
      // metadatos dañados: se ignoran, la termografía igual se puede medir
    }
  }
  return compact(meta);
}
