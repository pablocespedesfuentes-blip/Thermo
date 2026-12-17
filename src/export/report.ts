import { jsPDF } from 'jspdf';
import { LOAD_MIN, loadCorrectionState } from '../core/analysis';
import { buildPaletteLut, paletteById } from '../core/palettes';
import { renderRgba } from '../core/render';
import { DEFAULT_TOLERANCE, FACTORY_PARAMS, type PixelIssue, type ReadingSensitivity } from '../core/uncertainty';
import { formatDelta, formatNumber, formatTemp, toUnit, UNIT_SYMBOL, type TempUnit } from '../core/units';
import { ensureFrame, summarize } from '../ui/actions';
import { analyzeImage, criterionFor, groupOf, issueText, needsConditions, rangeFor, readingPixel, referenceIds, referenceValue, worstSeverity, type DeltaResult, type MeasurementResult } from '../ui/compute';
import { SEVERITY_COLORS } from '../ui/overlay';
import type { AppSettings, DisplaySettings, ImageDoc, ImageSummary, VisibleDoc } from '../ui/store';
import { canvasBytes, renderAnnotated } from './annotate';
import { buildDocx, type DocBlock, type DocCell } from './docx';
import { buildReportHtml, viewIds } from './html';

interface Picture {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface ReportImage {
  doc: ImageDoc;
  annotated: Picture;
  /** Termografía sin anotaciones, en su tamaño nativo (solo si se pidió, para el informe HTML). */
  plain: Picture | null;
  visible: Picture | null;
  results: MeasurementResult[];
  deltas: Map<string, DeltaResult>;
  /** Rango de cada lectura si los parámetros están algo errados. */
  sensitivities: Map<string, ReadingSensitivity>;
  /** Mediciones cuyo píxel no muestra de verdad al objeto (angosto o de borde). */
  issues: Map<string, PixelIssue>;
  summary: ImageSummary;
  referenceValue: number;
}

export interface ReportData {
  settings: AppSettings;
  generatedAt: Date;
  images: ReportImage[];
}

export interface ReportInputs {
  docs: ImageDoc[];
  visibles: VisibleDoc[];
  display: DisplaySettings;
  settings: AppSettings;
  includeVisible: boolean;
  /** Incluir además cada termografía sin anotaciones (para el informe HTML). */
  plain?: boolean;
  onProgress?: (done: number, total: number) => void;
}

/** Vuelve a codificar una imagen como JPEG, reducida según `factor` (que recibe su ancho y su alto). */
async function scaledJpeg(source: Blob, factor: (width: number, height: number) => number): Promise<Picture | null> {
  try {
    const bitmap = await createImageBitmap(source);
    const f = Math.min(1, factor(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * f));
    canvas.height = Math.max(1, Math.round(bitmap.height * f));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return { data: await canvasBytes(canvas, 'image/jpeg', 0.85), width: canvas.width, height: canvas.height };
  } catch {
    return null;
  }
}

const visiblePicture = (v: VisibleDoc) => scaledJpeg(v.file, (w, h) => 1400 / Math.max(w, h));

/** El extractor del Flash Report toma por «foto de una vista» todo JPEG de más de este ancho, en píxeles. */
const EXTRACTOR_PHOTO_WIDTH = 1000;

/**
 * Deja las fotos visibles como las necesita el extractor del Flash Report, que las reparte entre las vistas
 * por orden: sirve solo si todas las vistas traen una. Si a alguna le falta, las demás se reducen para que el
 * extractor no las tome y no termine cada foto en la vista equivocada.
 * @returns false si hubo que reducirlas (el Flash Report no podrá sacar las fotos de este informe)
 */
export async function photosForFlashReport(data: ReportData): Promise<boolean> {
  const wide = data.images.filter((img) => img.visible && img.visible.width > EXTRACTOR_PHOTO_WIDTH);
  if (wide.length === 0 || wide.length === data.images.length) return true;
  for (const img of wide) {
    img.visible = await scaledJpeg(new Blob([img.visible!.data as BlobPart], { type: 'image/jpeg' }), (w) => EXTRACTOR_PHOTO_WIDTH / w);
  }
  return false;
}

/** Calcula todo lo que el informe necesita de cada imagen (lee de nuevo los archivos que no estén en memoria). */
export async function collectReport(inputs: ReportInputs): Promise<ReportData> {
  const { docs, display, settings } = inputs;
  const lut = buildPaletteLut(paletteById(display.paletteId), display.invert);
  const images: ReportImage[] = [];
  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    const frame = await ensureFrame(doc);
    const { temps, results, deltas, sensitivities, issues } = analyzeImage(doc, frame, settings);
    const refs = referenceIds(doc, results);
    const canvas = renderAnnotated({
      temps,
      width: doc.width,
      height: doc.height,
      range: rangeFor(temps, display),
      lut,
      display,
      items: results.map((r) => ({
        m: r.m,
        stats: r.stats,
        value: r.value,
        delta: deltas.get(r.m.id)?.delta,
        severity: deltas.get(r.m.id)?.classification.severity,
        isReference: refs.has(r.m.id),
      })),
      unit: settings.unit,
      scale: doc.width >= 1000 ? 1 : 2,
      withScale: true,
    });
    const visible = inputs.includeVisible && doc.visibleId ? inputs.visibles.find((v) => v.id === doc.visibleId) : undefined;
    let plain: Picture | null = null;
    if (inputs.plain) {
      const bare = document.createElement('canvas');
      bare.width = doc.width;
      bare.height = doc.height;
      const ctx = bare.getContext('2d')!;
      const pixels = ctx.createImageData(doc.width, doc.height);
      renderRgba(temps, { ...rangeFor(temps, display), lut }, pixels.data);
      ctx.putImageData(pixels, 0, 0);
      plain = { data: await canvasBytes(bare, 'image/png'), width: doc.width, height: doc.height };
    }
    images.push({
      doc,
      annotated: { data: await canvasBytes(canvas, 'image/jpeg', 0.92), width: canvas.width, height: canvas.height },
      plain,
      visible: visible ? await visiblePicture(visible) : null,
      results,
      deltas,
      sensitivities,
      issues,
      summary: summarize(temps, doc.width, doc.height),
      referenceValue: referenceValue(doc, results),
    });
    inputs.onProgress?.(i + 1, docs.length);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { settings, generatedAt: new Date(), images };
}

// ---------------------------------------------------------------------------------------------
// Contenido común a PDF y Word

const SHAPE_NAME = { spot: 'Punto', line: 'Línea', rect: 'Rectángulo', ellipse: 'Elipse', polygon: 'Polígono' } as const;

function dateText(iso: string | undefined): string {
  if (!iso) return '—';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` : iso;
}

function todayText(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
}

function captureRows(img: ReportImage): string[][] {
  const m = img.doc.meta;
  const rows: string[][] = [
    ['Archivo', img.doc.name],
    ['Fecha de captura', dateText(m.dateTime)],
    ['Cámara', [m.make, m.model].filter(Boolean).join(' ') || '—'],
  ];
  if (m.gps) rows.push(['Posición', `${formatNumber(m.gps.latitude, 6)}; ${formatNumber(m.gps.longitude, 6)}`]);
  if (m.relativeAltitude !== undefined) rows.push(['Altura de vuelo', `${formatNumber(m.relativeAltitude, 1)} m`]);
  if (m.lrfDistance !== undefined) rows.push(['Distancia por telémetro', `${formatNumber(m.lrfDistance, 1)} m`]);
  return rows;
}

function paramRows(img: ReportImage, unit: TempUnit): string[][] {
  const p = img.doc.params;
  const rows: string[][] = [
    ['Emisividad', formatNumber(p.emissivity, 2)],
    ['Distancia', `${formatNumber(p.distance, 1)} m`],
    ['Humedad relativa', `${formatNumber(p.humidity, 0)} %`],
    [img.doc.ambientParam ? 'Temperatura reflejada' : 'Temperatura reflejada y del aire', formatTemp(p.reflected, unit)],
  ];
  if (img.doc.ambientParam) rows.push(['Temperatura del aire', formatTemp(p.ambient, unit)]);
  if (needsConditions(img.doc)) rows.push(['Parámetros', 'De fábrica, sin ajustar']);
  rows.push(['Máxima de la imagen', formatTemp(img.summary.max, unit)]);
  rows.push(['Típica del objeto', formatTemp(img.summary.objectMedian, unit)]);
  return rows;
}

interface MeasurementRow {
  cells: string[];
  severity: number;
}

function measurementRows(img: ReportImage, unit: TempUnit): MeasurementRow[] {
  const refs = referenceIds(img.doc, img.results);
  return img.results.map((r) => {
    const d = img.deltas.get(r.m.id);
    const isRef = refs.has(r.m.id);
    const area = r.m.shape.type !== 'spot';
    const range = img.sensitivities.get(r.m.id);
    const span = range && Number.isFinite(range.low) && Number.isFinite(range.high) ? ` (${formatNumber(toUnit(range.low, unit), 1)} a ${formatNumber(toUnit(range.high, unit), 1)})` : '';
    return {
      severity: d?.classification.severity ?? 0,
      cells: [
        r.m.label,
        SHAPE_NAME[r.m.shape.type],
        r.stats ? formatTemp(area ? r.stats.max : r.value, unit) + span : '—',
        r.stats && area ? formatTemp(r.stats.mean, unit) : '—',
        r.stats && area ? formatTemp(r.stats.min, unit) : '—',
        formatNumber(r.emissivity, 2),
        isRef ? 'Referencia' : d ? formatDelta(d.delta, unit) + (d.corrected !== null ? ` (${formatDelta(d.corrected, unit)} a plena carga)` : '') : '—',
        isRef ? '—' : d ? (d.classification.severity === 0 ? 'Normal' : `${d.classification.label}. ${d.classification.action}`) : '—',
      ],
    };
  });
}

/**
 * Advertencias que el lector del informe debe conocer antes de usar los números de una imagen:
 * parámetros de fábrica sin ajustar, mediciones sobre objetos que la cámara no resuelve y qué significa
 * el rango entre paréntesis.
 */
export function cautionTexts(img: ReportImage, unit: TempUnit): string[] {
  const out: string[] = [];
  if (needsConditions(img.doc)) {
    out.push(
      `Los parámetros de medición de esta imagen son los de fábrica de la cámara (emisividad ${formatNumber(FACTORY_PARAMS.emissivity, 2)}, ${formatNumber(FACTORY_PARAMS.distance, 0)} m, ${formatNumber(FACTORY_PARAMS.humidity, 0)} %, ${formatTemp(FACTORY_PARAMS.reflected, unit)}): no se ajustaron a las condiciones de la inspección. Las temperaturas absolutas pueden diferir de las reales; las diferencias entre componentes se ven mucho menos afectadas.`,
    );
  }
  for (const r of img.results) {
    const issue = img.issues.get(r.m.id);
    if (issue) out.push(`${r.m.label}: ${issueText(issue)}`);
  }
  if (img.results.some((r) => img.sensitivities.has(r.m.id))) {
    const t = DEFAULT_TOLERANCE;
    out.push(
      `Entre paréntesis, el rango de cada lectura si la emisividad varía ±${formatNumber(t.emissivity, 2)}, la temperatura reflejada ±${formatNumber(t.reflected * (unit === 'F' ? 1.8 : 1), 0)} ${UNIT_SYMBOL[unit]}, la distancia ±${formatNumber(t.distanceFraction * 100, 0)} % y la humedad ±${formatNumber(t.humidity, 0)} puntos. No incluye la exactitud propia de la cámara.`,
    );
  }
  return out;
}

/** Frase sobre la carga del circuito durante la inspección, para acompañar las diferencias. */
function loadText(img: ReportImage, settings: AppSettings): string {
  const percent = img.doc.loadPercent;
  const state = loadCorrectionState(percent);
  return (
    percent === null || state === 'none'
      ? ''
      : state === 'applied'
        ? ` Inspección con el circuito al ${formatNumber(percent, 0)} % de su carga nominal: la evaluación usa la diferencia estimada a plena carga (exponente ${formatNumber(settings.loadExponent, 1)}).`
        : state === 'too-low'
          ? ` Inspección con el circuito al ${formatNumber(percent, 0)} % de su carga nominal: con menos de ${LOAD_MIN} % no se estima la diferencia a plena carga, y la severidad puede estar subestimada.`
          : ` Inspección con el circuito al ${formatNumber(percent, 0)} % de su carga nominal.`
  );
}

function referenceText(img: ReportImage, settings: AppSettings): string | null {
  const ref = img.doc.reference;
  if (ref.type === 'none') return null;
  if (ref.type === 'coolest') {
    // Comparación entre fases: una referencia por grupo de componentes similares.
    const refs = referenceIds(img.doc, img.results);
    const named = img.results.filter((r) => refs.has(r.m.id)).map((r) => `${refs.size > 1 ? `grupo ${groupOf(r.m, r.value)}, ` : ''}${r.m.label} (${formatTemp(r.value, settings.unit)})`);
    if (named.length === 0) return null;
    return `Cada medición se compara con la más fría de su grupo de componentes similares: ${named.join('; ')}. Criterio: ${criterionFor(ref, settings).name}.${loadText(img, settings)}`;
  }
  if (!Number.isFinite(img.referenceValue)) return null;
  const what =
    ref.type === 'measurement'
      ? `la medición ${img.results.find((r) => r.m.id === ref.id)?.m.label ?? ''}`
      : ref.type === 'ambient'
        ? 'la temperatura ambiente ingresada'
        : 'un valor ingresado manualmente';
  return `Diferencias calculadas respecto de ${what} (${formatTemp(img.referenceValue, settings.unit)}). Criterio: ${criterionFor(ref, settings).name}.${loadText(img, settings)}`;
}

function summaryRows(data: ReportData): MeasurementRow[] {
  return data.images.map((img, i) => {
    const worst = worstSeverity(img.deltas);
    const label = worst.label;
    return {
      severity: worst.severity,
      cells: [
        String(i + 1),
        img.doc.name,
        dateText(img.doc.meta.dateTime),
        formatTemp(img.summary.max, data.settings.unit),
        Number.isFinite(worst.delta)
          ? formatDelta(worst.delta, data.settings.unit) + (worst.corrected !== null ? ` (${formatDelta(worst.corrected, data.settings.unit)} a plena carga)` : '')
          : '—',
        img.deltas.size === 0 ? 'Sin evaluar' : worst.severity === 0 ? 'Normal' : (label ?? '—'),
      ],
    };
  });
}

const MEASUREMENT_HEADER = ['Medición', 'Tipo', 'Máx. / valor', 'Promedio', 'Mínimo', 'Emisividad', 'Diferencia', 'Evaluación y acción'];
const MEASUREMENT_WIDTHS = [1, 1.05, 1.7, 0.95, 0.9, 1.15, 1.35, 2.3];

/** Texto con la cantidad de imágenes por resultado: «2 con discrepancia mayor · 1 normal · 3 sin evaluar». */
function findingsText(data: ReportData): string {
  const counts = new Map<string, { n: number; severity: number }>();
  for (const img of data.images) {
    const worst = worstSeverity(img.deltas);
    const key = img.deltas.size === 0 ? 'sin evaluar' : worst.severity === 0 ? 'normal' : worst.label.toLowerCase();
    const entry = counts.get(key) ?? { n: 0, severity: img.deltas.size === 0 ? -1 : worst.severity };
    entry.n++;
    counts.set(key, entry);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].severity - a[1].severity)
    .map(([label, { n }]) => `${n} ${label}`)
    .join(' · ');
}
const SUMMARY_HEADER = ['N.º', 'Imagen', 'Fecha', 'Máxima', 'Mayor diferencia', 'Evaluación'];

// ---------------------------------------------------------------------------------------------
// HTML

/**
 * Informe en un archivo HTML. Es también la entrada del formato Flash Report (ver `html.ts`): cada imagen
 * va como una vista «IR NN», con su termografía sin anotaciones, los marcadores de sus mediciones y sus
 * datos. Requiere que `collectReport` se haya llamado con `plain`.
 */
/**
 * Informe en HTML, que además es la entrada del formato Flash Report.
 * @param detectedAt cuándo se hizo el análisis; si no se indica, el momento en que se genera el informe
 */
export function reportHtml(data: ReportData, detectedAt: Date = data.generatedAt): string {
  const { settings, generatedAt } = data;
  const r = settings.report;
  const unit = settings.unit;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const facts: Array<[string, string]> = [];
  if (r.company) facts.push(['Empresa', r.company]);
  if (r.site) facts.push(['Instalación o equipo', r.site]);
  if (r.inspector) facts.push(['Inspector', r.inspector]);
  const taken = data.images.map((img) => img.doc.meta.dateTime).filter((d): d is string => !!d).sort();
  if (taken.length) {
    const first = dateText(taken[0]);
    const last = dateText(taken[taken.length - 1]);
    facts.push(['Imágenes tomadas', first === last ? first : first.slice(0, 10) === last.slice(0, 10) ? `${first} a ${last.slice(11)}` : `${first} a ${last}`]);
  }
  facts.push(['Imágenes', String(data.images.length)]);
  const { ids } = viewIds(data.images.map((img) => img.doc.name));
  const summary = summaryRows(data).map((row, i) => [ids[i], ...row.cells.slice(1)]);
  return buildReportHtml({
    title: r.title || 'Informe de inspección termográfica',
    facts,
    // En un hallazgo de inspección, la detección es el momento del análisis, no el de la toma.
    analysedAt: `${todayText(detectedAt)} a las ${p2(detectedAt.getHours())}:${p2(detectedAt.getMinutes())} (fecha y hora de detección)`,
    summaryHeader: ['Vista', ...SUMMARY_HEADER.slice(1)],
    summaryRows: summary,
    views: data.images.map((img) => {
      const rows = measurementRows(img, unit);
      const gps = img.doc.meta.gps;
      const paragraphs: string[] = [];
      const reference = referenceText(img, settings);
      if (reference) paragraphs.push(reference);
      paragraphs.push(...cautionTexts(img, unit));
      if (img.doc.notes.trim()) paragraphs.push(`Observaciones: ${img.doc.notes.trim()}`);
      if (img.doc.warnings.length) paragraphs.push('Las temperaturas de esta imagen son aproximadas (la cámara usa una calibración que Thermo no incluye).');
      return {
        name: img.doc.name,
        dateTime: img.doc.meta.dateTime ? img.doc.meta.dateTime.replace('T', ' ') : 'sin fecha',
        width: img.doc.width,
        height: img.doc.height,
        thermalPng: img.plain?.data ?? new Uint8Array(),
        visibleJpeg: img.visible?.data ?? null,
        measurementHeader: [...MEASUREMENT_HEADER.slice(2), 'Nota', 'Advertencia'],
        measurements: img.results.flatMap((res, i) => {
          const at = readingPixel(res);
          if (!at) return [];
          // El centro de un punto ya viene en coordenadas de centro de píxel; el máximo de un área, en índice de píxel.
          const centre = res.m.shape.type === 'spot' ? { x: res.m.shape.x, y: res.m.shape.y } : { x: at.x + 0.5, y: at.y + 0.5 };
          const issue = img.issues.get(res.m.id);
          return [
            {
              label: res.m.label,
              type: SHAPE_NAME[res.m.shape.type],
              x: centre.x,
              y: centre.y,
              celsius: res.value,
              cells: [...rows[i].cells.slice(2), res.m.note ?? '', issue ? issueText(issue) : ''],
            },
          ];
        }),
        coordinates: gps ? `${gps.latitude.toFixed(6)}, ${gps.longitude.toFixed(6)}` : null,
        facts: [...captureRows(img).filter(([k]) => k !== 'Archivo' && k !== 'Posición'), ...paramRows(img, unit)].map(([k, v]) => [k, v] as [string, string]),
        paragraphs,
      };
    }),
    footer: `Generado con THERMO DJI V2 el ${todayText(generatedAt)}`,
  });
}

// ---------------------------------------------------------------------------------------------
// Word

export function reportDocx(data: ReportData): Uint8Array {
  const { settings } = data;
  const r = settings.report;
  const blocks: DocBlock[] = [];
  blocks.push({ type: 'heading', level: 1, text: r.title || 'Informe de inspección termográfica' });
  const meta = [r.company, r.site && `Instalación: ${r.site}`, r.inspector && `Inspector: ${r.inspector}`, `Fecha del informe: ${todayText(data.generatedAt)}`]
    .filter(Boolean)
    .join('\n');
  blocks.push({ type: 'paragraph', text: meta });
  if (data.images.length > 1) {
    blocks.push({ type: 'heading', level: 2, text: 'Resumen' });
    blocks.push({ type: 'paragraph', text: `Resultado por imagen: ${findingsText(data)}.` });
    blocks.push({ type: 'table', header: SUMMARY_HEADER, rows: summaryRows(data).map((x) => x.cells), widths: [0.6, 3.4, 1.8, 1.2, 1.5, 1.9] });
  }
  for (const img of data.images) {
    blocks.push({ type: 'pageBreak' });
    blocks.push({ type: 'heading', level: 2, text: img.doc.name });
    const thermal: DocCell = { type: 'image', data: img.annotated.data, mime: 'image/jpeg', widthPx: img.annotated.width, heightPx: img.annotated.height, widthCm: 8.3 };
    if (img.visible) {
      const visible: DocCell = { type: 'image', data: img.visible.data, mime: 'image/jpeg', widthPx: img.visible.width, heightPx: img.visible.height, widthCm: 8.3 };
      blocks.push({ type: 'table', rows: [[thermal, visible]], plain: true });
    } else {
      blocks.push({ type: 'image', data: img.annotated.data, mime: 'image/jpeg', widthPx: img.annotated.width, heightPx: img.annotated.height, widthCm: 14 });
    }
    blocks.push({ type: 'heading', level: 3, text: 'Datos de captura y parámetros' });
    const capture = captureRows(img);
    const params = paramRows(img, settings.unit);
    const rows: string[][] = [];
    for (let i = 0; i < Math.max(capture.length, params.length); i++) {
      rows.push([capture[i]?.[0] ?? '', capture[i]?.[1] ?? '', params[i]?.[0] ?? '', params[i]?.[1] ?? '']);
    }
    blocks.push({ type: 'table', rows, widths: [1.5, 2.4, 2.1, 1.2] });
    if (img.results.length) {
      blocks.push({ type: 'heading', level: 3, text: 'Mediciones' });
      blocks.push({ type: 'table', header: MEASUREMENT_HEADER, rows: measurementRows(img, settings.unit).map((x) => x.cells), widths: MEASUREMENT_WIDTHS });
      const ref = referenceText(img, settings);
      if (ref) blocks.push({ type: 'paragraph', text: ref, small: true });
    }
    for (const caution of cautionTexts(img, settings.unit)) blocks.push({ type: 'paragraph', text: caution, small: true });
    if (img.doc.notes.trim()) {
      blocks.push({ type: 'heading', level: 3, text: 'Observaciones' });
      blocks.push({ type: 'paragraph', text: img.doc.notes.trim() });
    }
    if (img.doc.warnings.length) {
      blocks.push({ type: 'paragraph', text: 'Nota: las temperaturas de esta imagen son aproximadas (la cámara usa una calibración que Thermo no incluye).', small: true });
    }
  }
  return buildDocx(blocks, { title: r.title, author: r.inspector || r.company || 'THERMO DJI V2' });
}

// ---------------------------------------------------------------------------------------------
// PDF

/** La fuente estándar del PDF no tiene algunos signos: se reemplazan por equivalentes legibles. */
function pdfSafe(text: string): string {
  return text.replace(/−/g, '-').replace(/Δ/g, 'Dif. ').replace(/ε/g, 'emis.').replace(/[≤]/g, '<=').replace(/[≥]/g, '>=').replace(/[^\x09\x0a\x20-\x7e\xa0-\xff–—‘’“”•…]/g, '?');
}

function hexRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const PAGE = { w: 210, h: 297, margin: 15 };
const CONTENT_W = PAGE.w - PAGE.margin * 2;

class PdfWriter {
  readonly pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  y = PAGE.margin;

  constructor(private readonly data: ReportData) {
    this.header();
  }

  private header(): void {
    const { pdf } = this;
    const r = this.data.settings.report;
    let x = PAGE.margin;
    if (r.logo) {
      try {
        const props = pdf.getImageProperties(r.logo);
        const h = 9;
        const w = Math.min(40, (props.width / props.height) * h);
        pdf.addImage(r.logo, props.fileType, x, 8, w, h);
        x += w + 4;
      } catch {
        // logo en un formato que el PDF no acepta: se omite
      }
    }
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.setTextColor(60, 68, 78);
    pdf.text(pdfSafe(r.title || 'Informe de inspección termográfica'), x, 12);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(110, 120, 132);
    const right = [r.company, r.site].filter(Boolean).join(' · ');
    if (right) pdf.text(pdfSafe(right), PAGE.w - PAGE.margin, 12, { align: 'right' });
    pdf.setDrawColor(200, 206, 214);
    pdf.setLineWidth(0.2);
    pdf.line(PAGE.margin, 19, PAGE.w - PAGE.margin, 19);
    this.y = 26;
  }

  newPage(): void {
    this.pdf.addPage();
    this.header();
  }

  ensure(height: number): void {
    if (this.y + height > PAGE.h - PAGE.margin - 8) this.newPage();
  }

  heading(text: string, size: number, gapBefore = 3): void {
    this.ensure(size * 0.5 + 8);
    this.y += gapBefore;
    this.pdf.setFont('helvetica', 'bold');
    this.pdf.setFontSize(size);
    this.pdf.setTextColor(28, 34, 42);
    const lines = this.pdf.splitTextToSize(pdfSafe(text), CONTENT_W) as string[];
    this.pdf.text(lines, PAGE.margin, this.y + size * 0.3);
    this.y += lines.length * size * 0.42 + 3;
  }

  paragraph(text: string, size = 9.5, color: [number, number, number] = [50, 58, 68]): void {
    this.pdf.setFont('helvetica', 'normal');
    this.pdf.setFontSize(size);
    this.pdf.setTextColor(...color);
    const lines = this.pdf.splitTextToSize(pdfSafe(text), CONTENT_W) as string[];
    const lineH = size * 0.42;
    for (const line of lines) {
      this.ensure(lineH);
      this.pdf.text(line, PAGE.margin, this.y + lineH * 0.75);
      this.y += lineH;
    }
    this.y += 2;
  }

  picture(p: Picture, x: number, width: number, maxHeight: number): number {
    let w = width;
    let h = (w * p.height) / p.width;
    if (h > maxHeight) {
      h = maxHeight;
      w = (h * p.width) / p.height;
    }
    this.pdf.addImage(p.data, 'JPEG', x + (width - w) / 2, this.y, w, h, undefined, 'FAST');
    return h;
  }

  table(header: string[] | null, rows: Array<{ cells: string[]; severity?: number }>, weights: number[], x = PAGE.margin, width = CONTENT_W): void {
    const { pdf } = this;
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / total) * width);
    const size = 8;
    const lineH = size * 0.42;
    const pad = 1.4;
    const drawRow = (cells: string[], isHeader: boolean, severity?: number) => {
      pdf.setFont('helvetica', isHeader ? 'bold' : 'normal');
      pdf.setFontSize(size);
      const wrapped = cells.map((c, i) => pdf.splitTextToSize(pdfSafe(c), widths[i] - pad * 2) as string[]);
      const h = Math.max(...wrapped.map((w) => w.length)) * lineH + pad * 2;
      this.ensure(h);
      let cx = x;
      if (isHeader) {
        pdf.setFillColor(233, 237, 241);
        pdf.rect(x, this.y, width, h, 'F');
      }
      if (severity !== undefined && severity > 0) {
        pdf.setFillColor(...hexRgb(SEVERITY_COLORS[Math.min(severity, SEVERITY_COLORS.length - 1)]));
        pdf.rect(x, this.y, 1.1, h, 'F');
      }
      pdf.setTextColor(isHeader ? 40 : 50, isHeader ? 46 : 58, isHeader ? 54 : 68);
      wrapped.forEach((lines, i) => {
        pdf.text(lines, cx + pad, this.y + pad + lineH * 0.78);
        cx += widths[i];
      });
      pdf.setDrawColor(205, 211, 218);
      pdf.setLineWidth(0.15);
      pdf.line(x, this.y + h, x + width, this.y + h);
      this.y += h;
    };
    if (header) drawRow(header, true);
    for (const row of rows) drawRow(row.cells, false, row.severity);
    this.y += 3;
  }

  finish(): Uint8Array {
    const { pdf } = this;
    const pages = pdf.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
      pdf.setPage(p);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.setTextColor(130, 138, 148);
      pdf.text(`Generado con THERMO DJI V2 el ${todayText(this.data.generatedAt)}`, PAGE.margin, PAGE.h - 9);
      pdf.text(`Página ${p} de ${pages}`, PAGE.w - PAGE.margin, PAGE.h - 9, { align: 'right' });
    }
    return new Uint8Array(pdf.output('arraybuffer'));
  }
}

export function reportPdf(data: ReportData): Uint8Array {
  const { settings } = data;
  const r = settings.report;
  const w = new PdfWriter(data);
  w.heading(r.title || 'Informe de inspección termográfica', 18, 2);
  const meta = [r.company, r.site && `Instalación: ${r.site}`, r.inspector && `Inspector: ${r.inspector}`, `Fecha del informe: ${todayText(data.generatedAt)}`, `Imágenes: ${data.images.length}`]
    .filter(Boolean)
    .join('\n');
  w.paragraph(meta);
  if (data.images.length > 1) {
    w.heading('Resumen', 12);
    w.paragraph(`Resultado por imagen: ${findingsText(data)}.`);
    w.table(SUMMARY_HEADER, summaryRows(data), [0.6, 3.4, 1.8, 1.2, 1.5, 1.9]);
  }
  data.images.forEach((img, index) => {
    if (index > 0 || data.images.length > 1) w.newPage();
    w.heading(img.doc.name, 12, 1);
    if (img.visible) {
      const half = (CONTENT_W - 4) / 2;
      const h1 = w.picture(img.annotated, PAGE.margin, half, 78);
      const h2 = w.picture(img.visible, PAGE.margin + half + 4, half, 78);
      w.y += Math.max(h1, h2) + 5;
    } else {
      w.y += w.picture(img.annotated, PAGE.margin, CONTENT_W, 112) + 5;
    }
    const startY = w.y;
    const half = (CONTENT_W - 6) / 2;
    w.table(null, captureRows(img).map((cells) => ({ cells })), [1.3, 2], PAGE.margin, half);
    const leftEnd = w.y;
    w.y = startY;
    w.table(null, paramRows(img, settings.unit).map((cells) => ({ cells })), [1.9, 1], PAGE.margin + half + 6, half);
    w.y = Math.max(leftEnd, w.y);
    if (img.results.length) {
      w.heading('Mediciones', 10.5, 1);
      w.table(MEASUREMENT_HEADER, measurementRows(img, settings.unit), MEASUREMENT_WIDTHS);
      const ref = referenceText(img, settings);
      if (ref) w.paragraph(ref, 7.5, [110, 120, 132]);
    }
    for (const caution of cautionTexts(img, settings.unit)) w.paragraph(caution, 7.5, [110, 120, 132]);
    if (img.doc.notes.trim()) {
      w.heading('Observaciones', 10.5, 1);
      w.paragraph(img.doc.notes.trim());
    }
    if (img.doc.warnings.length) {
      w.paragraph('Nota: las temperaturas de esta imagen son aproximadas (la cámara usa una calibración que Thermo no incluye).', 7.5, [150, 100, 40]);
    }
  });
  return w.finish();
}
