/**
 * Imagen de ejemplo. Es una escena inventada (torre, aisladores y un puente con un conector caliente),
 * generada por programa y empaquetada como un R-JPEG con el mismo formato que usa un Mavic 3T, para que
 * recorra exactamente el mismo camino que una imagen real. No proviene de ninguna inspección.
 */

const W = 640;
const H = 512;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Scene {
  readonly t = new Float32Array(W * H);

  /** Pinta con `temp` los píxeles a menos de `half` píxeles del segmento; el borde se mezcla con el fondo. */
  line(x1: number, y1: number, x2: number, y2: number, half: number, temp: number): void {
    const x0 = Math.max(0, Math.floor(Math.min(x1, x2) - half - 1));
    const xN = Math.min(W - 1, Math.ceil(Math.max(x1, x2) + half + 1));
    const y0 = Math.max(0, Math.floor(Math.min(y1, y2) - half - 1));
    const yN = Math.min(H - 1, Math.ceil(Math.max(y1, y2) + half + 1));
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    for (let y = y0; y <= yN; y++) {
      for (let x = x0; x <= xN; x++) {
        const u = Math.min(1, Math.max(0, ((x + 0.5 - x1) * dx + (y + 0.5 - y1) * dy) / len2));
        const d = Math.hypot(x + 0.5 - (x1 + u * dx), y + 0.5 - (y1 + u * dy));
        const cover = Math.min(1, Math.max(0, half + 0.5 - d));
        if (cover > 0) this.t[y * W + x] += (temp - this.t[y * W + x]) * cover;
      }
    }
  }

  disc(cx: number, cy: number, rx: number, ry: number, temp: number, shade = 0): void {
    for (let y = Math.max(0, Math.floor(cy - ry - 1)); y <= Math.min(H - 1, Math.ceil(cy + ry + 1)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rx - 1)); x <= Math.min(W - 1, Math.ceil(cx + rx + 1)); x++) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        const d = Math.hypot(nx, ny);
        const cover = Math.min(1, Math.max(0, (1 - d) * Math.min(rx, ry) + 0.5));
        // el sol calienta más la parte superior del disco
        if (cover > 0) this.t[y * W + x] += (temp - shade * ny - this.t[y * W + x]) * cover;
      }
    }
  }

  /** Suma un foco de calor con caída gaussiana, solo sobre píxeles que ya son objeto (más cálidos que el cielo). */
  glow(cx: number, cy: number, sigma: number, amount: number): void {
    const r = Math.ceil(sigma * 3.5);
    for (let y = Math.max(0, cy - r); y <= Math.min(H - 1, cy + r); y++) {
      for (let x = Math.max(0, cx - r); x <= Math.min(W - 1, cx + r); x++) {
        if (this.t[y * W + x] < -5) continue;
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        this.t[y * W + x] += amount * Math.exp(-d2 / (2 * sigma * sigma));
      }
    }
  }
}

function buildScene(): Float32Array {
  const rand = mulberry32(20261203);
  const s = new Scene();
  // cielo despejado: muy frío arriba, algo menos hacia el horizonte, con nubes tenues
  const cloud = (x: number, y: number) =>
    Math.sin(x * 0.011 + y * 0.004) * Math.cos(y * 0.017 - x * 0.006) + 0.5 * Math.sin(x * 0.031 + 1.7) * Math.sin(y * 0.027 + 0.4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const base = -39 + 10 * (y / H) ** 1.6;
      s.t[y * W + x] = base + Math.max(0, cloud(x, y)) * 2.2;
    }
  }
  // cerros al fondo
  for (let x = 0; x < W; x++) {
    const ridge = H - 34 - 12 * Math.sin(x * 0.009 + 0.6) - 5 * Math.sin(x * 0.043) - (x > 480 ? (x - 480) * 0.09 : 0);
    for (let y = Math.max(0, Math.floor(ridge)); y < H; y++) s.t[y * W + x] = 7.2 + 1.6 * Math.sin(x * 0.05 + y * 0.11) + (y - ridge) * 0.03;
  }
  // torre de celosía
  const steel = 14.6;
  const legs: Array<[number, number, number, number]> = [
    [272, 258, 214, 512],
    [330, 258, 388, 512],
  ];
  for (const [x1, y1, x2, y2] of legs) s.line(x1, y1, x2, y2, 2.6, steel + 1.2);
  for (let k = 0; k < 5; k++) {
    const ya = 262 + k * 50;
    const yb = ya + 50;
    const fa = (ya - 258) / 254;
    const fb = (yb - 258) / 254;
    const la = 272 - 58 * fa;
    const ra = 330 + 58 * fa;
    const lb = 272 - 58 * fb;
    const rb = 330 + 58 * fb;
    s.line(la, ya, ra, ya, 1.4, steel);
    s.line(la, ya, rb, yb, 1.3, steel - 0.4);
    s.line(ra, ya, lb, yb, 1.3, steel - 0.6);
  }
  // plataforma superior
  s.line(262, 252, 340, 252, 6, 17.2);
  s.line(262, 246, 340, 246, 1.2, 18.6);
  // cadena de aisladores de disco (izquierda)
  for (let k = 0; k < 10; k++) {
    const f = k / 9;
    const cx = 252 - f * 128;
    const cy = 244 - f * 54;
    s.disc(cx, cy, 6.5, 12.5, 12.4 - f * 0.6, 1.3);
    s.disc(cx - 5, cy - 2, 3, 5, 10.2, 0);
  }
  // aislador polimérico (derecha)
  s.line(344, 248, 506, 226, 1.8, 11.2);
  for (let k = 0; k < 13; k++) {
    const f = (k + 0.5) / 13;
    s.disc(350 + f * 150, 247.4 - f * 20.5, 2.6, 7.4, 12.1, 0.8);
  }
  // conductores
  s.line(0, 148, 122, 189, 1.1, 9.1);
  s.line(508, 226, 640, 207, 1.1, 9.3);
  // puente (jumper) bajo la torre
  let px = 124;
  let py = 192;
  for (let k = 1; k <= 60; k++) {
    const u = k / 60;
    const x = (1 - u) ** 2 * 124 + 2 * (1 - u) * u * 312 + u * u * 504;
    const y = (1 - u) ** 2 * 192 + 2 * (1 - u) * u * 412 + u * u * 229;
    s.line(px, py, x, y, 1.25, 9.8);
    px = x;
    py = y;
  }
  // grampas: la izquierda normal, la derecha con mal contacto
  s.line(118, 190, 132, 196, 3.4, 12.7);
  s.line(498, 226, 512, 231, 3.4, 13.2);
  s.glow(504, 229, 4.2, 27.5);
  s.glow(498, 236, 10, 5.5);
  // ruido del sensor
  for (let i = 0; i < s.t.length; i++) s.t[i] += (rand() - 0.5) * 0.24;
  return s.t;
}

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 4);
  const len = payload.length + 2;
  out.set([0xff, marker, len >> 8, len & 0xff]);
  out.set(payload, 4);
  return out;
}

/** Nombre del archivo de ejemplo. */
export const DEMO_NAME = 'Ejemplo sintético.jpg';

/** Posiciones de interés de la escena, para dejar mediciones de muestra. */
export const DEMO_POINTS = {
  hotClamp: { x: 504.5, y: 229.5 },
  normalClamp: { x: 125.5, y: 193.5 },
  insulators: { x: 118, y: 176, w: 146, h: 84 },
};

/** Construye el archivo de ejemplo como R-JPEG (familia IIRP, 640×512). */
export function buildDemoFile(): File {
  const temps = buildScene();
  const raw = new Uint8Array(W * H * 2);
  for (let i = 0; i < temps.length; i++) {
    const word = Math.round((temps[i] + 273.15) * 16) << 2;
    raw[i * 2] = word & 0xff;
    raw[i * 2 + 1] = word >> 8;
  }
  const header = new Uint8Array(256);
  header.set([0xff, 0xd2, 0xd1, 0xff, 0x69, 0x69, 0x72, 0x70]); // "iirp"
  const hv = new DataView(header.buffer);
  [14, 12, 0.95, 0.45, 14].forEach((v, i) => hv.setFloat32(32 + i * 4, v, true));
  header[0x80] = 1;
  hv.setUint32(153, 0x200, true);
  hv.setUint16(157, W, true);
  hv.setUint16(159, H, true);

  // tabla de transmisión: 56 temperaturas × 64 distancias, con una atenuación suave con la distancia
  const rows = 56;
  const cols = 64;
  const calib = new Uint8Array(256 + rows * cols * 2);
  calib.fill(0xff, 0, 256);
  const cv = new DataView(calib.buffer);
  cv.setUint16(0, 0, true);
  cv.setUint16(2, 0x14, true);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) cv.setUint16(256 + (r * cols + c) * 2, Math.round(16384 * (1 - 0.0016 * c)), true);
  }

  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  for (let off = 0; off < raw.length; off += 65532) parts.push(segment(0xe3, raw.subarray(off, Math.min(off + 65532, raw.length))));
  parts.push(segment(0xe4, header), segment(0xe5, calib), Uint8Array.of(0xff, 0xda, 0x00, 0x02, 0xff, 0xd9));
  return new File(parts as BlobPart[], DEMO_NAME, { type: 'image/jpeg' });
}
