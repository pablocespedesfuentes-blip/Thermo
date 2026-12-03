import { useMemo, useState } from 'preact/hooks';
import { histogram } from '../core/analysis';
import { formatCount, formatNumber, formatTemp, toUnit, UNIT_SYMBOL, type TempUnit } from '../core/units';

const W = 320;
const H = 132;
const PAD = { left: 6, right: 6, top: 10, bottom: 22 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

interface HistogramProps {
  temps: Float32Array;
  /** Si se indica, solo estos píxeles (una región medida). */
  indices?: number[];
  min: number;
  max: number;
  unit: TempUnit;
}

const BINS = 48;

/** Distribución de temperaturas de la imagen o de una región. */
export function Histogram({ temps, indices, min, max, unit }: HistogramProps) {
  const [hoverBin, setHoverBin] = useState<number | null>(null);
  const counts = useMemo(() => histogram(temps, BINS, min, max, indices), [temps, indices, min, max]);
  const total = useMemo(() => counts.reduce((a, b) => a + b, 0), [counts]);
  const peak = useMemo(() => Math.max(1, ...counts), [counts]);
  const step = PLOT_W / BINS;
  const binRange = (b: number) => [min + (b / BINS) * (max - min), min + ((b + 1) / BINS) * (max - min)];

  const onMove = (e: MouseEvent) => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W - PAD.left;
    const b = Math.floor(x / step);
    setHoverBin(b >= 0 && b < BINS ? b : null);
  };

  return (
    <figure class="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Histograma de temperaturas" onMouseMove={onMove} onMouseLeave={() => setHoverBin(null)}>
        <line class="chart-axis" x1={PAD.left} x2={W - PAD.right} y1={H - PAD.bottom} y2={H - PAD.bottom} />
        {Array.from(counts, (c, b) => {
          if (c === 0) return null;
          const h = Math.max(1.5, (c / peak) * PLOT_H);
          return (
            <rect
              key={b}
              class={`chart-bar${hoverBin === b ? ' is-hover' : ''}`}
              x={PAD.left + b * step + 0.5}
              y={H - PAD.bottom - h}
              width={Math.max(1, step - 1)}
              height={h}
              rx="1"
            />
          );
        })}
        <text class="chart-tick" x={PAD.left} y={H - 6} text-anchor="start">
          {formatNumber(toUnit(min, unit))}
        </text>
        <text class="chart-tick" x={W / 2} y={H - 6} text-anchor="middle">
          {formatNumber(toUnit((min + max) / 2, unit))} {UNIT_SYMBOL[unit]}
        </text>
        <text class="chart-tick" x={W - PAD.right} y={H - 6} text-anchor="end">
          {formatNumber(toUnit(max, unit))}
        </text>
      </svg>
      <figcaption class="chart-readout">
        {hoverBin !== null && total > 0 ? (
          <>
            {formatNumber(toUnit(binRange(hoverBin)[0], unit))} a {formatTemp(binRange(hoverBin)[1], unit)} ·{' '}
            <strong>{formatNumber((counts[hoverBin] / total) * 100, 1)} %</strong> de los píxeles
          </>
        ) : (
          <>{formatCount(total)} píxeles en la escala</>
        )}
      </figcaption>
    </figure>
  );
}

interface ProfileProps {
  distance: Float32Array;
  temp: Float32Array;
  unit: TempUnit;
  /** Tamaño de un píxel sobre el objeto en mm, si se conoce: el eje se muestra en mm. */
  mmPerPixel?: number;
}

/** Perfil de temperatura a lo largo de una línea de medición. */
export function Profile({ distance, temp, unit, mmPerPixel }: ProfileProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const n = temp.length;
  const stats = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    let hiAt = 0;
    for (let i = 0; i < n; i++) {
      const v = temp[i];
      if (v !== v) continue;
      if (v < lo) lo = v;
      if (v > hi) {
        hi = v;
        hiAt = i;
      }
    }
    if (!(hi > lo)) {
      lo -= 0.5;
      hi += 0.5;
    }
    return { lo, hi, hiAt };
  }, [temp, n]);

  const length = distance[n - 1] || 1;
  const pad = (stats.hi - stats.lo) * 0.08;
  const y0 = stats.lo - pad;
  const y1 = stats.hi + pad;
  const left = 38;
  const plotW = W - left - PAD.right;
  const xOf = (i: number) => left + (distance[i] / length) * plotW;
  const yOf = (v: number) => PAD.top + (1 - (v - y0) / (y1 - y0)) * PLOT_H;
  const path = useMemo(() => {
    let d = '';
    for (let i = 0; i < n; i++) d += `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(temp[i]).toFixed(1)}`;
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [temp, distance, y0, y1]);
  const area = `${path}L${xOf(n - 1).toFixed(1)},${H - PAD.bottom}L${left},${H - PAD.bottom}Z`;
  const gridValues = [stats.lo, (stats.lo + stats.hi) / 2, stats.hi];
  const axisUnit = mmPerPixel ? 'mm' : 'px';
  const axisScale = mmPerPixel ?? 1;

  const onMove = (e: MouseEvent) => {
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    const f = (x - left) / plotW;
    setHoverIndex(f >= 0 && f <= 1 ? Math.round(f * (n - 1)) : null);
  };

  const hi = hoverIndex;
  return (
    <figure class="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Perfil de temperatura a lo largo de la línea" onMouseMove={onMove} onMouseLeave={() => setHoverIndex(null)}>
        {gridValues.map((v) => (
          <g key={v}>
            <line class="chart-grid" x1={left} x2={W - PAD.right} y1={yOf(v)} y2={yOf(v)} />
            <text class="chart-tick" x={left - 5} y={yOf(v) + 3.5} text-anchor="end">
              {formatNumber(toUnit(v, unit))}
            </text>
          </g>
        ))}
        <path class="chart-area" d={area} />
        <path class="chart-line" d={path} />
        <circle class="chart-marker" cx={xOf(stats.hiAt)} cy={yOf(temp[stats.hiAt])} r="4.5" />
        {hi !== null && (
          <g>
            <line class="chart-cross" x1={xOf(hi)} x2={xOf(hi)} y1={PAD.top} y2={H - PAD.bottom} />
            <circle class="chart-marker is-hover" cx={xOf(hi)} cy={yOf(temp[hi])} r="4.5" />
          </g>
        )}
        <text class="chart-tick" x={left} y={H - 6} text-anchor="start">
          0
        </text>
        <text class="chart-tick" x={W - PAD.right} y={H - 6} text-anchor="end">
          {formatNumber(length * axisScale, 0)} {axisUnit}
        </text>
      </svg>
      <figcaption class="chart-readout">
        {hi !== null ? (
          <>
            A {formatNumber(distance[hi] * axisScale, 0)} {axisUnit}: <strong>{formatTemp(temp[hi], unit)}</strong>
          </>
        ) : (
          <>
            Máximo <strong>{formatTemp(temp[stats.hiAt], unit)}</strong> a {formatNumber(distance[stats.hiAt] * axisScale, 0)} {axisUnit} del inicio
          </>
        )}
      </figcaption>
    </figure>
  );
}
