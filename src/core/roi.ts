/**
 * Formas de medición y sus estadísticas.
 *
 * Convención de coordenadas: el píxel (i, j) ocupa el cuadrado [i, i+1) × [j, j+1) y su centro está en
 * (i + 0,5; j + 0,5). Las formas se definen en coordenadas continuas; un píxel pertenece a un área si su
 * centro cae dentro.
 */

export interface Point {
  x: number;
  y: number;
}

export type Shape =
  /** Punto. `radius` es entero: 0 lee un píxel; 1 promedia 3×3; 2 promedia 5×5... */
  | { type: 'spot'; x: number; y: number; radius: number }
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { type: 'rect'; x: number; y: number; w: number; h: number }
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { type: 'polygon'; points: Point[] };

export type ShapeType = Shape['type'];

export interface RoiStats {
  /** Píxeles con dato dentro de la forma. */
  count: number;
  min: number;
  max: number;
  mean: number;
  /** Desviación estándar poblacional. */
  std: number;
  /** Píxel (columna, fila) donde está el mínimo. */
  minAt: Point;
  /** Píxel (columna, fila) donde está el máximo. */
  maxAt: Point;
}

type PixelVisitor = (index: number, x: number, y: number) => void;

function visitRows(
  width: number,
  height: number,
  yFrom: number,
  yTo: number,
  span: (yc: number) => Array<[number, number]> | null,
  visit: PixelVisitor,
): void {
  const j0 = Math.max(0, Math.ceil(yFrom - 0.5));
  const j1 = Math.min(height - 1, Math.ceil(yTo - 0.5) - 1);
  for (let j = j0; j <= j1; j++) {
    const spans = span(j + 0.5);
    if (!spans) continue;
    for (const [xa, xb] of spans) {
      const i0 = Math.max(0, Math.ceil(xa - 0.5));
      const i1 = Math.min(width - 1, Math.ceil(xb - 0.5) - 1);
      for (let i = i0; i <= i1; i++) visit(j * width + i, i, j);
    }
  }
}

/** Recorre los píxeles de la imagen que pertenecen a la forma. */
export function forEachPixel(shape: Shape, width: number, height: number, visit: PixelVisitor): void {
  switch (shape.type) {
    case 'spot': {
      const ci = Math.floor(shape.x);
      const cj = Math.floor(shape.y);
      const r = Math.max(0, Math.round(shape.radius));
      for (let j = cj - r; j <= cj + r; j++) {
        if (j < 0 || j >= height) continue;
        for (let i = ci - r; i <= ci + r; i++) {
          if (i < 0 || i >= width) continue;
          visit(j * width + i, i, j);
        }
      }
      return;
    }
    case 'line': {
      // Recorre de píxel a píxel con paso unitario en el eje dominante.
      const i0 = Math.floor(shape.x1);
      const j0 = Math.floor(shape.y1);
      const i1 = Math.floor(shape.x2);
      const j1 = Math.floor(shape.y2);
      const steps = Math.max(Math.abs(i1 - i0), Math.abs(j1 - j0));
      for (let s = 0; s <= steps; s++) {
        const f = steps === 0 ? 0 : s / steps;
        const i = Math.round(i0 + (i1 - i0) * f);
        const j = Math.round(j0 + (j1 - j0) * f);
        if (i >= 0 && i < width && j >= 0 && j < height) visit(j * width + i, i, j);
      }
      return;
    }
    case 'rect': {
      const x0 = Math.min(shape.x, shape.x + shape.w);
      const x1 = Math.max(shape.x, shape.x + shape.w);
      const y0 = Math.min(shape.y, shape.y + shape.h);
      const y1 = Math.max(shape.y, shape.y + shape.h);
      visitRows(width, height, y0, y1, () => [[x0, x1]], visit);
      return;
    }
    case 'ellipse': {
      const { cx, cy } = shape;
      const rx = Math.abs(shape.rx);
      const ry = Math.abs(shape.ry);
      if (rx === 0 || ry === 0) return;
      // Se amplía un píxel el rango de filas porque el borde incluye los centros que tocan el contorno.
      const j0 = Math.max(0, Math.floor(cy - ry - 1));
      const j1 = Math.min(height - 1, Math.ceil(cy + ry + 1));
      for (let j = j0; j <= j1; j++) {
        const dy = (j + 0.5 - cy) / ry;
        const rest = 1 - dy * dy;
        if (rest < 0) continue;
        const half = rx * Math.sqrt(rest);
        const i0 = Math.max(0, Math.ceil(cx - half - 0.5 - 1e-9));
        const i1 = Math.min(width - 1, Math.floor(cx + half - 0.5 + 1e-9));
        for (let i = i0; i <= i1; i++) visit(j * width + i, i, j);
      }
      return;
    }
    case 'polygon': {
      const pts = shape.points;
      if (pts.length < 3) return;
      let yMin = Infinity;
      let yMax = -Infinity;
      for (const p of pts) {
        if (p.y < yMin) yMin = p.y;
        if (p.y > yMax) yMax = p.y;
      }
      visitRows(
        width,
        height,
        yMin,
        yMax,
        (yc) => {
          const xs: number[] = [];
          for (let k = 0; k < pts.length; k++) {
            const a = pts[k];
            const b = pts[(k + 1) % pts.length];
            if (a.y <= yc === b.y <= yc) continue;
            xs.push(a.x + ((yc - a.y) / (b.y - a.y)) * (b.x - a.x));
          }
          if (xs.length < 2) return null;
          xs.sort((p, q) => p - q);
          const spans: Array<[number, number]> = [];
          for (let k = 0; k + 1 < xs.length; k += 2) spans.push([xs[k], xs[k + 1]]);
          return spans;
        },
        visit,
      );
      return;
    }
  }
}

/** Cantidad de píxeles de la imagen que pertenecen a la forma. */
export function shapePixelCount(shape: Shape, width: number, height: number): number {
  let n = 0;
  forEachPixel(shape, width, height, () => n++);
  return n;
}

/** Índices de los píxeles de la forma (para histogramas por región). */
export function shapeIndices(shape: Shape, width: number, height: number): number[] {
  const out: number[] = [];
  forEachPixel(shape, width, height, (index) => out.push(index));
  return out;
}

/**
 * Estadísticas de temperatura dentro de la forma; null si no contiene ningún píxel con dato.
 * @param accept si se indica, solo se cuentan los píxeles para los que devuelve true
 *               (por ejemplo, para dejar fuera el cielo que queda dentro de un rectángulo).
 */
export function shapeStats(
  temps: Float32Array,
  width: number,
  height: number,
  shape: Shape,
  accept?: (index: number) => boolean,
): RoiStats | null {
  let count = 0;
  let sum = 0;
  let sumSq = 0;
  let min = Infinity;
  let max = -Infinity;
  let minAt: Point = { x: 0, y: 0 };
  let maxAt: Point = { x: 0, y: 0 };
  forEachPixel(shape, width, height, (index, x, y) => {
    const t = temps[index];
    if (t !== t || (accept && !accept(index))) return;
    count++;
    sum += t;
    sumSq += t * t;
    if (t < min) {
      min = t;
      minAt = { x, y };
    }
    if (t > max) {
      max = t;
      maxAt = { x, y };
    }
  });
  if (count === 0) return null;
  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  return { count, min, max, mean, std: Math.sqrt(variance), minAt, maxAt };
}

/**
 * Máscara del objeto frente al fondo: 0 = fondo (bajo el umbral), 1 = borde, 2 = interior.
 * Un píxel de borde toca al fondo por alguno de sus cuatro lados; en una cámara térmica esos píxeles
 * son mezcla de objeto y cielo, y su temperatura no es la de ninguno de los dos.
 */
export function objectMask(temps: Float32Array, width: number, height: number, cutoff: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = temps[i] >= cutoff ? 2 : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (mask[i] === 0) continue;
      const touchesBackground =
        (x > 0 && mask[i - 1] === 0) || (x < width - 1 && mask[i + 1] === 0) || (y > 0 && mask[i - width] === 0) || (y < height - 1 && mask[i + width] === 0);
      if (touchesBackground) mask[i] = 1;
    }
  }
  return mask;
}

/**
 * Estadísticas de una forma sin contar el fondo.
 * El promedio, la mínima y la dispersión salen del interior del objeto, sin los bordes mezclados con el cielo.
 * La máxima considera también los bordes: un punto caliente en un conductor delgado no tiene interior.
 * Si la forma solo contiene estructuras delgadas, se usan sus píxeles de borde; si solo contiene fondo,
 * se mide el fondo.
 */
export function objectStats(temps: Float32Array, width: number, height: number, shape: Shape, mask: Uint8Array): RoiStats | null {
  const object = shapeStats(temps, width, height, shape, (index) => mask[index] > 0);
  // Una forma puesta entera sobre el fondo lo mide: es la forma de leer la temperatura del cielo.
  if (!object) return shapeStats(temps, width, height, shape);
  const interior = shapeStats(temps, width, height, shape, (index) => mask[index] === 2);
  return interior ? { ...interior, max: object.max, maxAt: object.maxAt } : object;
}

/** Temperatura interpolada en una coordenada continua (bilineal entre centros de píxel). */
export function sampleBilinear(temps: Float32Array, width: number, height: number, x: number, y: number): number {
  const fx = Math.min(Math.max(x - 0.5, 0), width - 1);
  const fy = Math.min(Math.max(y - 0.5, 0), height - 1);
  const i0 = Math.floor(fx);
  const j0 = Math.floor(fy);
  const i1 = Math.min(i0 + 1, width - 1);
  const j1 = Math.min(j0 + 1, height - 1);
  const tx = fx - i0;
  const ty = fy - j0;
  const a = temps[j0 * width + i0];
  const b = temps[j0 * width + i1];
  const c = temps[j1 * width + i0];
  const d = temps[j1 * width + i1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Perfil de temperatura a lo largo de una línea. `distance` está en píxeles desde el primer extremo. */
export function lineProfile(
  temps: Float32Array,
  width: number,
  height: number,
  line: Extract<Shape, { type: 'line' }>,
  samples?: number,
): { distance: Float32Array; temp: Float32Array } {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  const n = Math.max(2, samples ?? Math.ceil(length) + 1);
  const distance = new Float32Array(n);
  const temp = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const f = k / (n - 1);
    distance[k] = f * length;
    temp[k] = sampleBilinear(temps, width, height, line.x1 + (line.x2 - line.x1) * f, line.y1 + (line.y2 - line.y1) * f);
  }
  return { distance, temp };
}

// ---------------------------------------------------------------------------------------------
// Geometría para la interfaz: selección, arrastre y manijas

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function shapeBounds(shape: Shape): Bounds {
  switch (shape.type) {
    case 'spot':
      return { x: shape.x, y: shape.y, w: 0, h: 0 };
    case 'line': {
      const x = Math.min(shape.x1, shape.x2);
      const y = Math.min(shape.y1, shape.y2);
      return { x, y, w: Math.abs(shape.x2 - shape.x1), h: Math.abs(shape.y2 - shape.y1) };
    }
    case 'rect':
      return {
        x: Math.min(shape.x, shape.x + shape.w),
        y: Math.min(shape.y, shape.y + shape.h),
        w: Math.abs(shape.w),
        h: Math.abs(shape.h),
      };
    case 'ellipse':
      return { x: shape.cx - Math.abs(shape.rx), y: shape.cy - Math.abs(shape.ry), w: 2 * Math.abs(shape.rx), h: 2 * Math.abs(shape.ry) };
    case 'polygon': {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const p of shape.points) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
      return shape.points.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
    }
  }
}

export function moveShape(shape: Shape, dx: number, dy: number): Shape {
  switch (shape.type) {
    case 'spot':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'line':
      return { ...shape, x1: shape.x1 + dx, y1: shape.y1 + dy, x2: shape.x2 + dx, y2: shape.y2 + dy };
    case 'rect':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'ellipse':
      return { ...shape, cx: shape.cx + dx, cy: shape.cy + dy };
    case 'polygon':
      return { ...shape, points: shape.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  }
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function insidePolygon(points: Point[], x: number, y: number): boolean {
  let inside = false;
  for (let k = 0, m = points.length - 1; k < points.length; m = k++) {
    const a = points[k];
    const b = points[m];
    if (a.y > y !== b.y > y && x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
  }
  return inside;
}

/** ¿La coordenada (x, y) toca la forma? `tolerance` es el margen en píxeles de imagen. */
export function hitTest(shape: Shape, x: number, y: number, tolerance: number): boolean {
  switch (shape.type) {
    case 'spot':
      return Math.hypot(x - shape.x, y - shape.y) <= tolerance + shape.radius;
    case 'line':
      return distanceToSegment(x, y, shape.x1, shape.y1, shape.x2, shape.y2) <= tolerance;
    case 'rect': {
      const b = shapeBounds(shape);
      return x >= b.x - tolerance && x <= b.x + b.w + tolerance && y >= b.y - tolerance && y <= b.y + b.h + tolerance;
    }
    case 'ellipse': {
      const rx = Math.abs(shape.rx) + tolerance;
      const ry = Math.abs(shape.ry) + tolerance;
      return ((x - shape.cx) / rx) ** 2 + ((y - shape.cy) / ry) ** 2 <= 1;
    }
    case 'polygon': {
      if (insidePolygon(shape.points, x, y)) return true;
      const pts = shape.points;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[k];
        const b = pts[(k + 1) % pts.length];
        if (distanceToSegment(x, y, a.x, a.y, b.x, b.y) <= tolerance) return true;
      }
      return false;
    }
  }
}

/**
 * Manijas para redimensionar. Orden:
 * rectángulo: esquinas sup-izq, sup-der, inf-der, inf-izq · línea: extremo 1, extremo 2 ·
 * elipse: derecha, abajo, izquierda, arriba · polígono: sus vértices · punto: el propio punto.
 */
export function shapeHandles(shape: Shape): Point[] {
  switch (shape.type) {
    case 'spot':
      return [{ x: shape.x, y: shape.y }];
    case 'line':
      return [
        { x: shape.x1, y: shape.y1 },
        { x: shape.x2, y: shape.y2 },
      ];
    case 'rect': {
      const b = shapeBounds(shape);
      return [
        { x: b.x, y: b.y },
        { x: b.x + b.w, y: b.y },
        { x: b.x + b.w, y: b.y + b.h },
        { x: b.x, y: b.y + b.h },
      ];
    }
    case 'ellipse':
      return [
        { x: shape.cx + Math.abs(shape.rx), y: shape.cy },
        { x: shape.cx, y: shape.cy + Math.abs(shape.ry) },
        { x: shape.cx - Math.abs(shape.rx), y: shape.cy },
        { x: shape.cx, y: shape.cy - Math.abs(shape.ry) },
      ];
    case 'polygon':
      return shape.points.map((p) => ({ ...p }));
  }
}

/** Devuelve la forma que resulta de llevar la manija `index` a la posición (x, y). */
export function dragHandle(shape: Shape, index: number, x: number, y: number): Shape {
  switch (shape.type) {
    case 'spot':
      return { ...shape, x, y };
    case 'line':
      return index === 0 ? { ...shape, x1: x, y1: y } : { ...shape, x2: x, y2: y };
    case 'rect': {
      const corners = shapeHandles(shape);
      const fixed = corners[(index + 2) % 4];
      return { type: 'rect', x: Math.min(fixed.x, x), y: Math.min(fixed.y, y), w: Math.abs(x - fixed.x), h: Math.abs(y - fixed.y) };
    }
    case 'ellipse':
      return index % 2 === 0
        ? { ...shape, rx: Math.max(0.5, Math.abs(x - shape.cx)) }
        : { ...shape, ry: Math.max(0.5, Math.abs(y - shape.cy)) };
    case 'polygon':
      return { ...shape, points: shape.points.map((p, k) => (k === index ? { x, y } : p)) };
  }
}
