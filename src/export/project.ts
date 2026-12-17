import type { MeasureParams } from '../core/radiometry';
import type { Placement } from '../core/files';
import type { Point, Shape } from '../core/roi';
import type { Measurement, Reference } from '../ui/store';

/** Análisis guardado de una imagen (se asocia por nombre de archivo). */
export interface SavedAnalysis {
  params?: MeasureParams;
  measurements?: Measurement[];
  reference?: Reference;
  notes?: string;
  /** Las áreas no cuentan el fondo frío. Sin indicación, se decide sola: solo si la imagen tiene cielo. */
  ignoreBackground?: boolean;
  /** Temperatura bajo la cual un píxel es fondo, si el usuario fijó la suya (°C). */
  backgroundCutoff?: number;
  /** El usuario ya fijó o confirmó los parámetros de medición de la imagen. */
  conditionsSet?: boolean;
  /** Carga del circuito durante la inspección (% de la nominal). */
  loadPercent?: number | null;
  /** Ubicación de la foto visible sobre la termografía. */
  fusion?: Placement | null;
}

/**
 * Proyecto de Thermo: el análisis de un conjunto de imágenes, sin las imágenes.
 * Las originales no se modifican nunca; al abrir el proyecto junto con ellas se recupera todo.
 */
export interface ProjectFile {
  app: 'thermo';
  version: number;
  savedAt: string;
  images: Record<string, SavedAnalysis>;
}

/** Versión 2: la exclusión del fondo en las áreas se guarda por imagen (en la 1 no existía). */
export const PROJECT_VERSION = 2;

export function serializeProject(project: ProjectFile): string {
  return JSON.stringify(project, null, 1);
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function cleanPoint(v: unknown): Point | null {
  const p = v as Point;
  return p && num(p.x) && num(p.y) ? { x: p.x, y: p.y } : null;
}

function cleanShape(v: unknown): Shape | null {
  const s = v as Record<string, unknown>;
  if (!s || typeof s !== 'object') return null;
  switch (s.type) {
    case 'spot':
      return num(s.x) && num(s.y) ? { type: 'spot', x: s.x, y: s.y, radius: num(s.radius) ? s.radius : 0 } : null;
    case 'line':
      return num(s.x1) && num(s.y1) && num(s.x2) && num(s.y2) ? { type: 'line', x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 } : null;
    case 'rect':
      return num(s.x) && num(s.y) && num(s.w) && num(s.h) ? { type: 'rect', x: s.x, y: s.y, w: s.w, h: s.h } : null;
    case 'ellipse':
      return num(s.cx) && num(s.cy) && num(s.rx) && num(s.ry) ? { type: 'ellipse', cx: s.cx, cy: s.cy, rx: s.rx, ry: s.ry } : null;
    case 'polygon': {
      if (!Array.isArray(s.points)) return null;
      const points = s.points.map(cleanPoint);
      return points.length >= 3 && points.every((p) => p !== null) ? { type: 'polygon', points: points as Point[] } : null;
    }
    default:
      return null;
  }
}

function cleanMeasurement(v: unknown): Measurement | null {
  const m = v as Record<string, unknown>;
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.label !== 'string') return null;
  const shape = cleanShape(m.shape);
  if (!shape) return null;
  const out: Measurement = { id: m.id, label: m.label, shape };
  if (num(m.emissivity)) out.emissivity = m.emissivity;
  if (typeof m.note === 'string') out.note = m.note;
  if (m.group === null || m.group === 'A' || m.group === 'B' || m.group === 'C') out.group = m.group;
  return out;
}

function cleanReference(v: unknown): Reference | undefined {
  const r = v as Record<string, unknown>;
  if (!r || typeof r !== 'object') return undefined;
  if (r.type === 'none' || r.type === 'ambient' || r.type === 'coolest') return { type: r.type };
  if (r.type === 'measurement' && typeof r.id === 'string') return { type: 'measurement', id: r.id };
  if (r.type === 'manual' && num(r.value)) return { type: 'manual', value: r.value };
  return undefined;
}

function cleanParams(v: unknown): MeasureParams | undefined {
  const p = v as Record<string, unknown>;
  if (!p || typeof p !== 'object') return undefined;
  if (!(num(p.emissivity) && num(p.distance) && num(p.humidity) && num(p.reflected))) return undefined;
  return {
    emissivity: p.emissivity,
    distance: p.distance,
    humidity: p.humidity,
    reflected: p.reflected,
    ambient: num(p.ambient) ? p.ambient : p.reflected,
  };
}

/** Deja de un análisis guardado solo lo que tiene la forma esperada; lo demás se descarta. */
export function cleanAnalysis(value: unknown): SavedAnalysis {
  const saved: SavedAnalysis = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return saved;
  const entry = value as Record<string, unknown>;
  const params = cleanParams(entry.params);
  if (params) saved.params = params;
  if (Array.isArray(entry.measurements)) {
    saved.measurements = entry.measurements.map(cleanMeasurement).filter((m): m is Measurement => m !== null);
  }
  const reference = cleanReference(entry.reference);
  if (reference) saved.reference = reference;
  if (typeof entry.notes === 'string') saved.notes = entry.notes;
  if (typeof entry.ignoreBackground === 'boolean') saved.ignoreBackground = entry.ignoreBackground;
  if (num(entry.backgroundCutoff)) saved.backgroundCutoff = entry.backgroundCutoff;
  if (entry.conditionsSet === true) saved.conditionsSet = true;
  if (entry.loadPercent === null || (num(entry.loadPercent) && entry.loadPercent > 0)) saved.loadPercent = entry.loadPercent as number | null;
  const f = entry.fusion as Record<string, unknown> | null | undefined;
  if (f === null) saved.fusion = null;
  else if (f && num(f.dx) && num(f.dy) && num(f.scale) && f.scale > 0) saved.fusion = { dx: f.dx, dy: f.dy, scale: f.scale };
  return saved;
}

/** Lee un proyecto guardado. Lanza un error con un mensaje para el usuario si el archivo no sirve. */
export function parseProject(text: string): ProjectFile {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error('El archivo no es un proyecto de Thermo.');
  }
  if (!raw || raw.app !== 'thermo' || typeof raw.images !== 'object' || raw.images === null) {
    throw new Error('El archivo no es un proyecto de Thermo.');
  }
  if (!num(raw.version) || raw.version > PROJECT_VERSION) {
    throw new Error('El proyecto fue guardado con una versión más nueva de Thermo que esta no sabe leer.');
  }
  const images: Record<string, SavedAnalysis> = {};
  for (const [name, value] of Object.entries(raw.images as Record<string, unknown>)) {
    const saved = cleanAnalysis(value);
    // La versión 1 medía las áreas con el fondo incluido: se mantiene, para que sus números no cambien.
    if (raw.version < 2 && saved.ignoreBackground === undefined) saved.ignoreBackground = false;
    images[name] = saved;
  }
  return { app: 'thermo', version: PROJECT_VERSION, savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : '', images };
}
