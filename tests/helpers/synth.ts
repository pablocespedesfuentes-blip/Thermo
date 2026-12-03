// Utilidades de prueba: construyen JPEG y R-JPEG sintéticos en memoria,
// para probar el lector sin depender de imágenes reales de DJI.

export function u16le(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setUint16(i * 2, values[i], true);
  return out;
}

export function f32le(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

export function segment(marker: number, payload: Uint8Array): Uint8Array {
  const len = payload.length + 2;
  if (len > 0xffff) throw new Error('payload demasiado grande para un segmento JPEG');
  return concat(Uint8Array.of(0xff, marker, len >> 8, len & 0xff), payload);
}

/** JPEG mínimo: SOI + segmentos + SOS vacío + EOI. */
export function buildJpeg(segments: Array<{ marker: number; payload: Uint8Array }>): Uint8Array {
  return concat(
    Uint8Array.of(0xff, 0xd8),
    ...segments.map((s) => segment(s.marker, s.payload)),
    Uint8Array.of(0xff, 0xda, 0x00, 0x02),
    Uint8Array.of(0xff, 0xd9),
  );
}

/** Ejes de la tabla de transmisión de la familia IIRP "legacy" (56 temperaturas × 64 distancias). */
export const LEGACY_ROWS = 56;
export const LEGACY_COLS = 64;

export interface SynthIirpOptions {
  width?: number;
  height?: number;
  /** Palabras crudas de 16 bits (K × 64). Largo = width × height. */
  raw: ArrayLike<number>;
  /** Parámetros guardados: [ambiente, distancia, emisividad, humedad(0–1), reflejada]. */
  params?: [number, number, number, number, number];
  /** Transmisión Q14 constante para toda la tabla (16384 = 1.0). */
  transmissionQ14?: number;
  /** Tabla de transmisión completa (filas × columnas), reemplaza a transmissionQ14. */
  table?: ArrayLike<number>;
  /** Versión de calibración (bytes 2–3 del APP5). */
  calibrationVersion?: number;
  /** Segmentos adicionales al inicio (EXIF, XMP...). */
  extra?: Array<{ marker: number; payload: Uint8Array }>;
}

/** R-JPEG sintético con el mismo diseño de segmentos que un Mavic 3T (APP3 crudo, APP4 "iirp", APP5 calibración). */
export function buildIirpRjpeg(opts: SynthIirpOptions): Uint8Array {
  const width = opts.width ?? 4;
  const height = opts.height ?? 2;
  if (opts.raw.length !== width * height) throw new Error('raw no coincide con width × height');
  const params = opts.params ?? [25, 5, 0.95, 0.5, 25];

  const header = new Uint8Array(256);
  header.set([0xff, 0xd2, 0xd1, 0xff], 0);
  header.set(ascii('iirp'), 4);
  header.set(f32le(params), 32);
  const hv = new DataView(header.buffer);
  hv.setUint32(153, 0x200, true);
  hv.setUint16(157, width, true);
  hv.setUint16(159, height, true);

  const tableLen = LEGACY_ROWS * LEGACY_COLS;
  const table = new Uint16Array(tableLen);
  if (opts.table) {
    if (opts.table.length !== tableLen) throw new Error('tabla de transmisión con tamaño incorrecto');
    table.set(opts.table as ArrayLike<number>);
  } else {
    table.fill(opts.transmissionQ14 ?? 16384);
  }
  const calib = new Uint8Array(256 + tableLen * 2);
  calib.fill(0xff, 0, 256);
  const cv = new DataView(calib.buffer);
  cv.setUint16(0, 0, true);
  cv.setUint16(2, opts.calibrationVersion ?? 0x14, true);
  calib.set(u16le(table), 256);

  const rawBytes = u16le(opts.raw);
  const chunks: Array<{ marker: number; payload: Uint8Array }> = [];
  for (let off = 0; off < rawBytes.length; off += 65532) {
    chunks.push({ marker: 0xe3, payload: rawBytes.subarray(off, Math.min(off + 65532, rawBytes.length)) });
  }
  return buildJpeg([...(opts.extra ?? []), ...chunks, { marker: 0xe4, payload: header }, { marker: 0xe5, payload: calib }]);
}

/** Convierte °C a la palabra cruda de 16 bits del formato IIRP (K × 64, 2 bits bajos en cero). */
export function celsiusToRaw(celsius: number): number {
  return Math.round((celsius + 273.15) * 16) << 2;
}

// ---------------------------------------------------------------------------------------------
// EXIF / XMP sintéticos

type IfdValue =
  | { type: 'ascii'; value: string }
  | { type: 'short'; value: number[] }
  | { type: 'long'; value: number[] }
  | { type: 'rational'; value: Array<[number, number]> }
  | { type: 'ifd'; entries: IfdEntries };
export type IfdEntries = Record<number, IfdValue>;

/** Segmento APP1 "Exif" con un TIFF little-endian armado a partir de las entradas dadas. */
export function buildExif(ifd0: IfdEntries): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 8;
  const alloc = (bytes: Uint8Array): number => {
    const off = size;
    chunks.push(bytes);
    size += bytes.length;
    if (size % 2) {
      chunks.push(new Uint8Array(1));
      size += 1;
    }
    return off;
  };
  const writeIfd = (entries: IfdEntries): number => {
    const tags = Object.keys(entries)
      .map(Number)
      .sort((a, b) => a - b);
    // reserva primero el bloque del IFD para que quede antes que sus datos
    const block = new Uint8Array(2 + tags.length * 12 + 4);
    const off = alloc(block);
    const view = new DataView(block.buffer);
    view.setUint16(0, tags.length, true);
    tags.forEach((tag, i) => {
      const e = entries[tag];
      const p = 2 + i * 12;
      view.setUint16(p, tag, true);
      let data: Uint8Array;
      let type: number;
      let count: number;
      if (e.type === 'ascii') {
        data = ascii(e.value + '\0');
        type = 2;
        count = data.length;
      } else if (e.type === 'short') {
        data = u16le(e.value);
        type = 3;
        count = e.value.length;
      } else if (e.type === 'long') {
        data = new Uint8Array(new Uint32Array(e.value).buffer);
        type = 4;
        count = e.value.length;
      } else if (e.type === 'rational') {
        data = new Uint8Array(new Uint32Array(e.value.flat()).buffer);
        type = 5;
        count = e.value.length;
      } else {
        data = new Uint8Array(new Uint32Array([writeIfd(e.entries)]).buffer);
        type = 4;
        count = 1;
      }
      view.setUint16(p + 2, type, true);
      view.setUint32(p + 4, count, true);
      if (data.length <= 4) block.set(data, p + 8);
      else view.setUint32(p + 8, alloc(data), true);
    });
    return off;
  };
  writeIfd(ifd0);
  const tiffHeader = new Uint8Array(8);
  tiffHeader.set(ascii('II'), 0);
  new DataView(tiffHeader.buffer).setUint16(2, 42, true);
  new DataView(tiffHeader.buffer).setUint32(4, 8, true);
  return concat(ascii('Exif\0\0'), tiffHeader, ...chunks);
}

/** Segmento APP1 con un paquete XMP como el que escriben los drones DJI. */
export function buildXmp(attributes: Record<string, string>): Uint8Array {
  const attrs = Object.entries(attributes)
    .map(([k, v]) => `   ${k}="${v}"`)
    .join('\n');
  const xml =
    `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/">\n` +
    ` <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n` +
    `  <rdf:Description rdf:about="DJI Meta Data"\n    xmlns:drone-dji="http://www.dji.com/drone-dji/1.0/"\n${attrs}>\n` +
    `  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end="w"?>`;
  return concat(ascii('http://ns.adobe.com/xap/1.0/\0'), new TextEncoder().encode(xml));
}
