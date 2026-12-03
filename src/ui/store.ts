import { computed, signal } from '@preact/signals';
import type { ImageMetadata } from '../core/metadata';
import type { MeasureParams } from '../core/radiometry';
import type { FrameWarning, ParamLimits, ThermalFrame } from '../core/rjpeg';
import { temperaturesFor } from '../core/rjpeg';
import type { Shape, ShapeType } from '../core/roi';
import type { TempUnit } from '../core/units';
import type { Isotherm } from '../core/render';
import { buildPaletteLut, paletteById } from '../core/palettes';
import { computeDeltas, computeResults, emissivityCache, rangeFor, type DeltaResult, type MeasurementResult } from './compute';

/** Una medición dibujada sobre una imagen. */
export interface Measurement {
  id: string;
  /** Etiqueta visible: P1, L1, R1, E1, Pol1... */
  label: string;
  shape: Shape;
  /** Emisividad propia de esta medición; si falta se usa la de la imagen. */
  emissivity?: number;
  note?: string;
}

/** Contra qué se calcula la diferencia de temperatura (ΔT). */
export type Reference =
  | { type: 'none' }
  | { type: 'measurement'; id: string }
  /** La temperatura del aire o reflejada ingresada en los parámetros. */
  | { type: 'ambient' }
  | { type: 'manual'; value: number };

/** Resumen de temperaturas de una imagen completa. */
export interface ImageSummary {
  min: number;
  max: number;
  mean: number;
  /** Temperatura típica del objeto (mediana, sin contar un fondo frío como el cielo). */
  objectMedian: number;
}

/** Una termografía cargada, con su análisis. */
export interface ImageDoc {
  id: string;
  name: string;
  file: File;
  meta: ImageMetadata;
  width: number;
  height: number;
  /** Parámetros con que la cámara guardó la imagen. */
  stored: MeasureParams;
  limits: ParamLimits;
  /** true si la cámara tiene temperatura del aire separada de la reflejada. */
  ambientParam: boolean;
  warnings: FrameWarning[];
  /** Parámetros en uso. */
  params: MeasureParams;
  measurements: Measurement[];
  reference: Reference;
  notes: string;
  /** Foto visible asociada. */
  visibleId: string | null;
  summary: ImageSummary | null;
  /** Miniatura (data URL). */
  thumb: string | null;
  /** true en la imagen de ejemplo que trae Thermo. */
  demo?: boolean;
}

/** Foto visible (no radiométrica) que acompaña a una termografía. */
export interface VisibleDoc {
  id: string;
  name: string;
  file: File;
  url: string;
  /** Clave de emparejamiento por nombre, si el nombre la trae. */
  key: string | null;
}

/** Archivo que no se pudo abrir, con el motivo. */
export interface LoadFailure {
  name: string;
  message: string;
}

export type Tool = 'select' | ShapeType;
export type RangeMode = 'object' | 'percentile' | 'full' | 'manual';

export interface DisplaySettings {
  paletteId: string;
  invert: boolean;
  rangeMode: RangeMode;
  manualMin: number;
  manualMax: number;
  isothermOn: boolean;
  isotherm: Isotherm;
  /** Suavizar al ampliar (interpolación) en vez de mostrar los píxeles. */
  smooth: boolean;
  /** Mostrar etiquetas y marcadores sobre la imagen. */
  showLabels: boolean;
  showExtremes: boolean;
}

export interface ReportSettings {
  title: string;
  company: string;
  site: string;
  inspector: string;
  /** Logo como data URL (PNG o JPEG). */
  logo: string | null;
}

export interface AppSettings {
  unit: TempUnit;
  /** Tamaño de píxel del sensor térmico, en µm. */
  pixelPitch: number;
  criterionSimilar: string;
  criterionAmbient: string;
  report: ReportSettings;
}

const SETTINGS_KEY = 'thermo.settings.v1';
const DISPLAY_KEY = 'thermo.display.v1';

const DEFAULT_DISPLAY: DisplaySettings = {
  paletteId: 'iron',
  invert: false,
  rangeMode: 'object',
  manualMin: 0,
  manualMax: 50,
  isothermOn: false,
  isotherm: { mode: 'above', low: 30, high: 40, style: 'gray-rest', color: [255, 40, 40] },
  smooth: false,
  showLabels: true,
  showExtremes: true,
};

const DEFAULT_SETTINGS: AppSettings = {
  unit: 'C',
  pixelPitch: 12,
  criterionSimilar: 'neta-similar',
  criterionAmbient: 'neta-ambient',
  report: { title: 'Informe de inspección termográfica', company: '', site: '', inspector: '', logo: null },
};

function load<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<T>;
    return { ...fallback, ...parsed };
  } catch {
    return fallback;
  }
}

export function persist(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // sin almacenamiento disponible: la preferencia vale solo para esta sesión
  }
}

// ---------------------------------------------------------------------------------------------
// Estado

export const images = signal<ImageDoc[]>([]);
export const visibles = signal<VisibleDoc[]>([]);
export const failures = signal<LoadFailure[]>([]);
export const currentId = signal<string | null>(null);
export const selectedId = signal<string | null>(null);
export const tool = signal<Tool>('select');
export const view = signal<'analysis' | 'library'>('analysis');
/** 'thermal': solo la termografía; 'split': termografía y foto visible lado a lado. */
export const compare = signal<'thermal' | 'split'>('thermal');
export const display = signal<DisplaySettings>(load(DISPLAY_KEY, DEFAULT_DISPLAY));
export const settings = signal<AppSettings>({
  ...load(SETTINGS_KEY, DEFAULT_SETTINGS),
  report: { ...DEFAULT_SETTINGS.report, ...load(SETTINGS_KEY, DEFAULT_SETTINGS).report },
});
/** Datos crudos de la imagen actual (se cargan de forma asíncrona al cambiar de imagen). */
export const currentFrame = signal<{ id: string; frame: ThermalFrame } | null>(null);
/** Progreso de carga de archivos. */
export const loading = signal<{ done: number; total: number } | null>(null);
/** Temperatura bajo el cursor. */
export const hover = signal<{ x: number; y: number; temp: number } | null>(null);
export const dialog = signal<null | 'report' | 'settings' | 'about' | 'materials' | 'failures'>(null);
/** Pestaña activa del panel lateral. */
export const panelTab = signal<'measure' | 'image' | 'data'>('measure');
export const toast = signal<{ text: string; kind: 'info' | 'error' } | null>(null);
/** Imágenes marcadas en la vista de lote. */
export const checked = signal<Set<string>>(new Set());

export function updateDisplay(patch: Partial<DisplaySettings>): void {
  display.value = { ...display.value, ...patch };
  persist(DISPLAY_KEY, display.value);
}

export function updateSettings(patch: Partial<AppSettings>): void {
  settings.value = { ...settings.value, ...patch };
  persist(SETTINGS_KEY, settings.value);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function notify(text: string, kind: 'info' | 'error' = 'info'): void {
  toast.value = { text, kind };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), kind === 'error' ? 7000 : 3500);
}

// ---------------------------------------------------------------------------------------------
// Valores derivados

export const currentDoc = computed<ImageDoc | null>(() => images.value.find((d) => d.id === currentId.value) ?? null);

/** Datos crudos de la imagen actual, solo cuando ya corresponden a ella. */
export const frame = computed<ThermalFrame | null>(() => {
  const loaded = currentFrame.value;
  return loaded && loaded.id === currentId.value ? loaded.frame : null;
});

function paramsKey(p: MeasureParams): string {
  return `${p.emissivity}|${p.distance}|${p.humidity}|${p.reflected}|${p.ambient}`;
}

/** Parámetros de la imagen actual, como valor estable mientras no cambien. */
const currentParams = computed<MeasureParams | null>(() => currentDoc.value?.params ?? null);
/** Cambia solo cuando cambian los valores: así la imagen no se recalcula al editar mediciones o notas. */
const currentParamsKey = computed(() => (currentParams.value ? paramsKey(currentParams.value) : ''));

/** Temperaturas (°C) de todos los píxeles de la imagen actual con sus parámetros. */
export const temps = computed<Float32Array | null>(() => {
  const f = frame.value;
  if (currentParamsKey.value === '') return null;
  const p = currentParams.peek();
  if (!f || !p) return null;
  return temperaturesFor(f, p);
});

/** Temperaturas con otra emisividad para la imagen actual (mediciones con emisividad propia). */
const withEmissivity = computed<((e: number) => Float32Array) | null>(() => {
  const f = frame.value;
  if (currentParamsKey.value === '' || !f) return null;
  return emissivityCache(f, currentParams.peek()!);
});

/** Escala de color en uso (°C). */
export const range = computed<{ min: number; max: number }>(() => rangeFor(temps.value, display.value));

export const paletteLut = computed(() => buildPaletteLut(paletteById(display.value.paletteId), display.value.invert));

export const results = computed<MeasurementResult[]>(() => {
  const doc = currentDoc.value;
  const base = temps.value;
  const cache = withEmissivity.value;
  if (!doc || !base || !cache) return [];
  return computeResults(doc, base, cache);
});

/** ΔT y severidad de cada medición respecto de la referencia de la imagen actual. */
export const deltas = computed<Map<string, DeltaResult>>(() => {
  const doc = currentDoc.value;
  return doc ? computeDeltas(doc, results.value, settings.value) : new Map();
});

/** Foto visible asociada a la imagen actual. */
export const currentVisible = computed<VisibleDoc | null>(() => {
  const doc = currentDoc.value;
  return doc?.visibleId ? (visibles.value.find((v) => v.id === doc.visibleId) ?? null) : null;
});
