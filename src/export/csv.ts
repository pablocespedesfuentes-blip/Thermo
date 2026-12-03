/** 'es': coma decimal y punto y coma (lo que espera Excel en Chile). 'en': punto decimal y coma. */
export type CsvLocale = 'es' | 'en';

const EOL = '\r\n';

/** Matriz de temperaturas: una fila de texto por fila de imagen. Los píxeles sin dato quedan vacíos. */
export function matrixCsv(
  temps: Float32Array,
  width: number,
  height: number,
  options: { decimals?: number; locale?: CsvLocale } = {},
): string {
  const decimals = options.decimals ?? 2;
  const es = (options.locale ?? 'es') === 'es';
  const sep = es ? ';' : ',';
  const lines: string[] = new Array(height);
  const row: string[] = new Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = temps[y * width + x];
      if (v !== v) row[x] = '';
      else {
        const s = v.toFixed(decimals);
        row[x] = es ? s.replace('.', ',') : s;
      }
    }
    lines[y] = row.join(sep);
  }
  return lines.join(EOL) + EOL;
}

export type CsvCell = string | number | null | undefined;

/** Tabla con encabezados. Incluye la marca BOM para que Excel reconozca los acentos. */
export function tableCsv(header: string[], rows: CsvCell[][], locale: CsvLocale = 'es'): string {
  const es = locale === 'es';
  const sep = es ? ';' : ',';
  const cell = (v: CsvCell): string => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return '';
      const s = String(v);
      return es ? s.replace('.', ',') : s;
    }
    return /["\r\n]/.test(v) || v.includes(sep) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [header, ...rows].map((r) => r.map(cell).join(sep));
  return '﻿' + lines.join(EOL) + EOL;
}
