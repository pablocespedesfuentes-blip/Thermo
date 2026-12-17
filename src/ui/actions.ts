import { batch, effect, signal } from '@preact/signals';
import { ThermoError } from '../core/errors';
import { jpegSize, parseSegments } from '../core/jpeg';
import { readMetadata } from '../core/metadata';
import { clampParams, decodeSegments, type ThermalFrame } from '../core/rjpeg';
import { solveEmissivity, type MeasureParams } from '../core/radiometry';
import { autoRange, objectProfile, renderRgba } from '../core/render';
import { buildPaletteLut, paletteById } from '../core/palettes';
import { findHotspots, suggestHotspotThreshold } from '../core/analysis';
import { compareNames, pairKey, pickVisible, type Placement } from '../core/files';
import { shapeIndices, type Shape } from '../core/roi';
import { cleanAnalysis, type SavedAnalysis } from '../export/project';
import { computeTemps } from './compute';
import {
  checked,
  currentDoc,
  currentFrame,
  currentId,
  display,
  failures,
  frame as currentFrameData,
  images,
  loading,
  notify,
  selectedId,
  settings,
  temps,
  visibles,
  type ImageDoc,
  type ImageSummary,
  type LoadFailure,
  type Measurement,
  type Reference,
  type VisibleDoc,
} from './store';

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter++;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

// ---------------------------------------------------------------------------------------------
// Caché de datos crudos (las imágenes decodificadas pesan ~650 KB cada una)

const FRAME_CACHE_SIZE = 8;
const frameCache = new Map<string, ThermalFrame>();

function cacheFrame(id: string, frame: ThermalFrame): void {
  frameCache.delete(id);
  frameCache.set(id, frame);
  while (frameCache.size > FRAME_CACHE_SIZE) frameCache.delete(frameCache.keys().next().value as string);
}

/** Datos crudos de una imagen: desde la caché o releyendo el archivo. */
export async function ensureFrame(doc: ImageDoc): Promise<ThermalFrame> {
  const cached = frameCache.get(doc.id);
  if (cached) {
    cacheFrame(doc.id, cached);
    return cached;
  }
  const bytes = new Uint8Array(await doc.file.arrayBuffer());
  const frame = decodeSegments(parseSegments(bytes));
  cacheFrame(doc.id, frame);
  return frame;
}

/** Mantiene `currentFrame` sincronizado con la imagen seleccionada. */
export function startFrameLoader(): () => void {
  return effect(() => {
    const id = currentId.value;
    if (!id) {
      currentFrame.value = null;
      return;
    }
    if (currentFrame.peek()?.id === id) return;
    const doc = images.peek().find((d) => d.id === id);
    if (!doc) return;
    ensureFrame(doc)
      .then((frame) => {
        if (currentId.peek() === id) currentFrame.value = { id, frame };
      })
      .catch((err) => notify(`No se pudo releer ${doc.name}: ${String(err instanceof Error ? err.message : err)}`, 'error'));
  });
}

// ---------------------------------------------------------------------------------------------
// Resumen y miniatura

/** Resumen de las temperaturas de una imagen. Con el ancho y el alto, la típica se toma del interior del objeto. */
export function summarize(t: Float32Array, width?: number, height?: number): ImageSummary {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    const v = t[i];
    if (v !== v) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    n++;
  }
  const profile = objectProfile(t, width, height);
  if (n === 0 || !profile) return { min: NaN, max: NaN, mean: NaN, objectMedian: NaN, excess: NaN };
  return { min, max, mean: sum / n, objectMedian: profile.median, excess: max - profile.median };
}

function makeThumb(t: Float32Array, width: number, height: number): string | null {
  try {
    const d = display.peek();
    const lut = buildPaletteLut(paletteById(d.paletteId), d.invert);
    const { min, max } = autoRange(t, { mode: 'object' });
    const full = document.createElement('canvas');
    full.width = width;
    full.height = height;
    const ctx = full.getContext('2d')!;
    const data = ctx.createImageData(width, height);
    renderRgba(t, { min, max, lut }, data.data);
    ctx.putImageData(data, 0, 0);
    const small = document.createElement('canvas');
    small.width = 160;
    small.height = Math.round((160 * height) / width);
    const sctx = small.getContext('2d')!;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(full, 0, 0, small.width, small.height);
    return small.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Guardado automático en el navegador

const AUTOSAVE_KEY = 'thermo.analyses.v1';
/** Máximo de imágenes con análisis guardado; al superarlo se descartan las que llevan más tiempo sin cambios. */
const AUTOSAVE_LIMIT = 1500;
type Autosaved = Record<string, SavedAnalysis & { t: number }>;
type AutosaveState = 'ok' | 'full' | 'unavailable';

/**
 * Estado del guardado automático: `full` si no cupo el análisis de todas las imágenes abiertas,
 * `unavailable` si el navegador no deja guardar.
 */
export const autosaveState = signal<AutosaveState>('ok');

const fileKey = (name: string, size: number) => `${name}|${size}`;

/** Lo guardado en el navegador, dejando solo lo que tiene la forma esperada. */
function readAutosaved(): Autosaved {
  const out: Autosaved = {};
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const t = (value as { t?: unknown }).t;
      out[key] = { ...cleanAnalysis(value), t: typeof t === 'number' && Number.isFinite(t) ? t : 0 };
    }
  } catch {
    // sin almacenamiento, o con datos ilegibles: se parte de cero
  }
  return out;
}

function isQuotaError(err: unknown): boolean {
  const e = err as { name?: string; code?: number } | null;
  return !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014);
}

/**
 * Escribe los análisis. Si no caben, descarta primero los de imágenes que no están abiertas, del más
 * antiguo al más nuevo; solo si aun así no alcanza se pierde el de alguna imagen abierta (`full`).
 */
function writeAutosaved(all: Autosaved, open: Set<string>): AutosaveState {
  let state: AutosaveState = 'ok';
  const evict = (count: number) => {
    const keys = Object.keys(all).sort((a, b) => Number(open.has(a)) - Number(open.has(b)) || all[a].t - all[b].t);
    for (const key of keys.slice(0, count)) {
      if (open.has(key)) state = 'full';
      delete all[key];
    }
  };
  const over = Object.keys(all).length - AUTOSAVE_LIMIT;
  if (over > 0) evict(over);
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(all));
      return state;
    } catch (err) {
      const count = Object.keys(all).length;
      if (count === 0 || !isQuotaError(err)) return 'unavailable';
      evict(Math.max(1, Math.ceil(count * 0.2)));
    }
  }
  return 'full';
}

function hasAnalysis(doc: ImageDoc): boolean {
  const p = doc.params;
  const edited = (Object.keys(p) as Array<keyof MeasureParams>).some((k) => Math.abs(p[k] - doc.stored[k]) > 1e-6);
  return doc.measurements.length > 0 || doc.notes.trim() !== '' || edited || doc.reference.type !== 'none' || doc.loadPercent !== null || doc.ignoreBackground !== null || doc.backgroundCutoff !== null || doc.conditionsSet || doc.fusion !== null;
}

export function toSaved(doc: ImageDoc): SavedAnalysis {
  const saved: SavedAnalysis = { params: doc.params, measurements: doc.measurements, reference: doc.reference, notes: doc.notes };
  // Sin elección del usuario no se guarda nada: al volver a abrir, la exclusión del fondo sigue en automático.
  if (doc.ignoreBackground !== null) saved.ignoreBackground = doc.ignoreBackground;
  if (doc.backgroundCutoff !== null) saved.backgroundCutoff = doc.backgroundCutoff;
  if (doc.conditionsSet) saved.conditionsSet = true;
  saved.loadPercent = doc.loadPercent;
  saved.fusion = doc.fusion;
  return saved;
}

/** Guarda en el navegador el análisis de cada imagen abierta, para recuperarlo al volver a abrirla. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = effect(() => {
    const docs = images.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const all = readAutosaved();
      const before = Object.keys(all).length;
      const now = Date.now();
      const open = new Set<string>();
      for (const doc of docs) {
        if (doc.demo) continue;
        const key = fileKey(doc.name, doc.file.size);
        if (!hasAnalysis(doc)) {
          delete all[key];
          continue;
        }
        open.add(key);
        const saved = toSaved(doc);
        const previous = all[key];
        // La fecha solo cambia cuando cambia el análisis: lo que se descarta primero es lo que lleva más tiempo sin tocarse.
        const unchanged = previous !== undefined && JSON.stringify(cleanAnalysis(previous)) === JSON.stringify(cleanAnalysis(saved));
        all[key] = { ...saved, t: unchanged ? previous.t : now };
      }
      if (open.size === 0 && before === 0) return;
      const state = writeAutosaved(all, open);
      if (state === autosaveState.peek()) return;
      autosaveState.value = state;
      if (state === 'full') notify('El guardado automático no alcanza para todas las imágenes abiertas. Usa Exportar → Guardar proyecto para conservar el análisis.', 'error');
      if (state === 'unavailable') notify('Aquí el navegador no permite el guardado automático. Usa Exportar → Guardar proyecto para conservar el análisis.', 'error');
    }, 600);
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}

/** Cantidad de imágenes con análisis guardado en este navegador. */
export function autosavedCount(): number {
  return Object.keys(readAutosaved()).length;
}

export function clearAutosaved(): void {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    // nada que borrar
  }
}

// ---------------------------------------------------------------------------------------------
// Carga de archivos

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function isJpegName(name: string): boolean {
  return /\.jpe?g$/i.test(name);
}

/** Análisis de un proyecto abierto que esperan a que se carguen sus imágenes (por nombre de archivo). */
const pendingAnalyses = new Map<string, SavedAnalysis>();

export function queueAnalyses(entries: Record<string, SavedAnalysis>): number {
  let applied = 0;
  const docs = images.peek();
  const next = docs.map((doc) => {
    const saved = entries[doc.name];
    if (!saved) return doc;
    applied++;
    return applySaved(doc, saved);
  });
  for (const [name, saved] of Object.entries(entries)) {
    if (!docs.some((d) => d.name === name)) pendingAnalyses.set(name, saved);
  }
  if (applied) {
    images.value = next;
    // Los parámetros pueden haber cambiado: la máxima y el exceso del lote se recalculan.
    void refreshSummaries(docs.filter((d) => entries[d.name]).map((d) => d.id));
  }
  return applied;
}

function applySaved(doc: ImageDoc, saved: SavedAnalysis): ImageDoc {
  return {
    ...doc,
    params: saved.params ? clampParams({ ...doc.params, ...saved.params }, doc.limits) : doc.params,
    measurements: Array.isArray(saved.measurements) ? saved.measurements : doc.measurements,
    reference: saved.reference ?? doc.reference,
    notes: typeof saved.notes === 'string' ? saved.notes : doc.notes,
    ignoreBackground: typeof saved.ignoreBackground === 'boolean' ? saved.ignoreBackground : doc.ignoreBackground,
    backgroundCutoff: typeof saved.backgroundCutoff === 'number' ? saved.backgroundCutoff : doc.backgroundCutoff,
    conditionsSet: saved.conditionsSet === true || doc.conditionsSet,
    loadPercent: saved.loadPercent === undefined ? doc.loadPercent : saved.loadPercent,
    fusion: saved.fusion === undefined ? doc.fusion : saved.fusion,
  };
}

export interface AddFilesHooks {
  /** Se llama con el texto de cada archivo .json encontrado (proyectos guardados). */
  onProject?: (text: string, name: string) => void;
  /** Marca las imágenes como de ejemplo y no muestra avisos. */
  demo?: boolean;
}

/** Abre archivos: termografías R-JPEG, fotos visibles que las acompañan y proyectos guardados. */
export async function addFiles(files: File[], hooks: AddFilesHooks = {}): Promise<void> {
  const projects = files.filter((f) => /\.json$/i.test(f.name));
  const candidates = files.filter((f) => isJpegName(f.name)).sort((a, b) => compareNames(a.name, b.name));
  for (const p of projects) hooks.onProject?.(await p.text(), p.name);
  if (candidates.length === 0) {
    if (projects.length === 0 && files.length > 0) {
      notify('Ninguno de los archivos es una imagen JPG. Se abren los R-JPEG originales del dron.', 'error');
    }
    return;
  }

  const known = new Set([...images.peek().map((d) => fileKey(d.name, d.file.size)), ...visibles.peek().map((v) => fileKey(v.name, v.file.size))]);
  const autosaved = hooks.demo ? {} : readAutosaved();
  const clamp = settings.peek().clampLow;
  const newDocs: ImageDoc[] = [];
  const newVisibles: VisibleDoc[] = [];
  const newFailures: LoadFailure[] = [];
  let restored = 0;
  loading.value = { done: 0, total: candidates.length };

  for (let i = 0; i < candidates.length; i++) {
    const file = candidates[i];
    if (!known.has(fileKey(file.name, file.size))) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const segments = parseSegments(bytes);
        try {
          const frame = decodeSegments(segments);
          const id = newId('i');
          cacheFrame(id, frame);
          let doc: ImageDoc = {
            id,
            name: file.name,
            file,
            meta: readMetadata(segments),
            width: frame.width,
            height: frame.height,
            stored: frame.stored,
            limits: frame.limits,
            ambientParam: frame.model.ambientParam,
            warnings: frame.warnings,
            params: { ...frame.stored },
            measurements: [],
            reference: { type: 'none' },
            notes: '',
            ignoreBackground: null,
            backgroundCutoff: null,
            conditionsSet: false,
            loadPercent: null,
            visibleId: null,
            fusion: null,
            summary: null,
            thumb: null,
            demo: hooks.demo === true,
          };
          const saved = pendingAnalyses.get(file.name) ?? autosaved[fileKey(file.name, file.size)];
          if (saved) {
            doc = applySaved(doc, saved);
            if (!pendingAnalyses.delete(file.name)) restored++;
          }
          const t = computeTemps(frame, doc.params, clamp);
          doc.summary = summarize(t, frame.width, frame.height);
          doc.thumb = makeThumb(t, frame.width, frame.height);
          newDocs.push(doc);
        } catch (err) {
          if (err instanceof ThermoError && err.code === 'not-radiometric') {
            const size = jpegSize(segments);
            newVisibles.push({
              id: newId('v'),
              name: file.name,
              file,
              url: URL.createObjectURL(file),
              key: pairKey(file.name),
              width: size?.width ?? 0,
              height: size?.height ?? 0,
              focal35: readMetadata(segments).focalLength35,
            });
          } else {
            throw err;
          }
        }
      } catch (err) {
        newFailures.push({ name: file.name, message: err instanceof Error ? err.message : String(err) });
      }
    }
    loading.value = { done: i + 1, total: candidates.length };
    if (i % 3 === 2) await yieldToUi();
  }

  batch(() => {
    const allVisibles = [...visibles.peek(), ...newVisibles];
    const visibleNames = allVisibles.map((v) => v.name);
    // al abrir imágenes propias, la de ejemplo se retira
    const previous = newDocs.some((d) => !d.demo) ? images.peek().filter((d) => !d.demo) : images.peek();
    if (previous.length !== images.peek().length && currentDoc.peek()?.demo) currentId.value = null;
    const allDocs = [...previous, ...newDocs].map((doc) => {
      if (doc.visibleId) return doc;
      const best = pickVisible(doc.name, visibleNames);
      return best >= 0 ? { ...doc, visibleId: allVisibles[best].id } : doc;
    });
    visibles.value = allVisibles;
    images.value = allDocs;
    if (newFailures.length) failures.value = [...failures.peek(), ...newFailures];
    if (!currentId.peek() && allDocs.length) currentId.value = allDocs[0].id;
    else if (newDocs.length) currentId.value = newDocs[0].id;
    loading.value = null;
  });

  if (hooks.demo) return;
  const paired = images.peek().filter((d) => d.visibleId).length;
  if (newDocs.length === 0 && newFailures.length === 0 && newVisibles.length > 0) {
    notify(
      newVisibles.length === 1
        ? 'La imagen no trae datos térmicos. Se necesita el archivo original de la tarjeta del dron.'
        : `Ninguna de las ${newVisibles.length} imágenes trae datos térmicos. Se necesitan los archivos originales de la tarjeta.`,
      'error',
    );
  } else if (newDocs.length > 0) {
    const parts = [`${newDocs.length} ${newDocs.length === 1 ? 'termografía abierta' : 'termografías abiertas'}`];
    if (newVisibles.length) parts.push(`${newVisibles.length} ${newVisibles.length === 1 ? 'foto visible' : 'fotos visibles'} (${paired} emparejadas)`);
    if (restored) parts.push(`análisis recuperado en ${restored}`);
    if (newFailures.length) parts.push(`${newFailures.length} sin abrir`);
    notify(parts.join(' · '), newFailures.length ? 'error' : 'info');
  } else if (newFailures.length > 0) {
    notify(newFailures.length === 1 ? `${newFailures[0].name}: ${newFailures[0].message}` : `${newFailures.length} archivos no se pudieron abrir.`, 'error');
  }
}

// ---------------------------------------------------------------------------------------------
// Edición con deshacer

interface Snapshot {
  measurements: Measurement[];
  reference: Reference;
}
const history = new Map<string, { past: Snapshot[]; future: Snapshot[] }>();

function patchDoc(id: string, patch: Partial<ImageDoc>): void {
  images.value = images.peek().map((d) => (d.id === id ? { ...d, ...patch } : d));
}

/** Aplica un cambio a las mediciones de una imagen, guardando el estado anterior para poder deshacer. */
function commit(doc: ImageDoc, next: Partial<Snapshot>): void {
  const h = history.get(doc.id) ?? { past: [], future: [] };
  h.past.push({ measurements: doc.measurements, reference: doc.reference });
  if (h.past.length > 100) h.past.shift();
  h.future = [];
  history.set(doc.id, h);
  patchDoc(doc.id, next);
}

export function undo(): void {
  const doc = currentDoc.peek();
  const h = doc && history.get(doc.id);
  if (!doc || !h || h.past.length === 0) return;
  h.future.push({ measurements: doc.measurements, reference: doc.reference });
  patchDoc(doc.id, h.past.pop()!);
  if (!currentDoc.peek()?.measurements.some((m) => m.id === selectedId.peek())) selectedId.value = null;
}

export function redo(): void {
  const doc = currentDoc.peek();
  const h = doc && history.get(doc.id);
  if (!doc || !h || h.future.length === 0) return;
  h.past.push({ measurements: doc.measurements, reference: doc.reference });
  patchDoc(doc.id, h.future.pop()!);
}

const LABEL_PREFIX: Record<Shape['type'], string> = { spot: 'P', line: 'L', rect: 'R', ellipse: 'E', polygon: 'Pol' };

function nextLabel(measurements: Measurement[], type: Shape['type']): string {
  const prefix = LABEL_PREFIX[type];
  let max = 0;
  for (const m of measurements) {
    const match = m.label.match(new RegExp(`^${prefix}(\\d+)$`));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${max + 1}`;
}

export function addMeasurement(shape: Shape, select = true): string | null {
  const doc = currentDoc.peek();
  if (!doc) return null;
  const m: Measurement = { id: newId('m'), label: nextLabel(doc.measurements, shape.type), shape };
  commit(doc, { measurements: [...doc.measurements, m] });
  if (select) selectedId.value = m.id;
  return m.id;
}

/**
 * Modifica una medición. Con `transient` (mientras se arrastra) no se guarda un paso de deshacer por
 * cada movimiento: el llamador registra el estado inicial con `beginDrag`.
 */
export function updateMeasurement(id: string, patch: Partial<Measurement>, transient = false): void {
  const doc = currentDoc.peek();
  if (!doc) return;
  const measurements = doc.measurements.map((m) => (m.id === id ? { ...m, ...patch } : m));
  if (transient) patchDoc(doc.id, { measurements });
  else commit(doc, { measurements });
}

/** Guarda el estado actual como paso de deshacer antes de un arrastre. */
export function beginDrag(): void {
  const doc = currentDoc.peek();
  if (doc) commit(doc, {});
}

export function removeMeasurement(id: string): void {
  const doc = currentDoc.peek();
  if (!doc) return;
  const reference: Reference = doc.reference.type === 'measurement' && doc.reference.id === id ? { type: 'none' } : doc.reference;
  commit(doc, { measurements: doc.measurements.filter((m) => m.id !== id), reference });
  if (selectedId.peek() === id) selectedId.value = null;
}

export function clearMeasurements(): void {
  const doc = currentDoc.peek();
  if (!doc || doc.measurements.length === 0) return;
  commit(doc, { measurements: [], reference: doc.reference.type === 'measurement' ? { type: 'none' } : doc.reference });
  selectedId.value = null;
}

export function setReference(reference: Reference): void {
  const doc = currentDoc.peek();
  if (doc) commit(doc, { reference });
}

/** Agrega puntos sobre las zonas más calientes de unas temperaturas, sin duplicar los que ya existen. */
function withHotspots(existing: Measurement[], t: Float32Array, width: number, height: number, maxCount: number): Measurement[] {
  const spots = findHotspots(t, width, height, { threshold: suggestHotspotThreshold(t), minArea: 2, maxCount });
  let measurements = existing;
  for (const s of spots) {
    const exists = measurements.some((m) => m.shape.type === 'spot' && Math.hypot(m.shape.x - (s.x + 0.5), m.shape.y - (s.y + 0.5)) < 3);
    if (exists) continue;
    measurements = [...measurements, { id: newId('m'), label: nextLabel(measurements, 'spot'), shape: { type: 'spot', x: s.x + 0.5, y: s.y + 0.5, radius: 0 } }];
  }
  return measurements;
}

/** Marca las zonas más calientes de la imagen actual con puntos de medición. */
export function detectHotspots(maxCount = 5): number {
  const doc = currentDoc.peek();
  const t = temps.peek();
  if (!doc || !t) return 0;
  const measurements = withHotspots(doc.measurements, t, doc.width, doc.height, maxCount);
  const added = measurements.length - doc.measurements.length;
  if (added > 0) commit(doc, { measurements });
  return added;
}

/**
 * Marca las zonas más calientes en todas las imágenes que todavía no tienen mediciones.
 * @returns cuántas imágenes se revisaron y en cuántas se marcó algo
 */
export async function detectHotspotsAll(maxCount = 3): Promise<{ examined: number; touched: number }> {
  const targets = images.peek().filter((d) => d.measurements.length === 0 && !d.demo);
  let examined = 0;
  let touched = 0;
  for (let i = 0; i < targets.length; i++) {
    loading.value = { done: i, total: targets.length, label: 'Buscando zonas calientes' };
    try {
      const frame = await ensureFrame(targets[i]);
      // La imagen puede haber cambiado mientras se revisaban las anteriores: si ya tiene mediciones, no se toca.
      const doc = images.peek().find((d) => d.id === targets[i].id);
      if (doc && doc.measurements.length === 0) {
        examined++;
        const measurements = withHotspots([], computeTemps(frame, doc.params, settings.peek().clampLow), doc.width, doc.height, maxCount);
        if (measurements.length) {
          commit(doc, { measurements });
          touched++;
        }
      }
    } catch {
      // una imagen que ya no se puede leer no detiene el resto
    }
    await yieldToUi();
  }
  loading.value = null;
  return { examined, touched };
}

/**
 * Calcula la emisividad con que una medición marcaría una temperatura conocida y se la asigna.
 * Ajusta el valor que la medición muestra: el promedio del bloque de un punto, o el píxel más caliente
 * de una línea o un área.
 * @param hottest píxel más caliente de la línea o área (no se usa en los puntos)
 * @returns la emisividad encontrada, o null si ninguna entre 0,10 y 1,00 sirve
 */
export function calibrateEmissivity(measurementId: string, knownCelsius: number, hottest: { x: number; y: number }): number | null {
  const doc = currentDoc.peek();
  const frame = currentFrameData.peek();
  const m = doc?.measurements.find((item) => item.id === measurementId);
  if (!doc || !frame || !m) return null;
  let indices: number[];
  if (m.shape.type === 'spot') indices = shapeIndices(m.shape, doc.width, doc.height);
  else {
    const x = Math.min(doc.width - 1, Math.max(0, Math.floor(hottest.x)));
    const y = Math.min(doc.height - 1, Math.max(0, Math.floor(hottest.y)));
    indices = [y * doc.width + x];
  }
  const solved = solveEmissivity(
    frame.model,
    doc.params,
    indices.map((i) => frame.raw[i] >> 2),
    knownCelsius,
  );
  if (solved === null) return null;
  const emissivity = Math.round(Math.min(1, Math.max(doc.limits.emissivity[0], solved)) * 1000) / 1000;
  updateMeasurement(measurementId, { emissivity });
  return emissivity;
}

// ---------------------------------------------------------------------------------------------
// Parámetros, notas, navegación

export function setParams(id: string, patch: Partial<MeasureParams>): void {
  const doc = images.peek().find((d) => d.id === id);
  if (!doc) return;
  const params = clampParams({ ...doc.params, ...patch }, doc.limits);
  patchDoc(id, { params, conditionsSet: true });
  void refreshSummary(id);
}

export function resetParams(id: string): void {
  const doc = images.peek().find((d) => d.id === id);
  if (!doc) return;
  patchDoc(id, { params: { ...doc.stored }, conditionsSet: false });
  void refreshSummary(id);
}

/** Recalcula el resumen de una imagen con sus parámetros actuales. */
export async function refreshSummary(id: string): Promise<void> {
  const doc = images.peek().find((d) => d.id === id);
  if (!doc) return;
  try {
    const frame = await ensureFrame(doc);
    const latest = images.peek().find((d) => d.id === id);
    if (!latest) return;
    patchDoc(id, { summary: summarize(computeTemps(frame, latest.params, settings.peek().clampLow), frame.width, frame.height) });
  } catch {
    // el archivo ya no se puede leer: se conserva el resumen anterior
  }
}

/** Recalcula el resumen de varias imágenes (todas, si no se indica cuáles), sin bloquear la interfaz. */
export async function refreshSummaries(ids?: string[]): Promise<void> {
  const list = ids ?? images.peek().map((d) => d.id);
  for (const id of list) {
    await refreshSummary(id);
    await yieldToUi();
  }
}

/**
 * Fija parámetros de medición en varias imágenes a la vez: los de la imagen actual, o las condiciones de
 * la inspección. Lo que no viene en `params` queda como estaba en cada imagen.
 */
export async function applyParamsTo(ids: string[], params: Partial<MeasureParams>): Promise<void> {
  const target = new Set(ids);
  images.value = images.peek().map((d) => (target.has(d.id) ? { ...d, params: clampParams({ ...d.params, ...params }, d.limits), conditionsSet: true } : d));
  await refreshSummaries(ids);
}

/** Devuelve varias imágenes a los parámetros que guardó la cámara. */
export async function restoreCameraParams(ids: string[]): Promise<void> {
  const target = new Set(ids);
  images.value = images.peek().map((d) => (target.has(d.id) ? { ...d, params: { ...d.stored }, conditionsSet: false } : d));
  await refreshSummaries(ids);
}

export function setNotes(id: string, notes: string): void {
  patchDoc(id, { notes });
}

export function setVisible(id: string, visibleId: string | null): void {
  patchDoc(id, { visibleId, fusion: null });
}

/** Fija la temperatura bajo la cual un píxel es fondo; null vuelve al umbral automático. */
export function setBackgroundCutoff(id: string, backgroundCutoff: number | null): void {
  patchDoc(id, { backgroundCutoff });
}

/** Fija si las áreas de una imagen dejan fuera el fondo (deja de decidirse sola). */
export function setIgnoreBackground(id: string, ignoreBackground: boolean): void {
  patchDoc(id, { ignoreBackground });
}

export function setLoadPercent(id: string, loadPercent: number | null): void {
  patchDoc(id, { loadPercent });
}

export function setFusion(id: string, fusion: Placement | null): void {
  patchDoc(id, { fusion });
}

export function go(offset: number): void {
  const list = images.peek();
  if (list.length === 0) return;
  const index = list.findIndex((d) => d.id === currentId.peek());
  const next = list[Math.min(list.length - 1, Math.max(0, index + offset))];
  if (next && next.id !== currentId.peek()) openImage(next.id);
}

export function openImage(id: string): void {
  batch(() => {
    currentId.value = id;
    selectedId.value = null;
  });
}

export function removeImages(ids: string[]): void {
  const remaining = images.peek().filter((d) => !ids.includes(d.id));
  for (const id of ids) {
    frameCache.delete(id);
    history.delete(id);
  }
  batch(() => {
    images.value = remaining;
    checked.value = new Set([...checked.peek()].filter((id) => !ids.includes(id)));
    if (currentId.peek() && ids.includes(currentId.peek()!)) {
      currentId.value = remaining[0]?.id ?? null;
      selectedId.value = null;
    }
  });
}

/** Abre la imagen de ejemplo con unas mediciones ya hechas, para mostrar el flujo de trabajo. */
export async function loadDemo(): Promise<void> {
  const { buildDemoFile, DEMO_POINTS, DEMO_NAME } = await import('./demo');
  await addFiles([buildDemoFile()], { demo: true });
  const doc = images.peek().find((d) => d.demo && d.name === DEMO_NAME);
  if (!doc) return;
  const hot: Measurement = { id: newId('m'), label: 'P1', shape: { type: 'spot', ...DEMO_POINTS.hotClamp, radius: 1 }, note: 'Grampa lado derecho' };
  const normal: Measurement = { id: newId('m'), label: 'P2', shape: { type: 'spot', ...DEMO_POINTS.normalClamp, radius: 1 }, note: 'Grampa lado izquierdo (referencia)' };
  const area: Measurement = { id: newId('m'), label: 'R1', shape: { type: 'rect', ...DEMO_POINTS.insulators }, emissivity: 0.92, note: 'Cadena de aisladores' };
  patchDoc(doc.id, {
    meta: { make: 'Ejemplo', model: 'Escena sintética', focalLength: 9.1, dji: {} },
    measurements: [hot, normal, area],
    reference: { type: 'measurement', id: normal.id },
    notes: 'Imagen de ejemplo generada por la aplicación. No corresponde a una inspección real.',
  });
  selectedId.value = hot.id;
}
