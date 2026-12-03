/**
 * TIFF de un canal en coma flotante de 32 bits, sin compresión: conserva la temperatura exacta de cada
 * píxel y lo abren QGIS, ImageJ, MATLAB, Python (tifffile, rasterio) y similares.
 */
export function encodeFloatTiff(temps: Float32Array, width: number, height: number, description = ''): Uint8Array {
  const desc = new TextEncoder().encode(description + '\0');
  const entries: Array<[tag: number, type: number, count: number, value: number]> = [];
  const ENTRY_COUNT = 12;
  const ifdOffset = 8;
  const ifdSize = 2 + ENTRY_COUNT * 12 + 4;
  const descOffset = ifdOffset + ifdSize;
  const dataOffset = (descOffset + desc.length + 3) & ~3;
  const dataBytes = width * height * 4;

  const SHORT = 3;
  const LONG = 4;
  const ASCII = 2;
  entries.push([256, LONG, 1, width]); // ImageWidth
  entries.push([257, LONG, 1, height]); // ImageLength
  entries.push([258, SHORT, 1, 32]); // BitsPerSample
  entries.push([259, SHORT, 1, 1]); // Compression: ninguna
  entries.push([262, SHORT, 1, 1]); // PhotometricInterpretation: negro es cero
  entries.push([270, ASCII, desc.length, descOffset]); // ImageDescription
  entries.push([273, LONG, 1, dataOffset]); // StripOffsets
  entries.push([277, SHORT, 1, 1]); // SamplesPerPixel
  entries.push([278, LONG, 1, height]); // RowsPerStrip
  entries.push([279, LONG, 1, dataBytes]); // StripByteCounts
  entries.push([284, SHORT, 1, 1]); // PlanarConfiguration
  entries.push([339, SHORT, 1, 3]); // SampleFormat: IEEE float

  const out = new Uint8Array(dataOffset + dataBytes);
  const view = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);
  view.setUint16(ifdOffset, entries.length, true);
  entries.forEach(([tag, type, count, value], i) => {
    const p = ifdOffset + 2 + i * 12;
    view.setUint16(p, tag, true);
    view.setUint16(p + 2, type, true);
    view.setUint32(p + 4, count, true);
    if (type === SHORT) view.setUint16(p + 8, value, true);
    else view.setUint32(p + 8, value, true);
  });
  view.setUint32(ifdOffset + 2 + entries.length * 12, 0, true);
  out.set(desc, descOffset);
  for (let i = 0; i < temps.length; i++) view.setFloat32(dataOffset + i * 4, temps[i], true);
  return out;
}
