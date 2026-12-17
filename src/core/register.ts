/**
 * Registro de dos imágenes por sus bordes. Sirve para alinear la foto visible con la termografía: las dos
 * cámaras ven brillos distintos (lo caliente no es lo claro), pero los contornos de torres, aisladores y
 * conductores están en el mismo lugar.
 */

/**
 * Mapa de bordes de una imagen en gris: magnitud del gradiente, recortada en su percentil 99,5 para que
 * un borde muy fuerte no domine, y con media cero. Los píxeles sin dato se tratan como su vecino.
 */
export function edgeMap(gray: Float32Array, width: number, height: number): Float32Array {
  const at = (x: number, y: number): number => {
    const cx = Math.min(width - 1, Math.max(0, x));
    const cy = Math.min(height - 1, Math.max(0, y));
    return gray[cy * width + cx];
  };
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const gx = at(x + 1, y) - at(x - 1, y);
      const gy = at(x, y + 1) - at(x, y - 1);
      const g = Math.hypot(gx, gy);
      out[y * width + x] = g === g ? g : 0;
    }
  }
  const sorted = Float32Array.from(out).sort();
  const cap = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.995))];
  let sum = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] > cap) out[i] = cap;
    sum += out[i];
  }
  const mean = out.length ? sum / out.length : 0;
  for (let i = 0; i < out.length; i++) out[i] -= mean;
  return out;
}

/** Reduce una imagen promediando bloques de `factor` × `factor` píxeles. */
export function shrink(data: Float32Array, width: number, height: number, factor: number): { data: Float32Array; width: number; height: number } {
  const w = Math.floor(width / factor);
  const h = Math.floor(height / factor);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const v = data[(y * factor + dy) * width + x * factor + dx];
          if (v === v) {
            sum += v;
            n++;
          }
        }
      }
      out[y * w + x] = n ? sum / n : NaN;
    }
  }
  return { data: out, width: w, height: h };
}

export interface Match {
  /** Desplazamiento respecto del punto de partida, en píxeles. */
  dx: number;
  dy: number;
  /** Correlación normalizada entre los dos mapas de bordes: 1 = idénticos, 0 = sin relación. */
  score: number;
}

/**
 * Busca dónde calza mejor `ref` dentro de `search`, probando todos los desplazamientos de hasta `radius`
 * píxeles alrededor de (startX, startY), que es donde se espera su esquina superior izquierda.
 * Los dos son mapas de bordes (`edgeMap`).
 */
export function bestOffset(
  ref: Float32Array,
  refWidth: number,
  refHeight: number,
  search: Float32Array,
  searchWidth: number,
  searchHeight: number,
  startX: number,
  startY: number,
  radius: number,
): Match {
  let refEnergy = 0;
  for (let i = 0; i < ref.length; i++) refEnergy += ref[i] * ref[i];
  let best: Match = { dx: 0, dy: 0, score: 0 };
  if (!(refEnergy > 0)) return best;
  for (let dy = -radius; dy <= radius; dy++) {
    const y0 = startY + dy;
    if (y0 < 0 || y0 + refHeight > searchHeight) continue;
    for (let dx = -radius; dx <= radius; dx++) {
      const x0 = startX + dx;
      if (x0 < 0 || x0 + refWidth > searchWidth) continue;
      let dot = 0;
      let energy = 0;
      for (let y = 0; y < refHeight; y++) {
        let r = y * refWidth;
        let s = (y0 + y) * searchWidth + x0;
        for (let x = 0; x < refWidth; x++, r++, s++) {
          const v = search[s];
          dot += ref[r] * v;
          energy += v * v;
        }
      }
      const score = energy > 0 ? dot / Math.sqrt(refEnergy * energy) : 0;
      if (score > best.score) best = { dx, dy, score };
    }
  }
  return best;
}
