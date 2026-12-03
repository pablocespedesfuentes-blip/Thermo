export type TempUnit = 'C' | 'F' | 'K';

export const UNIT_SYMBOL: Record<TempUnit, string> = { C: '°C', F: '°F', K: 'K' };

/** Convierte una temperatura en °C a la unidad indicada. */
export function toUnit(celsius: number, unit: TempUnit): number {
  if (unit === 'F') return celsius * 1.8 + 32;
  if (unit === 'K') return celsius + 273.15;
  return celsius;
}

/** Convierte a °C una temperatura dada en la unidad indicada. */
export function fromUnit(value: number, unit: TempUnit): number {
  if (unit === 'F') return (value - 32) / 1.8;
  if (unit === 'K') return value - 273.15;
  return value;
}

/** Convierte una diferencia de temperatura (sin desplazamiento de escala). */
export function deltaToUnit(deltaCelsius: number, unit: TempUnit): number {
  return unit === 'F' ? deltaCelsius * 1.8 : deltaCelsius;
}

export function deltaFromUnit(delta: number, unit: TempUnit): number {
  return unit === 'F' ? delta / 1.8 : delta;
}

const MINUS = '−';

/** Número con coma decimal y signo menos tipográfico. */
export function formatNumber(value: number, decimals = 1): string {
  if (!Number.isFinite(value)) return '—';
  const fixed = Math.abs(value).toFixed(decimals).replace('.', ',');
  // evita "−0,0"
  const isZero = Number.parseFloat(Math.abs(value).toFixed(decimals)) === 0;
  return (value < 0 && !isZero ? MINUS : '') + fixed;
}

/** Temperatura con unidad. Sin dato, o en el cero absoluto (píxel sin medición), muestra una raya. */
export function formatTemp(celsius: number, unit: TempUnit, decimals = 1): string {
  if (!Number.isFinite(celsius) || celsius <= -273.1) return '—';
  return `${formatNumber(toUnit(celsius, unit), decimals)} ${UNIT_SYMBOL[unit]}`;
}

/** Diferencia de temperatura con signo explícito. */
export function formatDelta(deltaCelsius: number, unit: TempUnit, decimals = 1): string {
  if (!Number.isFinite(deltaCelsius)) return '—';
  const v = deltaToUnit(deltaCelsius, unit);
  const body = formatNumber(v, decimals);
  const sign = v > 0 && !body.startsWith(MINUS) && Number.parseFloat(body.replace(',', '.')) !== 0 ? '+' : '';
  return `${sign}${body} ${UNIT_SYMBOL[unit]}`;
}

/** Entero con punto como separador de miles (327.680). */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
