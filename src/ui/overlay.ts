import { shapeBounds, shapeHandles, type RoiStats, type Shape } from '../core/roi';
import { formatDelta, formatTemp, type TempUnit } from '../core/units';
import type { Measurement } from './store';

/** Colores de severidad (nivel 0 = normal). */
export const SEVERITY_COLORS = ['#7BC8A4', '#E8C547', '#F08A3C', '#E5484D', '#C2255C'];

export interface OverlayItem {
  m: Measurement;
  stats: RoiStats | null;
  value: number;
  delta?: number;
  severity?: number;
  isReference?: boolean;
}

export interface OverlayOptions {
  /** Convierte coordenadas de imagen a píxeles del lienzo. */
  toScreen: (x: number, y: number) => [number, number];
  /** Píxeles de lienzo por píxel de imagen. */
  scale: number;
  /** Factor de tamaño de trazos y textos (1 en pantalla a 96 ppp; mayor al exportar). */
  k: number;
  unit: TempUnit;
  selectedId: string | null;
  showLabels: boolean;
  showExtremes: boolean;
  accent: string;
  /** Límites del lienzo, para no sacar las etiquetas de la imagen. */
  width: number;
  height: number;
}

function tracePath(ctx: CanvasRenderingContext2D, shape: Shape, o: OverlayOptions): void {
  const { toScreen, scale, k } = o;
  ctx.beginPath();
  switch (shape.type) {
    case 'spot': {
      const [x, y] = toScreen(shape.x, shape.y);
      const r = 5.5 * k;
      ctx.arc(x, y, r, 0, Math.PI * 2);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        ctx.moveTo(x + dx * (r - 2 * k), y + dy * (r - 2 * k));
        ctx.lineTo(x + dx * (r + 4.5 * k), y + dy * (r + 4.5 * k));
      }
      if (shape.radius > 0) {
        const half = (shape.radius + 0.5) * scale;
        const [cx, cy] = toScreen(Math.floor(shape.x) + 0.5, Math.floor(shape.y) + 0.5);
        if (half > r + 5 * k) ctx.rect(cx - half, cy - half, half * 2, half * 2);
      }
      break;
    }
    case 'line': {
      const [x1, y1] = toScreen(shape.x1, shape.y1);
      const [x2, y2] = toScreen(shape.x2, shape.y2);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      break;
    }
    case 'rect': {
      const b = shapeBounds(shape);
      const [x, y] = toScreen(b.x, b.y);
      ctx.rect(x, y, b.w * scale, b.h * scale);
      break;
    }
    case 'ellipse': {
      const [x, y] = toScreen(shape.cx, shape.cy);
      ctx.ellipse(x, y, Math.max(0.5, Math.abs(shape.rx) * scale), Math.max(0.5, Math.abs(shape.ry) * scale), 0, 0, Math.PI * 2);
      break;
    }
    case 'polygon': {
      shape.points.forEach((p, i) => {
        const [x, y] = toScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (shape.points.length > 2) ctx.closePath();
      break;
    }
  }
}

/** Traza una forma con halo oscuro para que se lea sobre cualquier paleta. */
export function strokeShape(ctx: CanvasRenderingContext2D, shape: Shape, o: OverlayOptions, color: string, dashed = false): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  tracePath(ctx, shape, o);
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(8, 10, 14, 0.8)';
  ctx.lineWidth = 3.6 * o.k;
  ctx.stroke();
  if (dashed) ctx.setLineDash([5 * o.k, 4 * o.k]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * o.k;
  ctx.stroke();
  ctx.restore();
}

function triangle(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, up: boolean, fill: string): void {
  const s = up ? -1 : 1;
  ctx.beginPath();
  ctx.moveTo(x, y + s * size * 0.2);
  ctx.lineTo(x - size * 0.62, y + s * size * 1.15);
  ctx.lineTo(x + size * 0.62, y + s * size * 1.15);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.strokeStyle = 'rgba(8, 10, 14, 0.9)';
  ctx.lineWidth = 1.2;
  ctx.fill();
  ctx.stroke();
}

function labelText(item: OverlayItem, unit: TempUnit): string {
  const { m, stats, value } = item;
  if (!stats) return `${m.label}  —`;
  const head = m.shape.type === 'spot' ? formatTemp(value, unit) : `máx ${formatTemp(stats.max, unit)}`;
  return `${m.label}  ${head}`;
}

/** Punto de anclaje de la etiqueta, en píxeles de lienzo. */
function labelAnchor(shape: Shape, o: OverlayOptions): [number, number] {
  const { toScreen, k } = o;
  if (shape.type === 'spot') {
    const [x, y] = toScreen(shape.x, shape.y);
    return [x + 12 * k, y - 20 * k];
  }
  if (shape.type === 'line') {
    const [x1, y1] = toScreen(shape.x1, shape.y1);
    const [x2, y2] = toScreen(shape.x2, shape.y2);
    return [(x1 + x2) / 2 + 8 * k, (y1 + y2) / 2 - 24 * k];
  }
  const b = shapeBounds(shape);
  const [x, y] = toScreen(b.x, b.y);
  return [x, y - 24 * k];
}

function drawLabel(ctx: CanvasRenderingContext2D, item: OverlayItem, o: OverlayOptions, selected: boolean): void {
  const { k } = o;
  const font = Math.round(12 * k);
  ctx.save();
  ctx.font = `500 ${font}px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace`;
  ctx.textBaseline = 'middle';
  let text = labelText(item, o.unit);
  if (item.isReference) text += '  REF';
  else if (item.delta !== undefined) text += `  Δ ${formatDelta(item.delta, o.unit)}`;
  const padX = 6 * k;
  const stripe = item.severity !== undefined && item.severity > 0 ? 4 * k : 0;
  const w = ctx.measureText(text).width + padX * 2 + stripe;
  const h = font + 8 * k;
  let [x, y] = labelAnchor(item.m.shape, o);
  x = Math.min(Math.max(x, 2 * k), o.width - w - 2 * k);
  y = Math.min(Math.max(y, 2 * k), o.height - h - 2 * k);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3 * k);
  ctx.fillStyle = 'rgba(12, 15, 20, 0.84)';
  ctx.fill();
  ctx.lineWidth = selected ? 1.4 * k : 1 * k;
  ctx.strokeStyle = selected ? o.accent : 'rgba(255, 255, 255, 0.28)';
  ctx.stroke();
  if (stripe) {
    ctx.beginPath();
    ctx.roundRect(x, y, stripe, h, [3 * k, 0, 0, 3 * k]);
    ctx.fillStyle = SEVERITY_COLORS[Math.min(item.severity!, SEVERITY_COLORS.length - 1)];
    ctx.fill();
  }
  ctx.fillStyle = '#F2F5F8';
  ctx.fillText(text, x + padX + stripe, y + h / 2 + 0.5 * k);
  ctx.restore();
}

/** Dibuja todas las mediciones: contornos, marcadores de máximo y mínimo, etiquetas y manijas. */
export function drawOverlay(ctx: CanvasRenderingContext2D, items: OverlayItem[], o: OverlayOptions): void {
  for (const item of items) {
    const selected = item.m.id === o.selectedId;
    strokeShape(ctx, item.m.shape, o, selected ? o.accent : '#FFFFFF');
    if (o.showExtremes && item.stats && item.m.shape.type !== 'spot' && item.stats.count > 1) {
      const [hx, hy] = o.toScreen(item.stats.maxAt.x + 0.5, item.stats.maxAt.y + 0.5);
      const [cx, cy] = o.toScreen(item.stats.minAt.x + 0.5, item.stats.minAt.y + 0.5);
      triangle(ctx, cx, cy, 6 * o.k, false, '#5AA9F5');
      triangle(ctx, hx, hy, 6 * o.k, true, '#FF5A4F');
    }
  }
  if (o.showLabels) {
    for (const item of items) drawLabel(ctx, item, o, item.m.id === o.selectedId);
  }
  const selected = items.find((i) => i.m.id === o.selectedId);
  if (selected && selected.m.shape.type !== 'spot') {
    ctx.save();
    for (const h of shapeHandles(selected.m.shape)) {
      const [x, y] = o.toScreen(h.x, h.y);
      const s = 4 * o.k;
      ctx.fillStyle = o.accent;
      ctx.strokeStyle = 'rgba(8, 10, 14, 0.95)';
      ctx.lineWidth = 1.2 * o.k;
      ctx.beginPath();
      ctx.rect(x - s, y - s, s * 2, s * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
