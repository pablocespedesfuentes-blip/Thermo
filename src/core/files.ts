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
 * Ubicación inicial de la foto visible sobre la termografía. Si se conocen las dos focales equivalentes,
 * iguala el ángulo que cubre cada píxel (las cámaras del dron apuntan casi al mismo centro); si no, ajusta
 * la foto para que cubra la termografía completa. Es un punto de partida: el ajuste fino es manual.
 */
export function fusionPlacement(thermal: Frame35, visible: Frame35): Placement {
  let scale: number;
  if (thermal.focal35 && visible.focal35) {
    scale = (thermal.focal35 * Math.hypot(thermal.width, thermal.height)) / (visible.focal35 * Math.hypot(visible.width, visible.height));
  } else {
    scale = Math.max(thermal.width / visible.width, thermal.height / visible.height);
  }
  return { scale, dx: (thermal.width - visible.width * scale) / 2, dy: (thermal.height - visible.height * scale) / 2 };
}
