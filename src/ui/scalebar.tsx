import { useEffect, useMemo, useRef } from 'preact/hooks';
import { histogram } from '../core/analysis';
import { formatNumber, fromUnit, toUnit, UNIT_SYMBOL } from '../core/units';
import { display, paletteLut, range, settings, temps, updateDisplay, type RangeMode } from './store';

const MODES: Array<{ id: RangeMode; label: string; hint: string }> = [
  { id: 'object', label: 'Objeto', hint: 'Ajusta la escala al objeto e ignora un fondo frío, como el cielo' },
  { id: 'percentile', label: '1–99 %', hint: 'Descarta el 1 % más frío y el 1 % más caliente' },
  { id: 'full', label: 'Total', hint: 'Del mínimo al máximo de la imagen' },
  { id: 'manual', label: 'Manual', hint: 'Límites fijos, iguales para todas las imágenes' },
];

/** Marcas "redondas" para la regla de la escala. */
function niceTicks(min: number, max: number, target = 6): number[] {
  const span = max - min;
  if (!(span > 0)) return [];
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= target) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-6; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/**
 * Regla de escala térmica: degradado de la paleta con marcas, distribución de temperaturas al costado
 * y límites que se arrastran o se escriben.
 */
export function ScaleBar() {
  const r = range.value;
  const unit = settings.value.unit;
  const lut = paletteLut.value;
  const d = display.value;
  const t = temps.value;
  const bodyRef = useRef<HTMLDivElement>(null);
  const histRef = useRef<HTMLCanvasElement>(null);

  const gradient = useMemo(() => {
    const stops: string[] = [];
    for (let i = 0; i <= 32; i++) {
      const v = lut[Math.round((i / 32) * 255)];
      stops.push(`rgb(${v & 0xff},${(v >> 8) & 0xff},${(v >> 16) & 0xff}) ${((i / 32) * 100).toFixed(1)}%`);
    }
    return `linear-gradient(to top, ${stops.join(', ')})`;
  }, [lut]);

  // distribución de temperaturas a lo largo de la escala
  useEffect(() => {
    const canvas = histRef.current;
    const body = bodyRef.current;
    if (!canvas || !body) return;
    const draw = () => {
      const h = body.clientHeight;
      const w = canvas.clientWidth;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!t || h < 8) return;
      const bins = Math.max(8, Math.floor(h / 3));
      const counts = histogram(t, bins, r.min, r.max);
      let peak = 1;
      for (let b = 1; b < bins - 1; b++) peak = Math.max(peak, counts[b]);
      ctx.fillStyle = 'rgba(152, 163, 176, 0.55)';
      const rowH = h / bins;
      for (let b = 0; b < bins; b++) {
        const len = Math.min(1, counts[b] / peak) * (w - 1);
        if (len < 0.5) continue;
        ctx.fillRect(w - len, h - (b + 1) * rowH + 0.5, len, Math.max(1, rowH - 1));
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(body);
    return () => observer.disconnect();
  }, [t, r.min, r.max]);

  const setManual = (min: number, max: number) => {
    if (!(max > min)) return;
    updateDisplay({ rangeMode: 'manual', manualMin: min, manualMax: max });
  };

  const startDrag = (which: 'min' | 'max' | 'both') => (e: PointerEvent) => {
    const body = bodyRef.current;
    if (!body) return;
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const start = { ...range.peek() };
    const perPx = (start.max - start.min) / Math.max(40, body.clientHeight);
    const onMove = (ev: PointerEvent) => {
      const delta = (startY - ev.clientY) * perPx;
      if (which === 'max') setManual(start.min, Math.max(start.min + 0.2, start.max + delta));
      else if (which === 'min') setManual(Math.min(start.max - 0.2, start.min + delta), start.max);
      else setManual(start.min + delta, start.max + delta);
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const onInput = (which: 'min' | 'max') => (e: Event) => {
    const v = Number.parseFloat((e.currentTarget as HTMLInputElement).value.replace(',', '.'));
    if (!Number.isFinite(v)) return;
    const c = fromUnit(v, unit);
    if (which === 'min') setManual(c, Math.max(r.max, c + 0.2));
    else setManual(Math.min(r.min, c - 0.2), c);
  };

  const ticks = niceTicks(toUnit(r.min, unit), toUnit(r.max, unit));
  const position = (unitValue: number) => 100 - ((fromUnit(unitValue, unit) - r.min) / (r.max - r.min)) * 100;
  const isoLow = d.isotherm.mode === 'above' ? d.isotherm.high : d.isotherm.low;
  const isoHigh = d.isotherm.mode === 'below' ? d.isotherm.low : d.isotherm.high;

  return (
    <aside class="scale" aria-label="Escala de temperatura">
      <label class="scale-limit">
        <span class="sr-only">Límite superior de la escala</span>
        <input id="scale-max" type="text" inputMode="decimal" value={formatNumber(toUnit(r.max, unit))} onChange={onInput('max')} />
      </label>
      <div class="scale-body" ref={bodyRef}>
        <canvas class="scale-hist" ref={histRef} aria-hidden="true" />
        <div class="scale-bar" style={{ background: gradient }} onPointerDown={startDrag('both')} title="Arrastra para desplazar la escala">
          <button class="scale-handle is-max" type="button" aria-label="Arrastrar el límite superior" onPointerDown={(e) => (e.stopPropagation(), startDrag('max')(e))} />
          <button class="scale-handle is-min" type="button" aria-label="Arrastrar el límite inferior" onPointerDown={(e) => (e.stopPropagation(), startDrag('min')(e))} />
          {d.isothermOn && (
            <>
              {d.isotherm.mode !== 'below' && <span class="scale-iso" style={{ top: `${Math.min(100, Math.max(0, 100 - ((isoHigh - r.min) / (r.max - r.min)) * 100))}%` }} />}
              {d.isotherm.mode !== 'above' && <span class="scale-iso" style={{ top: `${Math.min(100, Math.max(0, 100 - ((isoLow - r.min) / (r.max - r.min)) * 100))}%` }} />}
            </>
          )}
        </div>
        <div class="scale-ticks" aria-hidden="true">
          {ticks.map((v) => (
            <span key={v} class="scale-tick" style={{ top: `${position(v)}%` }}>
              {formatNumber(v, Math.abs(v) < 100 && r.max - r.min < 12 ? 1 : 0)}
            </span>
          ))}
        </div>
      </div>
      <label class="scale-limit">
        <span class="sr-only">Límite inferior de la escala</span>
        <input id="scale-min" type="text" inputMode="decimal" value={formatNumber(toUnit(r.min, unit))} onChange={onInput('min')} />
      </label>
      <div class="scale-unit">{UNIT_SYMBOL[unit]}</div>
      <div class="scale-modes" role="radiogroup" aria-label="Modo de escala">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={d.rangeMode === m.id}
            class={`chip${d.rangeMode === m.id ? ' is-on' : ''}`}
            title={m.hint}
            onClick={() => (m.id === 'manual' ? setManual(r.min, r.max) : updateDisplay({ rangeMode: m.id }))}
          >
            {m.label}
          </button>
        ))}
      </div>
    </aside>
  );
}
