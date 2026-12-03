/** Punto de control de una paleta: posición 0–1 y color RGB. */
export type PaletteStop = [position: number, r: number, g: number, b: number];

export interface Palette {
  id: string;
  /** Nombre visible. */
  name: string;
  stops: PaletteStop[];
}

/**
 * Paletas de falso color. Son definiciones propias: se parecen a las habituales en termografía
 * (hierro, arcoíris, blanco caliente...) pero no copian las tablas de ningún fabricante.
 */
export const PALETTES: Palette[] = [
  {
    id: 'iron',
    name: 'Hierro',
    stops: [
      [0, 0, 0, 12],
      [0.14, 36, 0, 112],
      [0.33, 138, 0, 150],
      [0.52, 222, 52, 60],
      [0.7, 252, 138, 12],
      [0.88, 255, 222, 70],
      [1, 255, 255, 240],
    ],
  },
  {
    id: 'fulgurite',
    name: 'Fulgurita',
    stops: [
      [0, 8, 0, 0],
      [0.25, 110, 6, 0],
      [0.5, 214, 38, 0],
      [0.72, 255, 142, 10],
      [0.9, 255, 226, 92],
      [1, 255, 255, 236],
    ],
  },
  {
    id: 'hot-iron',
    name: 'Hierro caliente',
    stops: [
      [0, 2, 4, 40],
      [0.22, 18, 44, 158],
      [0.45, 116, 34, 162],
      [0.66, 222, 40, 62],
      [0.86, 255, 152, 30],
      [1, 255, 242, 130],
    ],
  },
  {
    id: 'rainbow',
    name: 'Arcoíris',
    stops: [
      [0, 0, 0, 132],
      [0.2, 0, 84, 255],
      [0.4, 0, 214, 222],
      [0.6, 62, 218, 44],
      [0.8, 255, 220, 0],
      [1, 228, 20, 20],
    ],
  },
  {
    id: 'rainbow-hc',
    name: 'Arcoíris alto contraste',
    stops: [
      [0, 0, 0, 0],
      [0.12, 92, 0, 140],
      [0.27, 0, 40, 255],
      [0.42, 0, 200, 232],
      [0.57, 40, 214, 40],
      [0.72, 255, 232, 0],
      [0.88, 240, 30, 20],
      [1, 255, 255, 255],
    ],
  },
  {
    id: 'medical',
    name: 'Médica',
    stops: [
      [0, 42, 0, 84],
      [0.17, 124, 0, 164],
      [0.33, 0, 60, 255],
      [0.5, 0, 200, 204],
      [0.67, 62, 220, 44],
      [0.83, 255, 222, 0],
      [1, 255, 34, 34],
    ],
  },
  {
    id: 'arctic',
    name: 'Ártico',
    stops: [
      [0, 0, 6, 70],
      [0.22, 0, 70, 206],
      [0.45, 0, 196, 232],
      [0.66, 240, 224, 66],
      [0.84, 255, 132, 0],
      [1, 255, 40, 40],
    ],
  },
  {
    id: 'tint',
    name: 'Tinte (gris con rojo)',
    stops: [
      [0, 0, 0, 0],
      [0.76, 196, 196, 196],
      [0.8, 255, 150, 110],
      [1, 255, 0, 0],
    ],
  },
  {
    id: 'white-hot',
    name: 'Blanco caliente',
    stops: [
      [0, 0, 0, 0],
      [1, 255, 255, 255],
    ],
  },
  {
    id: 'black-hot',
    name: 'Negro caliente',
    stops: [
      [0, 255, 255, 255],
      [1, 0, 0, 0],
    ],
  },
  {
    id: 'inferno',
    name: 'Inferno',
    stops: [
      [0, 0, 0, 4],
      [0.13, 31, 12, 72],
      [0.25, 85, 15, 109],
      [0.38, 136, 34, 106],
      [0.5, 186, 54, 85],
      [0.63, 227, 89, 51],
      [0.75, 249, 140, 10],
      [0.88, 249, 201, 50],
      [1, 252, 255, 164],
    ],
  },
  {
    id: 'magma',
    name: 'Magma',
    stops: [
      [0, 0, 0, 4],
      [0.25, 81, 18, 124],
      [0.5, 183, 55, 121],
      [0.75, 252, 137, 97],
      [1, 252, 253, 191],
    ],
  },
  {
    id: 'viridis',
    name: 'Viridis',
    stops: [
      [0, 68, 1, 84],
      [0.25, 59, 82, 139],
      [0.5, 33, 145, 140],
      [0.75, 94, 201, 98],
      [1, 253, 231, 37],
    ],
  },
  {
    id: 'cold-hot',
    name: 'Frío–calor (divergente)',
    stops: [
      [0, 20, 60, 140],
      [0.25, 80, 150, 210],
      [0.5, 242, 242, 242],
      [0.75, 226, 120, 90],
      [1, 160, 16, 34],
    ],
  },
];

export function paletteById(id: string): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}

/**
 * Tabla de 256 colores de la paleta, empaquetados para escribirlos directo en un ImageData
 * visto como Uint32Array (orden de bytes R, G, B, A en memoria).
 */
export function buildPaletteLut(palette: Palette, invert = false): Uint32Array {
  const lut = new Uint32Array(256);
  const stops = palette.stops;
  let s = 0;
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    while (s < stops.length - 2 && t > stops[s + 1][0]) s++;
    const [p0, r0, g0, b0] = stops[s];
    const [p1, r1, g1, b1] = stops[s + 1];
    const f = p1 > p0 ? Math.min(Math.max((t - p0) / (p1 - p0), 0), 1) : 0;
    const r = Math.round(r0 + (r1 - r0) * f);
    const g = Math.round(g0 + (g1 - g0) * f);
    const b = Math.round(b0 + (b1 - b0) * f);
    lut[invert ? 255 - i : i] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return lut;
}

/** Color CSS de una posición 0–1 de la paleta (para leyendas y barras de escala). */
export function paletteCss(lut: Uint32Array, position: number): string {
  const v = lut[Math.min(255, Math.max(0, Math.round(position * 255)))];
  return `rgb(${v & 0xff}, ${(v >> 8) & 0xff}, ${(v >> 16) & 0xff})`;
}
