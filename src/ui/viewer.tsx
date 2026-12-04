import { useEffect, useRef } from 'preact/hooks';
import { effect, signal } from '@preact/signals';
import { fusionPlacement, type Placement } from '../core/files';
import { renderRgba } from '../core/render';
import { dragHandle, hitTest, moveShape, shapeHandles, type Point, type Shape } from '../core/roi';
import { formatTemp } from '../core/units';
import { addMeasurement, beginDrag, setFusion, updateMeasurement } from './actions';
import { drawOverlay, strokeShape, type OverlayItem, type OverlayOptions } from './overlay';
import {
  aligning,
  compare,
  currentDoc,
  currentVisible,
  deltas,
  display,
  hover,
  paletteLut,
  range,
  results,
  selectedId,
  settings,
  temps,
  tool,
  type ImageDoc,
  type VisibleDoc,
} from './store';

export const ACCENT = '#4EC5B1';

/** Órdenes que otros componentes le dan al visor (botones de zoom, atajos de teclado). */
export const viewCommand = signal<{ type: 'fit' | 'actual' | 'zoom-in' | 'zoom-out' | 'cancel'; n: number } | null>(null);
let commandCounter = 0;
export function sendViewCommand(type: 'fit' | 'actual' | 'zoom-in' | 'zoom-out' | 'cancel'): void {
  viewCommand.value = { type, n: ++commandCounter };
}
/** Zoom actual en porcentaje, para mostrarlo en la barra de estado. */
export const zoomPercent = signal(100);

/** Dónde va la foto visible sobre la termografía: la alineación guardada o la estimada por las focales. */
export function placementFor(doc: ImageDoc, visible: VisibleDoc): Placement {
  return (
    doc.fusion ??
    fusionPlacement(
      { width: doc.width, height: doc.height, focal35: doc.meta.focalLength35, model: doc.meta.model },
      { width: visible.width, height: visible.height, focal35: visible.focal35 },
    )
  );
}

type Drag =
  | { kind: 'pan'; startX: number; startY: number; ox: number; oy: number }
  | { kind: 'move'; id: string; lastX: number; lastY: number; started: boolean }
  | { kind: 'handle'; id: string; index: number; started: boolean }
  | { kind: 'create'; type: 'line' | 'rect' | 'ellipse'; x0: number; y0: number }
  | { kind: 'align'; lastX: number; lastY: number };

export function Viewer() {
  const hostRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current!;
    const base = baseRef.current!;
    const overlay = overlayRef.current!;
    const bctx = base.getContext('2d')!;
    const octx = overlay.getContext('2d')!;
    const source = document.createElement('canvas');
    const sctx = source.getContext('2d')!;
    let sourceData: ImageData | null = null;
    let photo: HTMLImageElement | null = null;
    let photoUrl = '';

    // transformación imagen → pantalla (en píxeles CSS)
    let scale = 1;
    let ox = 0;
    let oy = 0;
    let cssW = 1;
    let cssH = 1;
    let dpr = window.devicePixelRatio || 1;
    let fitted = true;
    let imgW = 0;
    let imgH = 0;
    let drag: Drag | null = null;
    let draft: Shape | null = null;
    let polygon: Point[] = [];
    let cursor: Point | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { dist: number; scale: number } | null = null;
    let raf = 0;

    const toImage = (cx: number, cy: number): [number, number] => [(cx - ox) / scale, (cy - oy) / scale];
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < imgW && y < imgH;
    const fusionActive = () => compare.peek() === 'fusion' && photo !== null && currentVisible.peek() !== null;

    const fit = () => {
      if (!imgW) return;
      const margin = 12;
      scale = Math.min((cssW - margin * 2) / imgW, (cssH - margin * 2) / imgH);
      if (!(scale > 0)) scale = 1;
      ox = (cssW - imgW * scale) / 2;
      oy = (cssH - imgH * scale) / 2;
      fitted = true;
    };

    const zoomAt = (cx: number, cy: number, factor: number) => {
      const next = Math.min(64, Math.max(0.1, scale * factor));
      const [ix, iy] = toImage(cx, cy);
      scale = next;
      ox = cx - ix * scale;
      oy = cy - iy * scale;
      fitted = false;
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };

    const paint = () => {
      raf = 0;
      zoomPercent.value = Math.round(scale * 100);
      const doc = currentDoc.peek();
      const d = display.peek();
      // --- imagen ---
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx.clearRect(0, 0, cssW, cssH);
      if (sourceData) {
        const visible = currentVisible.peek();
        const fusion = fusionActive() && doc && visible;
        if (fusion) {
          const p = placementFor(doc, visible);
          bctx.imageSmoothingEnabled = true;
          bctx.imageSmoothingQuality = 'high';
          bctx.drawImage(photo!, ox + p.dx * scale, oy + p.dy * scale, visible.width * p.scale * scale, visible.height * p.scale * scale);
          bctx.globalAlpha = d.fusionHotOnly ? 1 : d.fusionOpacity;
        }
        bctx.imageSmoothingEnabled = d.smooth;
        bctx.imageSmoothingQuality = 'high';
        bctx.drawImage(source, ox, oy, imgW * scale, imgH * scale);
        bctx.globalAlpha = 1;
        if (fusion && aligning.peek()) {
          bctx.strokeStyle = ACCENT;
          bctx.lineWidth = 1;
          bctx.setLineDash([6, 4]);
          bctx.strokeRect(ox + 0.5, oy + 0.5, imgW * scale - 1, imgH * scale - 1);
          bctx.setLineDash([]);
        }
      }
      // --- mediciones ---
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.clearRect(0, 0, cssW, cssH);
      if (!sourceData) return;
      const deltaMap = deltas.peek();
      const items: OverlayItem[] = results.peek().map((r) => ({
        m: r.m,
        stats: r.stats,
        value: r.value,
        delta: deltaMap.get(r.m.id)?.delta,
        severity: deltaMap.get(r.m.id)?.classification.severity,
        isReference: doc?.reference.type === 'measurement' && doc.reference.id === r.m.id,
      }));
      const options: OverlayOptions = {
        toScreen: (x, y) => [ox + x * scale, oy + y * scale],
        scale,
        k: 1,
        unit: settings.peek().unit,
        selectedId: selectedId.peek(),
        showLabels: d.showLabels,
        showExtremes: d.showExtremes,
        accent: ACCENT,
        width: cssW,
        height: cssH,
      };
      drawOverlay(octx, items, options);
      if (draft) strokeShape(octx, draft, options, ACCENT, true);
      if (polygon.length) {
        const pts = cursor ? [...polygon, cursor] : polygon;
        strokeShape(octx, { type: 'polygon', points: pts }, options, ACCENT, true);
        const [fx, fy] = options.toScreen(polygon[0].x, polygon[0].y);
        octx.beginPath();
        octx.arc(fx, fy, 5, 0, Math.PI * 2);
        octx.fillStyle = ACCENT;
        octx.fill();
      }
    };

    // Redibuja la imagen base cuando cambian temperaturas, escala, paleta o el modo de fusión.
    const stopImage = effect(() => {
      const t = temps.value;
      const doc = currentDoc.value;
      const r = range.value;
      const lut = paletteLut.value;
      const d = display.value;
      const hotOnly = compare.value === 'fusion' && d.fusionHotOnly && currentVisible.value !== null;
      if (!t || !doc) {
        sourceData = null;
        imgW = 0;
        imgH = 0;
        schedule();
        return;
      }
      const sizeChanged = doc.width !== imgW || doc.height !== imgH;
      if (sizeChanged || !sourceData) {
        imgW = doc.width;
        imgH = doc.height;
        source.width = imgW;
        source.height = imgH;
        sourceData = sctx.createImageData(imgW, imgH);
        fit();
      }
      renderRgba(t, { min: r.min, max: r.max, lut, isotherm: d.isothermOn ? d.isotherm : null }, sourceData.data);
      if (hotOnly) {
        // deja transparente lo que está bajo el umbral: ahí se ve la foto
        const from = r.min + d.fusionHotFrom * (r.max - r.min);
        const px = sourceData.data;
        for (let i = 0; i < t.length; i++) if (!(t[i] >= from)) px[i * 4 + 3] = 0;
      }
      sctx.putImageData(sourceData, 0, 0);
      schedule();
    });

    // Carga la foto visible cuando se entra a la vista de fusión.
    const stopPhoto = effect(() => {
      const visible = currentVisible.value;
      const mode = compare.value;
      if (mode !== 'fusion' || !visible) {
        schedule();
        return;
      }
      if (photoUrl === visible.url && photo) {
        schedule();
        return;
      }
      photoUrl = visible.url;
      photo = null;
      const img = new Image();
      img.onload = () => {
        if (photoUrl === visible.url) {
          photo = img;
          schedule();
        }
      };
      img.src = visible.url;
    });

    // Redibuja las mediciones cuando cambian ellas, la selección, la unidad o la alineación.
    const stopOverlay = effect(() => {
      results.value;
      deltas.value;
      selectedId.value;
      settings.value;
      display.value;
      aligning.value;
      currentDoc.value?.fusion;
      schedule();
    });

    // Al cambiar de herramienta se descarta lo que estaba a medio dibujar.
    const stopTool = effect(() => {
      tool.value;
      draft = null;
      polygon = [];
      schedule();
    });

    const stopCommand = effect(() => {
      const cmd = viewCommand.value;
      if (!cmd) return;
      if (cmd.type === 'fit') fit();
      else if (cmd.type === 'actual') {
        const [ix, iy] = toImage(cssW / 2, cssH / 2);
        scale = 1;
        ox = cssW / 2 - ix;
        oy = cssH / 2 - iy;
        fitted = false;
      } else if (cmd.type === 'zoom-in') zoomAt(cssW / 2, cssH / 2, 1.25);
      else if (cmd.type === 'zoom-out') zoomAt(cssW / 2, cssH / 2, 0.8);
      else {
        draft = null;
        polygon = [];
        drag = null;
      }
      schedule();
    });

    const resize = () => {
      const rect = host.getBoundingClientRect();
      cssW = Math.max(1, rect.width);
      cssH = Math.max(1, rect.height);
      dpr = window.devicePixelRatio || 1;
      for (const c of [base, overlay]) {
        c.width = Math.round(cssW * dpr);
        c.height = Math.round(cssH * dpr);
      }
      if (fitted) fit();
      schedule();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const local = (e: PointerEvent | WheelEvent | MouseEvent): [number, number] => {
      const rect = overlay.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };

    const updateHover = (cx: number, cy: number) => {
      const t = temps.peek();
      const [ix, iy] = toImage(cx, cy);
      if (t && inside(ix, iy)) {
        const px = Math.floor(ix);
        const py = Math.floor(iy);
        hover.value = { x: px, y: py, temp: t[py * imgW + px] };
      } else if (hover.peek()) {
        hover.value = null;
      }
    };

    const finishPolygon = () => {
      if (polygon.length >= 3) {
        addMeasurement({ type: 'polygon', points: polygon });
        tool.value = 'select';
      }
      polygon = [];
      cursor = null;
      schedule();
    };

    /** En modo de alineación: mueve o escala la foto visible respecto de la termografía. */
    const alignBy = (change: (p: Placement) => Placement) => {
      const doc = currentDoc.peek();
      const visible = currentVisible.peek();
      if (doc && visible) setFusion(doc.id, change(placementFor(doc, visible)));
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!imgW) return;
      overlay.setPointerCapture(e.pointerId);
      const [cx, cy] = local(e);
      pointers.set(e.pointerId, { x: cx, y: cy });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale };
        drag = null;
        draft = null;
        return;
      }
      const [ix, iy] = toImage(cx, cy);
      const current = tool.peek();
      if (e.button === 1 || e.button === 2 || (current === 'select' && e.altKey)) {
        drag = { kind: 'pan', startX: cx, startY: cy, ox, oy };
        return;
      }
      if (e.button !== 0) return;
      if (aligning.peek() && fusionActive()) {
        drag = { kind: 'align', lastX: ix, lastY: iy };
        return;
      }
      if (current === 'select') {
        const list = results.peek();
        const sel = list.find((r) => r.m.id === selectedId.peek());
        if (sel && sel.m.shape.type !== 'spot') {
          const handles = shapeHandles(sel.m.shape);
          const index = handles.findIndex((h) => Math.hypot(ox + h.x * scale - cx, oy + h.y * scale - cy) <= 9);
          if (index >= 0) {
            drag = { kind: 'handle', id: sel.m.id, index, started: false };
            return;
          }
        }
        const tolerance = 7 / scale;
        for (let k = list.length - 1; k >= 0; k--) {
          if (hitTest(list[k].m.shape, ix, iy, tolerance)) {
            selectedId.value = list[k].m.id;
            drag = { kind: 'move', id: list[k].m.id, lastX: ix, lastY: iy, started: false };
            return;
          }
        }
        selectedId.value = null;
        drag = { kind: 'pan', startX: cx, startY: cy, ox, oy };
        return;
      }
      if (current === 'spot') {
        if (inside(ix, iy)) addMeasurement({ type: 'spot', x: ix, y: iy, radius: 0 });
        return;
      }
      if (current === 'polygon') {
        if (polygon.length >= 3 && Math.hypot(ox + polygon[0].x * scale - cx, oy + polygon[0].y * scale - cy) <= 9) {
          finishPolygon();
        } else {
          polygon = [...polygon, { x: ix, y: iy }];
          schedule();
        }
        return;
      }
      drag = { kind: 'create', type: current, x0: ix, y0: iy };
    };

    const onPointerMove = (e: PointerEvent) => {
      const [cx, cy] = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: cx, y: cy });
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        zoomAt(mx, my, (pinch.scale * (dist / pinch.dist)) / scale);
        schedule();
        return;
      }
      updateHover(cx, cy);
      const [ix, iy] = toImage(cx, cy);
      if (polygon.length) {
        cursor = { x: ix, y: iy };
        schedule();
      }
      if (!drag) return;
      if (drag.kind === 'pan') {
        ox = drag.ox + (cx - drag.startX);
        oy = drag.oy + (cy - drag.startY);
        fitted = false;
        schedule();
      } else if (drag.kind === 'align') {
        const dx = ix - drag.lastX;
        const dy = iy - drag.lastY;
        drag.lastX = ix;
        drag.lastY = iy;
        alignBy((p) => ({ ...p, dx: p.dx + dx, dy: p.dy + dy }));
      } else if (drag.kind === 'move') {
        const m = results.peek().find((r) => r.m.id === (drag as { id: string }).id)?.m;
        if (!m) return;
        const dx = ix - drag.lastX;
        const dy = iy - drag.lastY;
        if (!drag.started) {
          if (Math.hypot(dx, dy) * scale < 2) return;
          beginDrag();
          drag.started = true;
        }
        drag.lastX = ix;
        drag.lastY = iy;
        updateMeasurement(m.id, { shape: moveShape(m.shape, dx, dy) }, true);
      } else if (drag.kind === 'handle') {
        const m = results.peek().find((r) => r.m.id === (drag as { id: string }).id)?.m;
        if (!m) return;
        if (!drag.started) {
          beginDrag();
          drag.started = true;
        }
        updateMeasurement(m.id, { shape: dragHandle(m.shape, drag.index, ix, iy) }, true);
      } else {
        const { type, x0, y0 } = drag;
        if (type === 'line') draft = { type: 'line', x1: x0, y1: y0, x2: ix, y2: iy };
        else if (type === 'rect') draft = { type: 'rect', x: Math.min(x0, ix), y: Math.min(y0, iy), w: Math.abs(ix - x0), h: Math.abs(iy - y0) };
        else draft = { type: 'ellipse', cx: (x0 + ix) / 2, cy: (y0 + iy) / 2, rx: Math.abs(ix - x0) / 2, ry: Math.abs(iy - y0) / 2 };
        schedule();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (drag?.kind === 'create' && draft) {
        const b = draft.type === 'line' ? Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) : 0;
        const big =
          draft.type === 'line'
            ? b * scale >= 4
            : draft.type === 'rect'
              ? draft.w * scale >= 4 && draft.h * scale >= 4
              : draft.type === 'ellipse'
                ? draft.rx * scale >= 2 && draft.ry * scale >= 2
                : false;
        if (big) {
          addMeasurement(draft);
          tool.value = 'select';
        }
      }
      draft = null;
      drag = null;
      schedule();
    };

    const onWheel = (e: WheelEvent) => {
      if (!imgW) return;
      e.preventDefault();
      const [cx, cy] = local(e);
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      if (aligning.peek() && fusionActive()) {
        // escala la foto en torno al cursor, sin mover la termografía
        const [ix, iy] = toImage(cx, cy);
        alignBy((p) => {
          const next = Math.min(20, Math.max(0.01, p.scale * factor));
          const k = next / p.scale;
          return { scale: next, dx: ix - (ix - p.dx) * k, dy: iy - (iy - p.dy) * k };
        });
        return;
      }
      zoomAt(cx, cy, factor);
      schedule();
    };

    const onDoubleClick = (e: MouseEvent) => {
      if (tool.peek() === 'polygon') {
        e.preventDefault();
        // el doble clic agregó dos veces el último vértice: se quita el repetido
        if (polygon.length > 3) polygon = polygon.slice(0, -1);
        finishPolygon();
      } else if (tool.peek() === 'select' && !aligning.peek()) {
        fit();
        schedule();
      }
    };

    const onLeave = () => {
      hover.value = null;
      cursor = null;
      schedule();
    };
    const onContextMenu = (e: Event) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && polygon.length >= 3) finishPolygon();
    };

    overlay.addEventListener('pointerdown', onPointerDown);
    overlay.addEventListener('pointermove', onPointerMove);
    overlay.addEventListener('pointerup', onPointerUp);
    overlay.addEventListener('pointercancel', onPointerUp);
    overlay.addEventListener('pointerleave', onLeave);
    overlay.addEventListener('wheel', onWheel, { passive: false });
    overlay.addEventListener('dblclick', onDoubleClick);
    overlay.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKey);

    return () => {
      stopImage();
      stopPhoto();
      stopOverlay();
      stopTool();
      stopCommand();
      observer.disconnect();
      cancelAnimationFrame(raf);
      overlay.removeEventListener('pointerdown', onPointerDown);
      overlay.removeEventListener('pointermove', onPointerMove);
      overlay.removeEventListener('pointerup', onPointerUp);
      overlay.removeEventListener('pointercancel', onPointerUp);
      overlay.removeEventListener('pointerleave', onLeave);
      overlay.removeEventListener('wheel', onWheel);
      overlay.removeEventListener('dblclick', onDoubleClick);
      overlay.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const t = tool.value;
  const isAligning = aligning.value && compare.value === 'fusion';
  return (
    <div class={`viewer tool-${t}${isAligning ? ' is-aligning' : ''}`} ref={hostRef}>
      <canvas ref={baseRef} class="viewer-canvas" aria-hidden="true" />
      <canvas
        ref={overlayRef}
        class="viewer-canvas viewer-overlay"
        role="img"
        aria-label="Termografía con sus mediciones"
        data-testid="viewer"
      />
      <HoverTag />
      {isAligning && <div class="align-hint">Arrastra para mover la foto · rueda para cambiar su tamaño</div>}
    </div>
  );
}

/** Lectura de temperatura bajo el cursor. */
function HoverTag() {
  const h = hover.value;
  if (!h) return null;
  return (
    <div class="hover-tag" aria-live="off">
      <span class="hover-temp">{formatTemp(h.temp, settings.value.unit)}</span>
      <span class="hover-pos">
        x {h.x} · y {h.y}
      </span>
    </div>
  );
}
