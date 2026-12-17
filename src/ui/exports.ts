import { deltaToUnit, formatDelta, formatNumber, formatTemp, toUnit, UNIT_SYMBOL } from '../core/units';
import { canvasBytes, renderAnnotated } from '../export/annotate';
import { matrixCsv, tableCsv, type CsvCell } from '../export/csv';
import { buildKml, type Placemark } from '../export/kml';
import { parseProject, PROJECT_VERSION, serializeProject, type ProjectFile } from '../export/project';
import { collectReport, photosForFlashReport, reportDocx, reportHtml, reportPdf } from '../export/report';
import { baseName, saveFile, type SaveOutcome } from '../export/save';
import { encodeFloatTiff } from '../export/tiff';
import { buildXlsx } from '../export/xlsx';
import { ensureFrame, queueAnalyses, toSaved } from './actions';
import { analyzeImage, groupOf, issueText, needsConditions, referenceIds, worstSeverity, type WorstFinding } from './compute';
import {
  compare,
  currentDoc,
  currentVisible,
  deltas,
  display,
  images,
  loading,
  notify,
  paletteLut,
  range,
  refIds,
  results,
  settings,
  temps,
  visibles,
  type ImageDoc,
} from './store';
import { placementFor } from './viewer';

function report(outcome: SaveOutcome, what: string): void {
  if (outcome === 'saved') notify(`${what} guardado.`);
  else if (outcome === 'unavailable') notify('Esta vista no permite guardar archivos. Abre la aplicación desde su archivo .html para exportar.', 'error');
}

/**
 * Envuelve una exportación: si falla (por ejemplo, porque el archivo original ya no se puede leer),
 * lo avisa en vez de quedar en silencio.
 */
function guarded<A extends unknown[]>(what: string, run: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  return async (...args) => {
    try {
      await run(...args);
    } catch {
      loading.value = null;
      notify(`No se pudo generar ${what}. Si las imágenes estaban en una tarjeta o un disco externo, vuelve a conectarlo y ábrelas de nuevo.`, 'error');
    }
  };
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo leer la foto visible.'));
    img.src = url;
  });
}

/** Imagen en falso color con las mediciones y la barra de escala (y la foto de fondo, en vista de fusión). */
async function exportAnnotatedPngRun(): Promise<void> {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return;
  const deltaMap = deltas.peek();
  const visible = currentVisible.peek();
  const fusion = compare.peek() === 'fusion' && visible ? { image: await loadImage(visible.url), placement: placementFor(doc, visible), width: visible.width, height: visible.height } : undefined;
  const canvas = renderAnnotated({
    temps: t,
    width: doc.width,
    height: doc.height,
    range: range.peek(),
    lut: paletteLut.peek(),
    display: display.peek(),
    items: results.peek().map((r) => ({
      m: r.m,
      stats: r.stats,
      value: r.value,
      delta: deltaMap.get(r.m.id)?.delta,
      severity: deltaMap.get(r.m.id)?.classification.severity,
      isReference: refIds.peek().has(r.m.id),
    })),
    unit: settings.peek().unit,
    scale: doc.width >= 1000 ? 1.5 : 3,
    withScale: true,
    footer: `${doc.name} · ε ${formatNumber(doc.params.emissivity, 2)} · ${formatNumber(doc.params.distance, 1)} m`,
    fusion,
  });
  report(await saveFile(`${baseName(doc.name)}_thermo.png`, await canvasBytes(canvas, 'image/png'), 'image/png'), 'Imagen');
}

/** Matriz con la temperatura de cada píxel. */
async function exportMatrixCsvRun(): Promise<void> {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return;
  const unit = settings.peek().unit;
  const converted = unit === 'C' ? t : Float32Array.from(t, (v) => toUnit(v, unit));
  report(await saveFile(`${baseName(doc.name)}_temperaturas.csv`, matrixCsv(converted, doc.width, doc.height, { decimals: 2, locale: 'es' }), 'text/csv'), 'Archivo CSV');
}

/** TIFF de 32 bits en coma flotante con la temperatura exacta de cada píxel (°C). */
async function exportTiffRun(): Promise<void> {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return;
  const description = `Temperatura en grados Celsius. Emisividad ${doc.params.emissivity}, distancia ${doc.params.distance} m. Origen: ${doc.name}`;
  report(await saveFile(`${baseName(doc.name)}_temperatura.tiff`, encodeFloatTiff(t, doc.width, doc.height, description), 'image/tiff'), 'Archivo TIFF');
}

const SHAPE_NAME = { spot: 'Punto', line: 'Línea', rect: 'Rectángulo', ellipse: 'Elipse', polygon: 'Polígono' } as const;

const round = (v: number | null | undefined, decimals = 2): number | null => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(decimals)));

/** Una fila por medición, con valores numéricos en la unidad elegida. */
async function measurementRows(docs: ImageDoc[]): Promise<CsvCell[][]> {
  const s = settings.peek();
  const temp = (v: number | undefined) => (v === undefined ? null : round(toUnit(v, s.unit)));
  const rows: CsvCell[][] = [];
  for (const doc of docs) {
    if (doc.measurements.length === 0) continue;
    const { results: list, deltas: deltaMap, sensitivities: ranges, issues: issueMap } = analyzeImage(doc, await ensureFrame(doc), s);
    const refs = referenceIds(doc, list);
    for (const r of list) {
      const d = deltaMap.get(r.m.id);
      const range = ranges.get(r.m.id);
      const isRef = refs.has(r.m.id);
      rows.push([
        doc.name,
        doc.meta.dateTime ?? '',
        r.m.label,
        SHAPE_NAME[r.m.shape.type],
        temp(r.stats?.max),
        temp(r.stats?.mean),
        temp(r.stats?.min),
        r.stats ? round(r.stats.std * (s.unit === 'F' ? 1.8 : 1)) : null,
        r.stats?.count ?? null,
        round(r.emissivity),
        d ? round(deltaToUnit(d.delta, s.unit)) : null,
        d && d.corrected !== null ? round(deltaToUnit(d.corrected, s.unit)) : null,
        isRef ? 'Referencia' : (d?.classification.label ?? ''),
        isRef ? '' : (d?.classification.action ?? ''),
        doc.reference.type === 'coolest' ? (groupOf(r.m, r.value) ?? 'Fuera') : '',
        range ? temp(range.low) : null,
        range ? temp(range.high) : null,
        issueMap.has(r.m.id) ? issueText(issueMap.get(r.m.id)!) : '',
        r.m.note ?? '',
      ]);
    }
  }
  return rows;
}

const measurementHeader = (unit: string) => [
  'Imagen',
  'Fecha',
  'Medición',
  'Tipo',
  `Máximo (${unit})`,
  `Promedio (${unit})`,
  `Mínimo (${unit})`,
  'Desv. estándar',
  'Píxeles',
  'Emisividad',
  `Diferencia (${unit})`,
  `Diferencia a plena carga (${unit})`,
  'Evaluación',
  'Acción',
  'Grupo de comparación',
  `Lectura mínima si los parámetros varían (${unit})`,
  `Lectura máxima si los parámetros varían (${unit})`,
  'Advertencia',
  'Nota',
];

/** Una fila por imagen: temperaturas, parámetros y evaluación. */
async function summaryRows(docs: ImageDoc[]): Promise<CsvCell[][]> {
  const s = settings.peek();
  const temp = (v: number | undefined) => (v === undefined ? null : round(toUnit(v, s.unit)));
  const rows: CsvCell[][] = [];
  for (const doc of docs) {
    let worst: WorstFinding = { severity: 0, delta: NaN, corrected: null, label: '' };
    let evaluated = false;
    if (doc.measurements.length && doc.reference.type !== 'none') {
      const { deltas: deltaMap } = analyzeImage(doc, await ensureFrame(doc), s);
      evaluated = deltaMap.size > 0;
      worst = worstSeverity(deltaMap);
    }
    rows.push([
      doc.name,
      doc.meta.dateTime ?? '',
      doc.meta.model ?? '',
      temp(doc.summary?.max),
      temp(doc.summary?.objectMedian),
      doc.summary ? round(deltaToUnit(doc.summary.excess, s.unit)) : null,
      round(doc.params.emissivity),
      round(doc.params.distance, 1),
      round(doc.params.humidity, 0),
      temp(doc.params.reflected),
      needsConditions(doc) ? 'De fábrica' : 'Ajustados',
      doc.loadPercent,
      doc.measurements.length,
      Number.isFinite(worst.delta) ? round(deltaToUnit(worst.delta, s.unit)) : null,
      worst.corrected !== null ? round(deltaToUnit(worst.corrected, s.unit)) : null,
      evaluated ? (worst.severity === 0 ? 'Normal' : worst.label) : '',
      doc.meta.gps?.latitude ?? null,
      doc.meta.gps?.longitude ?? null,
      doc.notes,
    ]);
  }
  return rows;
}

const summaryHeader = (unit: string) => [
  'Imagen',
  'Fecha',
  'Cámara',
  `Máxima (${unit})`,
  `Típica del objeto (${unit})`,
  `Exceso sobre la típica (${unit})`,
  'Emisividad',
  'Distancia (m)',
  'Humedad (%)',
  `Temp. reflejada (${unit})`,
  'Parámetros',
  'Carga (%)',
  'Mediciones',
  `Mayor diferencia (${unit})`,
  `Mayor diferencia a plena carga (${unit})`,
  'Evaluación',
  'Latitud',
  'Longitud',
  'Observaciones',
];

/** Tabla de mediciones de la imagen actual o de todas. */
async function exportMeasurementsCsvRun(scope: 'current' | 'all'): Promise<void> {
  const docs = scope === 'current' ? (currentDoc.peek() ? [currentDoc.peek()!] : []) : images.peek();
  const rows = await measurementRows(docs);
  if (rows.length === 0) {
    notify('No hay mediciones que exportar.', 'error');
    return;
  }
  const unit = UNIT_SYMBOL[settings.peek().unit];
  const name = scope === 'current' ? `${baseName(docs[0].name)}_mediciones.csv` : `thermo_mediciones_${timestamp()}.csv`;
  report(await saveFile(name, tableCsv(measurementHeader(unit), rows, 'es'), 'text/csv'), 'Archivo CSV');
}

/** Resumen del lote en CSV: una fila por imagen. */
async function exportBatchCsvRun(ids?: string[]): Promise<void> {
  const docs = images.peek().filter((d) => !ids || ids.includes(d.id));
  if (docs.length === 0) return;
  const unit = UNIT_SYMBOL[settings.peek().unit];
  report(await saveFile(`thermo_resumen_${timestamp()}.csv`, tableCsv(summaryHeader(unit), await summaryRows(docs), 'es'), 'text/csv'), 'Resumen');
}

/** Libro Excel con dos hojas: resumen por imagen y todas las mediciones. */
async function exportWorkbookRun(ids?: string[]): Promise<void> {
  const docs = images.peek().filter((d) => !ids || ids.includes(d.id));
  if (docs.length === 0) return;
  const unit = UNIT_SYMBOL[settings.peek().unit];
  loading.value = { done: 0, total: 1, label: 'Preparando el libro Excel' };
  try {
    const book = buildXlsx([
      { name: 'Resumen', rows: [summaryHeader(unit), ...(await summaryRows(docs))], widths: [36, 18, 12, 12, 16, 18, 11, 12, 12, 16, 13, 10, 11, 18, 22, 22, 12, 12, 40] },
      { name: 'Mediciones', rows: [measurementHeader(unit), ...(await measurementRows(docs))], widths: [36, 18, 10, 12, 12, 12, 12, 13, 9, 11, 14, 22, 22, 34, 12, 24, 24, 50, 30] },
    ]);
    report(await saveFile(`thermo_lote_${timestamp()}.xlsx`, book, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'Libro Excel');
  } finally {
    loading.value = null;
  }
}

/** Posiciones de las imágenes para Google Earth, con su máxima y su evaluación. */
async function exportKmlRun(): Promise<void> {
  const s = settings.peek();
  const marks: Placemark[] = [];
  for (const doc of images.peek()) {
    const gps = doc.meta.gps;
    if (!gps) continue;
    const parts = [`Máxima ${formatTemp(doc.summary?.max ?? NaN, s.unit)}`];
    if (doc.measurements.length && doc.reference.type !== 'none') {
      const worst = worstSeverity(analyzeImage(doc, await ensureFrame(doc), s).deltas);
      if (Number.isFinite(worst.delta)) {
        const atFullLoad = worst.corrected !== null ? ` (${formatDelta(worst.corrected, s.unit)} a plena carga)` : '';
        parts.push(`mayor diferencia ${formatDelta(worst.delta, s.unit)}${atFullLoad}`, worst.severity === 0 ? 'Normal' : worst.label);
      }
    }
    if (doc.notes.trim()) parts.push(doc.notes.trim());
    marks.push({ name: doc.name, latitude: gps.latitude, longitude: gps.longitude, altitude: doc.meta.absoluteAltitude ?? gps.altitude, description: parts.join(' · ') });
  }
  if (marks.length === 0) {
    notify('Ninguna imagen trae posición GPS.', 'error');
    return;
  }
  report(await saveFile(`thermo_posiciones_${timestamp()}.kml`, buildKml(s.report.site || 'Inspección termográfica', marks), 'application/vnd.google-earth.kml+xml'), 'Archivo KML');
}

/** Imagen en falso color con las mediciones y la barra de escala (y la foto de fondo, en vista de fusión). */
export const exportAnnotatedPng = guarded('la imagen', exportAnnotatedPngRun);
/** Matriz con la temperatura de cada píxel. */
export const exportMatrixCsv = guarded('el archivo CSV', exportMatrixCsvRun);
/** TIFF de 32 bits en coma flotante con la temperatura exacta de cada píxel (°C). */
export const exportTiff = guarded('el archivo TIFF', exportTiffRun);
/** Tabla de mediciones de la imagen actual o de todas. */
export const exportMeasurementsCsv = guarded('el archivo CSV', exportMeasurementsCsvRun);
/** Resumen del lote en CSV: una fila por imagen. */
export const exportBatchCsv = guarded('el resumen', exportBatchCsvRun);
/** Libro Excel con dos hojas: resumen por imagen y todas las mediciones. */
export const exportWorkbook = guarded('el libro Excel', exportWorkbookRun);
/** Posiciones de las imágenes para Google Earth, con su máxima y su evaluación. */
export const exportKml = guarded('el archivo KML', exportKmlRun);

/** Guarda el análisis de todas las imágenes (sin las imágenes) para retomarlo después. */
export async function saveProject(): Promise<void> {
  const project: ProjectFile = { app: 'thermo', version: PROJECT_VERSION, savedAt: new Date().toISOString(), images: {} };
  for (const doc of images.peek()) {
    if (!doc.demo) project.images[doc.name] = toSaved(doc);
  }
  report(await saveFile(`thermo_proyecto_${timestamp()}.json`, serializeProject(project), 'application/json'), 'Proyecto');
}

/** Aplica un proyecto guardado a las imágenes abiertas (y a las que se abran después). */
export function openProjectText(text: string): void {
  try {
    const project = parseProject(text);
    const total = Object.keys(project.images).length;
    const applied = queueAnalyses(project.images);
    notify(
      applied === total
        ? `Proyecto aplicado a ${applied} ${applied === 1 ? 'imagen' : 'imágenes'}.`
        : `Proyecto leído: ${applied} de ${total} imágenes están abiertas. Abre las demás para recuperar su análisis.`,
    );
  } catch (err) {
    notify(err instanceof Error ? err.message : 'No se pudo leer el proyecto.', 'error');
  }
}

/**
 * Genera el informe de las imágenes indicadas.
 * @param detectedAt para el informe HTML: cuándo se hizo el análisis (en el Flash Report, la fecha de detección)
 */
export async function exportReport(
  ids: string[],
  format: 'pdf' | 'docx' | 'html',
  includeVisible: boolean,
  onProgress: (done: number, total: number) => void,
  detectedAt?: Date,
): Promise<void> {
  const docs = images.peek().filter((d) => ids.includes(d.id));
  if (docs.length === 0) return;
  const html = format === 'html';
  const data = await collectReport({ docs, visibles: visibles.peek(), display: display.peek(), settings: settings.peek(), includeVisible, plain: html, onProgress });
  if (html) await photosForFlashReport(data);
  const stem = docs.length === 1 ? `${baseName(docs[0].name)}_informe` : `thermo_informe_${timestamp()}`;
  if (html) report(await saveFile(`${stem}.html`, reportHtml(data, detectedAt), 'text/html'), 'Informe HTML');
  else if (format === 'pdf') report(await saveFile(`${stem}.pdf`, reportPdf(data), 'application/pdf'), 'Informe PDF');
  else report(await saveFile(`${stem}.docx`, reportDocx(data), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'Informe Word');
}
