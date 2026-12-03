import { temperaturesFor } from '../core/rjpeg';
import { formatNumber, toUnit, UNIT_SYMBOL } from '../core/units';
import { canvasBytes, renderAnnotated } from '../export/annotate';
import { matrixCsv, tableCsv, type CsvCell } from '../export/csv';
import { parseProject, serializeProject, type ProjectFile } from '../export/project';
import { collectReport, reportDocx, reportPdf } from '../export/report';
import { baseName, saveFile, type SaveOutcome } from '../export/save';
import { encodeFloatTiff } from '../export/tiff';
import { ensureFrame, queueAnalyses } from './actions';
import { computeDeltas, computeResults, emissivityCache, rangeFor, worstSeverity } from './compute';
import {
  currentDoc,
  deltas,
  display,
  images,
  notify,
  paletteLut,
  range,
  results,
  settings,
  temps,
  visibles,
  type ImageDoc,
} from './store';

function report(outcome: SaveOutcome, what: string): void {
  if (outcome === 'saved') notify(`${what} guardado.`);
  else if (outcome === 'unavailable') notify('Esta vista no permite guardar archivos. Abre Thermo desde su archivo .html para exportar.', 'error');
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Imagen en falso color con las mediciones y la barra de escala. */
export async function exportAnnotatedPng(): Promise<void> {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return;
  const deltaMap = deltas.peek();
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
      isReference: doc.reference.type === 'measurement' && doc.reference.id === r.m.id,
    })),
    unit: settings.peek().unit,
    scale: doc.width >= 1000 ? 1.5 : 3,
    withScale: true,
    footer: `${doc.name} · ε ${formatNumber(doc.params.emissivity, 2)} · ${formatNumber(doc.params.distance, 1)} m`,
  });
  report(await saveFile(`${baseName(doc.name)}_thermo.png`, await canvasBytes(canvas, 'image/png'), 'image/png'), 'Imagen');
}

/** Matriz con la temperatura de cada píxel. */
export async function exportMatrixCsv(): Promise<void> {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return;
  const unit = settings.peek().unit;
  const converted = unit === 'C' ? t : Float32Array.from(t, (v) => toUnit(v, unit));
  report(await saveFile(`${baseName(doc.name)}_temperaturas.csv`, matrixCsv(converted, doc.width, doc.height, { decimals: 2, locale: 'es' }), 'text/csv'), 'Archivo CSV');
}

/** TIFF de 32 bits en coma flotante con la temperatura exacta de cada píxel (°C). */
export async function exportTiff(): Promise<void> {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return;
  const description = `Thermo. Temperatura en grados Celsius. Emisividad ${doc.params.emissivity}, distancia ${doc.params.distance} m. Origen: ${doc.name}`;
  report(await saveFile(`${baseName(doc.name)}_temperatura.tiff`, encodeFloatTiff(t, doc.width, doc.height, description), 'image/tiff'), 'Archivo TIFF');
}

const SHAPE_NAME = { spot: 'Punto', line: 'Línea', rect: 'Rectángulo', ellipse: 'Elipse', polygon: 'Polígono' } as const;

async function measurementRowsFor(docs: ImageDoc[]): Promise<CsvCell[][]> {
  const s = settings.peek();
  const round = (v: number | undefined, d = 2) => (v === undefined || !Number.isFinite(v) ? null : Number(toUnit(v, s.unit).toFixed(d)));
  const rows: CsvCell[][] = [];
  for (const doc of docs) {
    if (doc.measurements.length === 0) continue;
    const frame = await ensureFrame(doc);
    const t = temperaturesFor(frame, doc.params);
    const list = computeResults(doc, t, emissivityCache(frame, doc.params));
    const deltaMap = computeDeltas(doc, list, s);
    for (const r of list) {
      const d = deltaMap.get(r.m.id);
      const isRef = doc.reference.type === 'measurement' && doc.reference.id === r.m.id;
      rows.push([
        doc.name,
        doc.meta.dateTime ?? '',
        r.m.label,
        SHAPE_NAME[r.m.shape.type],
        round(r.stats?.max),
        round(r.stats?.mean),
        round(r.stats?.min),
        r.stats ? Number(r.stats.std.toFixed(2)) : null,
        r.stats?.count ?? null,
        Number(r.emissivity.toFixed(2)),
        d ? Number((s.unit === 'F' ? d.delta * 1.8 : d.delta).toFixed(2)) : null,
        isRef ? 'Referencia' : (d?.classification.label ?? ''),
        r.m.note ?? '',
      ]);
    }
  }
  return rows;
}

const MEASUREMENT_HEADER = (unit: string) => [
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
  'Evaluación',
  'Nota',
];

/** Tabla de mediciones de la imagen actual o de todas. */
export async function exportMeasurementsCsv(scope: 'current' | 'all'): Promise<void> {
  const docs = scope === 'current' ? (currentDoc.peek() ? [currentDoc.peek()!] : []) : images.peek();
  const rows = await measurementRowsFor(docs);
  if (rows.length === 0) {
    notify('No hay mediciones que exportar.', 'error');
    return;
  }
  const unit = UNIT_SYMBOL[settings.peek().unit];
  const name = scope === 'current' ? `${baseName(docs[0].name)}_mediciones.csv` : `thermo_mediciones_${timestamp()}.csv`;
  report(await saveFile(name, tableCsv(MEASUREMENT_HEADER(unit), rows, 'es'), 'text/csv'), 'Archivo CSV');
}

/** Una fila por imagen: temperaturas, parámetros y evaluación. */
export async function exportBatchCsv(ids?: string[]): Promise<void> {
  const s = settings.peek();
  const docs = images.peek().filter((d) => !ids || ids.includes(d.id));
  if (docs.length === 0) return;
  const unit = UNIT_SYMBOL[s.unit];
  const round = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? null : Number(toUnit(v, s.unit).toFixed(2)));
  const rows: CsvCell[][] = [];
  for (const doc of docs) {
    let worst = { severity: 0, delta: NaN };
    let label = '';
    if (doc.measurements.length && doc.reference.type !== 'none') {
      const frame = await ensureFrame(doc);
      const t = temperaturesFor(frame, doc.params);
      const deltaMap = computeDeltas(doc, computeResults(doc, t, emissivityCache(frame, doc.params)), s);
      worst = worstSeverity(deltaMap);
      label = worst.severity === 0 ? 'Normal' : ([...deltaMap.values()].find((d) => d.classification.severity === worst.severity)?.classification.label ?? '');
    }
    rows.push([
      doc.name,
      doc.meta.dateTime ?? '',
      doc.meta.model ?? '',
      round(doc.summary?.max),
      round(doc.summary?.objectMedian),
      round(doc.summary?.mean),
      Number(doc.params.emissivity.toFixed(2)),
      Number(doc.params.distance.toFixed(1)),
      Number(doc.params.humidity.toFixed(0)),
      round(doc.params.reflected),
      doc.measurements.length,
      Number.isFinite(worst.delta) ? Number((s.unit === 'F' ? worst.delta * 1.8 : worst.delta).toFixed(2)) : null,
      label,
      doc.meta.gps?.latitude ?? null,
      doc.meta.gps?.longitude ?? null,
      doc.notes,
    ]);
  }
  const header = [
    'Imagen',
    'Fecha',
    'Cámara',
    `Máxima (${unit})`,
    `Típica del objeto (${unit})`,
    `Promedio (${unit})`,
    'Emisividad',
    'Distancia (m)',
    'Humedad (%)',
    `Temp. reflejada (${unit})`,
    'Mediciones',
    `Mayor diferencia (${unit})`,
    'Evaluación',
    'Latitud',
    'Longitud',
    'Observaciones',
  ];
  report(await saveFile(`thermo_resumen_${timestamp()}.csv`, tableCsv(header, rows, 'es'), 'text/csv'), 'Resumen');
}

/** Guarda el análisis de todas las imágenes (sin las imágenes) para retomarlo después. */
export async function saveProject(): Promise<void> {
  const project: ProjectFile = { app: 'thermo', version: 1, savedAt: new Date().toISOString(), images: {} };
  for (const doc of images.peek()) {
    project.images[doc.name] = { params: doc.params, measurements: doc.measurements, reference: doc.reference, notes: doc.notes };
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

/** Genera el informe de las imágenes indicadas. */
export async function exportReport(
  ids: string[],
  format: 'pdf' | 'docx',
  includeVisible: boolean,
  onProgress: (done: number, total: number) => void,
): Promise<void> {
  const docs = images.peek().filter((d) => ids.includes(d.id));
  if (docs.length === 0) return;
  const data = await collectReport({ docs, visibles: visibles.peek(), display: display.peek(), settings: settings.peek(), includeVisible, onProgress });
  const stem = docs.length === 1 ? `${baseName(docs[0].name)}_informe` : `thermo_informe_${timestamp()}`;
  if (format === 'pdf') report(await saveFile(`${stem}.pdf`, reportPdf(data), 'application/pdf'), 'Informe PDF');
  else report(await saveFile(`${stem}.docx`, reportDocx(data), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'Informe Word');
}

export { rangeFor };
