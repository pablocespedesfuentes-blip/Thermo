/** Tipo de imagen según la letra final del nombre que pone el dron. */
export type DjiImageKind = 'thermal' | 'wide' | 'zoom' | 'unknown';

export interface DjiName {
  /** Parte común a las imágenes de una misma captura (fecha, hora y secuencia); null si el nombre no la trae. */
  key: string | null;
  kind: DjiImageKind;
}

const KIND: Record<string, DjiImageKind> = { T: 'thermal', R: 'thermal', V: 'wide', W: 'wide', Z: 'zoom' };

/**
 * Interpreta un nombre de archivo DJI.
 * Formato actual: DJI_AAAAMMDDhhmmss_0001_T.JPG (T térmica, V/W gran angular, Z zoom).
 * Formato antiguo: DJI_0001_R.JPG, sin fecha: no sirve para emparejar.
 */
export function parseDjiName(name: string): DjiName {
  const modern = name.match(/^(DJI_\d{14}_\d{3,5})_([A-Za-z])(?:[_-][^.]*)?\.jpe?g$/i);
  if (modern) return { key: modern[1], kind: KIND[modern[2].toUpperCase()] ?? 'unknown' };
  const legacy = name.match(/^DJI_\d{3,5}_([A-Za-z])\.jpe?g$/i);
  if (legacy) return { key: null, kind: KIND[legacy[1].toUpperCase()] ?? 'unknown' };
  return { key: null, kind: 'unknown' };
}

/** Clave para emparejar una térmica con sus fotos visibles. */
export function pairKey(name: string): string | null {
  return parseDjiName(name).key;
}
