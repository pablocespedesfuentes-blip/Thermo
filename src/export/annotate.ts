import type { Placement } from '../core/files';
import { renderRgba } from '../core/render';
import { formatNumber, toUnit, UNIT_SYMBOL, type TempUnit } from '../core/units';
import { drawOverlay, type OverlayItem } from '../ui/overlay';
import type { DisplaySettings } from '../ui/store';

export interface AnnotateInput {
  temps: Float32Array;
  width: number;
  height: number;
  range: { min: number; max: number };
  lut: Uint32Array;
  display: DisplaySettings;
  items: OverlayItem[];
  unit: TempUnit;
  /** Factor de ampliación respecto de la resolución térmica (2 → 1280×1024 para un sensor de 640×512). */
  scale: number;
  /** Agrega la barra de escala a la derecha. */
  withScale: boolean;
  /** Texto de pie (nombre de archivo, fecha, parámetros). */
  footer?: string;
  /** Foto visible que va debajo de la termografía (vista de fusión). */
  fusion?: { image: CanvasImageSource; placement: Placement; width: number; height: number };
}

const ACCENT = '#4EC5B1';

/** Compone la imagen final: termografía en falso color, mediciones, barra de escala y pie. */
export function renderAnnotated(input: AnnotateInput): HTMLCanvasElement {
  const { temps, width, height, range, lut, display, items, unit, scale: k } = input;
  const barW = input.withScale ? Math.round(78 * k * 0.5 + 40) : 0;
  const footH = input.footer ? Math.round(13 * k + 12) : 0;
  const imgW = Math.round(width * k);
  const imgH = Math.round(height * k);

  const source = document.createElement('canvas');
  source.width = width;
  source.height = height;
  const sctx = source.getContext('2d')!;
  const data = sctx.createImageData(width, height);
  renderRgba(temps, { min: range.min, max: range.max, lut, isotherm: display.isothermOn ? display.isotherm : null }, data.data);
  if (input.fusion && display.fusionHotOnly) {
    const from = range.min + display.fusionHotFrom * (range.max - range.min);
    for (let i = 0; i < temps.length; i++) if (!(temps[i] >= from)) data.data[i * 4 + 3] = 0;
  }
  sctx.putImageData(data, 0, 0);

  const canvas = document.createElement('canvas');
  canvas.width = imgW + barW;
  canvas.height = imgH + footH;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#101317';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (input.fusion) {
    const { image, placement: p } = input.fusion;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, imgW, imgH);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, p.dx * k, p.dy * k, input.fusion.width * p.scale * k, input.fusion.height * p.scale * k);
    ctx.restore();
    ctx.globalAlpha = display.fusionHotOnly ? 1 : display.fusionOpacity;
  }
  ctx.imageSmoothingEnabled = display.smooth;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, imgW, imgH);
  ctx.globalAlpha = 1;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, imgW, imgH);
  ctx.clip();
  const stroke = Math.max(1, k * 0.75);
  drawOverlay(ctx, items, {
    toScreen: (x, y) => [x * k, y * k],
    scale: k,
    k: stroke,
    unit,
    selectedId: null,
    showLabels: display.showLabels,
    showExtremes: display.showExtremes,
    accent: ACCENT,
    width: imgW,
    height: imgH,
  });
  ctx.restore();

  if (input.withScale) {
    const font = Math.round(11 * stroke + 1);
    const top = Math.round(font * 1.8);
    const bottom = imgH - Math.round(font * 1.8);
    const x = imgW + Math.round(12 * stroke);
    const w = Math.round(14 * stroke);
    for (let y = top; y < bottom; y++) {
      const f = 1 - (y - top) / (bottom - top - 1);
      const v = lut[Math.round(f * 255)];
      ctx.fillStyle = `rgb(${v & 0xff},${(v >> 8) & 0xff},${(v >> 16) & 0xff})`;
      ctx.fillRect(x, y, w, 1);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, top + 0.5, w - 1, bottom - top - 1);
    ctx.fillStyle = '#E7EBEF';
    ctx.font = `500 ${font}px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace`;
    ctx.textBaseline = 'middle';
    const steps = 5;
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const y = bottom - f * (bottom - top);
      const value = toUnit(range.min + f * (range.max - range.min), unit);
      ctx.fillRect(x + w, Math.round(y), Math.round(4 * stroke), 1);
      ctx.fillText(formatNumber(value, 1), x + w + Math.round(7 * stroke), y);
    }
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#98A3B0';
    ctx.fillText(UNIT_SYMBOL[unit], x, top - Math.round(font * 0.6));
  }

  if (input.footer) {
    const font = Math.round(10 * stroke + 1);
    ctx.fillStyle = '#98A3B0';
    ctx.font = `${font}px "Barlow", system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(input.footer, Math.round(8 * stroke), imgH + footH / 2, canvas.width - Math.round(16 * stroke));
  }
  return canvas;
}

export function canvasBytes(canvas: HTMLCanvasElement, mime: 'image/png' | 'image/jpeg', quality = 0.92): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('No se pudo generar la imagen.'));
        else blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject);
      },
      mime,
      quality,
    );
  });
}
