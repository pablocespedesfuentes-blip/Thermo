import type { Placement } from '../core/files';
import { bestOffset, edgeMap, shrink } from '../core/register';

/** Hasta dónde se busca alrededor de la ubicación de partida, en píxeles de la termografía. */
const SEARCH_RADIUS = 64;
/**
 * Factores de escala que se prueban sobre la ubicación de partida, de 0,80 a 1,16. El rango es amplio
 * porque en un modelo sin calibrar las focales declaradas pueden errar más de un 10 %.
 */
const SCALES = Array.from({ length: 19 }, (_, i) => 0.8 + i * 0.02);
/** Bajo esta coincidencia entre contornos el resultado no es confiable y no se aplica. */
export const MIN_ALIGN_SCORE = 0.25;

export interface AlignResult {
  placement: Placement;
  /** Coincidencia entre los contornos de las dos imágenes, de 0 a 1. */
  score: number;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo leer la foto visible.'));
    img.src = url;
  });
}

const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** La misma ubicación con otra escala, dejando fijo el punto de la foto que cae en el centro de la termografía. */
function rescaled(p: Placement, k: number, width: number, height: number): Placement {
  const cx = width / 2;
  const cy = height / 2;
  return { scale: p.scale * k, dx: cx - (cx - p.dx) * k, dy: cy - (cy - p.dy) * k };
}

/**
 * Alinea la foto visible con la termografía buscando el mejor calce entre sus contornos: primero en baja
 * resolución, probando escalas y desplazamientos amplios, y después afinando hasta un píxel.
 * @param temps temperaturas de la termografía (solo se usan sus contornos)
 * @param start ubicación de partida: la estimada a partir de las cámaras, no una ajustada a mano, para
 *              que el resultado no dependa de dónde haya quedado la foto
 */
export async function autoAlign(
  thermal: { width: number; height: number },
  visible: { url: string; width: number; height: number },
  temps: Float32Array,
  start: Placement,
): Promise<AlignResult> {
  const { width, height } = thermal;
  const img = await loadImage(visible.url);
  // Copia reducida de la foto: se muestrea muchas veces, y la original puede tener 48 megapíxeles.
  const baseScale = Math.min(1, start.scale * Math.max(...SCALES) * 1.5);
  const base = document.createElement('canvas');
  base.width = Math.max(1, Math.round(visible.width * baseScale));
  base.height = Math.max(1, Math.round(visible.height * baseScale));
  const bctx = base.getContext('2d')!;
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(img, 0, 0, base.width, base.height);

  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true })!;
  wctx.imageSmoothingQuality = 'high';
  /** Contornos de la foto dibujada en una ubicación, reducida `factor` veces y con `margin` píxeles de holgura. */
  const photoEdges = (p: Placement, factor: number, margin: number) => {
    const w = Math.floor(width / factor) + 2 * margin;
    const h = Math.floor(height / factor) + 2 * margin;
    work.width = w;
    work.height = h;
    wctx.fillStyle = '#808080';
    wctx.fillRect(0, 0, w, h);
    wctx.drawImage(base, 0, 0, base.width, base.height, p.dx / factor + margin, p.dy / factor + margin, (visible.width * p.scale) / factor, (visible.height * p.scale) / factor);
    const rgba = wctx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    return { edges: edgeMap(gray, w, h), w, h };
  };
  const thermalEdges = (factor: number) => {
    const small = factor === 1 ? { data: temps, width, height } : shrink(temps, width, height, factor);
    return { edges: edgeMap(small.data, small.width, small.height), w: small.width, h: small.height };
  };
  /** Mejor calce de la termografía sobre la foto puesta en `p`, y esa ubicación ya corregida. */
  const fit = (p: Placement, factor: number, radius: number) => {
    const t = thermalEdges(factor);
    const v = photoEdges(p, factor, radius);
    const m = bestOffset(t.edges, t.w, t.h, v.edges, v.w, v.h, radius, radius, radius);
    // Si la termografía calza `dx` píxeles más allá, la foto está dibujada esa misma distancia de más.
    return { score: m.score, placement: { scale: p.scale, dx: p.dx - m.dx * factor, dy: p.dy - m.dy * factor } };
  };

  // 1. Búsqueda amplia a un cuarto de resolución.
  let best = { score: -1, placement: start, k: 1 };
  for (const k of SCALES) {
    const r = fit(rescaled(start, k, width, height), 4, SEARCH_RADIUS / 4);
    if (r.score > best.score) best = { ...r, k };
    await nextFrame();
  }
  // 2. Ajuste de la escala y de la posición a media resolución. La búsqueda amplia avanza de a 2 % y su
  // máximo es chato, así que aquí se vuelve a mirar hasta un 2 % hacia cada lado.
  let fine = { score: -1, placement: best.placement };
  for (const k of [0.98, 0.99, 1, 1.01, 1.02]) {
    const r = fit(rescaled(best.placement, k, width, height), 2, 4);
    if (r.score > fine.score) fine = r;
    await nextFrame();
  }
  // 3. Último ajuste a resolución completa: medio por ciento de escala (un píxel y medio en el borde de la
  // imagen) y posición al píxel.
  let final = { score: -1, placement: fine.placement };
  for (const k of [0.995, 1, 1.005]) {
    const r = fit(rescaled(fine.placement, k, width, height), 1, 2);
    if (r.score > final.score) final = r;
    await nextFrame();
  }
  // La coincidencia que se informa es la de media resolución: a resolución completa los contornos son más
  // finos y el mismo calce da un número más bajo.
  return { placement: final.placement, score: fine.score };
}
