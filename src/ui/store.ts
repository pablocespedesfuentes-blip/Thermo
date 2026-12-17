import { computed, signal } from '@preact/signals';
import type { CustomCriterion } from '../core/analysis';
import type { Placement } from '../core/files';
import type { ImageMetadata } from '../core/metadata';
import type { MeasureParams } from '../core/radiometry';
import type { FrameWarning, ParamLimits, ThermalFrame } from '../core/rjpeg';
import type { Shape, ShapeType } from '../core/roi';
import type { TempUnit } from '../core/units';
import { objectProfile, type Isotherm, type ObjectProfile } from '../core/render';
import { buildPaletteLut, paletteById } from '../core/palettes';
import type { PixelIssue, ReadingSensitivity } from '../core/uncertainty';
import {
  computeDeltas,
  computeIssues,
  computeResults,
  computeSensitivities,
  computeTemps,
  emissivityCache,
  excludesBackground,
  maskFor,
  rangeFor,
  referenceIds,
  type DeltaResult,
  type MeasurementResult,
} from './compute';

/** Una medición dibujada sobre una imagen. */
export interface Measurement {
  id: string;
  /** Etiqueta visible: P1, L1, R1, E1, Pol1... */
  label: string;
  shape: Shape;
  /** Emisividad propia de esta medición; si falta se usa la de la imagen. */
  emissivity?: number;
  note?: string;
  /**
   * Grupo de componentes similares al que pertenece, para compararlos entre sí (las tres fases de una
   * misma pieza). Sin valor = grupo A. null = queda fuera de la comparación.
   */
  group?: Group | null;
}

/** Grupos de comparación entre componentes similares. */
export type Group = 'A' | 'B' | 'C';
export const GROUPS: Group[] = ['A', 'B', 'C'];

/** Contra qué se calcula la diferencia de temperatura (ΔT). */
export type Reference =
  | { type: 'none' }
  | { type: 'measurement'; id: string }
  /** Cada medición contra la más fría de su grupo: la comparación entre fases. */
  | { type: 'coolest' }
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
  /** Cuánto supera el punto más caliente a la temperatura típica del objeto: sirve para cribar un lote. */
  excess: number;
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
  /** Las líneas y áreas no cuentan el fondo frío. null = automático: solo si la imagen tiene cielo. */
  ignoreBackground: boolean | null;
  /** Temperatura bajo la cual un píxel es fondo (°C). null = el umbral que encuentra el programa. */
  backgroundCutoff: number | null;
  /** El usuario ya fijó o confirmó los parámetros de medición (aunque coincidan con los de fábrica). */
  conditionsSet: boolean;
  /** Carga del circuito durante la inspección, en % de la nominal; null si no se informó. */
  loadPercent: number | null;
  /** Foto visible asociada. */
  visibleId: string | null;
  /** Ubicación de la foto visible sobre la termografía, si se ajustó a mano. */
  fusion: Placement | null;
  summary: ImageSummary | null;
  /** Miniatura (data URL). */
  thumb: string | null;
  /** true en la imagen de ejemplo que trae la aplicación. */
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
  width: number;
  height: number;
  /** Distancia focal equivalente en 35 mm, si el archivo la trae. */
  focal35?: number;
}

/** Archivo que no se pudo abrir, con el motivo. */
export interface LoadFailure {
  name: string;
  message: string;
}

export type Tool = 'select' | ShapeType;
export type RangeMode = 'object' | 'percentile' | 'full' | 'manual';
/** 'thermal': solo la termografía · 'split': foto visible al lado · 'fusion': termografía sobre la foto. */
export type CompareMode = 'thermal' | 'split' | 'fusion';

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
  /** Fusión: opacidad de la termografía sobre la foto (0–1). */
  fusionOpacity: number;
  /** Fusión: mostrar la termografía solo donde supera una parte de la escala. */
  fusionHotOnly: boolean;
  /** Fusión «solo lo caliente»: fracción de la escala desde la que se muestra (0–1). */
  fusionHotFrom: number;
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
  /** Criterio de severidad definido por el usuario. */
  customCriterion: CustomCriterion | null;
  /** Exponente de la corrección por carga (1,6 a 2). */
  loadExponent: number;
  /** Recortar las temperaturas bajo −20 °C, como hace el SDK reciente de DJI. */
  clampLow: boolean;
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
  fusionOpacity: 0.65,
  fusionHotOnly: false,
  fusionHotFrom: 0.5,
};

const DEFAULT_SETTINGS: AppSettings = {
  unit: 'C',
  pixelPitch: 12,
  criterionSimilar: 'neta-similar',
  criterionAmbient: 'neta-ambient',
  customCriterion: null,
  loadExponent: 2,
  clampLow: false,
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
export const compare = signal<CompareMode>('thermal');
/** En la vista de fusión: arrastrar y la rueda mueven y escalan la foto en vez de la imagen. */
export const aligning = signal(false);
export const display = signal<DisplaySettings>(load(DISPLAY_KEY, DEFAULT_DISPLAY));
const loadedSettings = load(SETTINGS_KEY, DEFAULT_SETTINGS);
export const settings = signal<AppSettings>({ ...loadedSettings, report: { ...DEFAULT_SETTINGS.report, ...loadedSettings.report } });
/** Datos crudos de la imagen actual (se cargan de forma asíncrona al cambiar de imagen). */
export const currentFrame = signal<{ id: string; frame: ThermalFrame } | null>(null);
/** Progreso de carga de archivos o de un trabajo sobre el lote. */
export const loading = signal<{ done: number; total: number; label?: string } | null>(null);
/** Temperatura bajo el cursor. */
export const hover = signal<{ x: number; y: number; temp: number } | null>(null);
export const dialog = signal<null | 'report' | 'settings' | 'about' | 'materials' | 'failures' | 'conditions'>(null);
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

const currentParams = computed<MeasureParams | null>(() => currentDoc.value?.params ?? null);
/** Cambia solo cuando cambian los valores: así la imagen no se recalcula al editar mediciones o notas. */
const currentParamsKey = computed(() => (currentParams.value ? paramsKey(currentParams.value) : ''));
const clampLow = computed(() => settings.value.clampLow);

/** Temperaturas (°C) de todos los píxeles de la imagen actual con sus parámetros. */
export const temps = computed<Float32Array | null>(() => {
  const f = frame.value;
  if (currentParamsKey.value === '') return null;
  const p = currentParams.peek();
  if (!f || !p) return null;
  return computeTemps(f, p, clampLow.value);
});

/** Temperaturas con otra emisividad para la imagen actual (mediciones con emisividad propia). */
const withEmissivity = computed<((e: number) => Float32Array) | null>(() => {
  const f = frame.value;
  if (currentParamsKey.value === '' || !f) return null;
  return emissivityCache(f, currentParams.peek()!, clampLow.value);
});

/** Separación entre objeto y fondo de la imagen actual. */
export const profile = computed<ObjectProfile | null>(() => {
  const t = temps.value;
  const f = frame.value;
  return t && f ? objectProfile(t, f.width, f.height) : t ? objectProfile(t) : null;
});

/** Escala de color en uso (°C). */
export const range = computed<{ min: number; max: number }>(() => rangeFor(temps.value, display.value));

export const paletteLut = computed(() => buildPaletteLut(paletteById(display.value.paletteId), display.value.invert));

const ignoreBackground = computed(() => currentDoc.value?.ignoreBackground ?? null);
const manualCutoff = computed(() => currentDoc.value?.backgroundCutoff ?? null);
const measurementList = computed(() => currentDoc.value?.measurements ?? null);

export const results = computed<MeasurementResult[]>(() => {
  const base = temps.value;
  const cache = withEmissivity.value;
  const list = measurementList.value;
  const doc = currentDoc.peek();
  if (!doc || !base || !cache || !list) return [];
  const p = profile.value;
  const mask = p && excludesBackground({ ignoreBackground: ignoreBackground.value }, p) ? maskFor(base, doc.width, doc.height, manualCutoff.value ?? p.cutoff) : null;
  return computeResults(doc, base, cache, mask);
});

/** ΔT y severidad de cada medición respecto de la referencia de la imagen actual. */
export const deltas = computed<Map<string, DeltaResult>>(() => {
  const doc = currentDoc.value;
  return doc ? computeDeltas(doc, results.value, settings.value) : new Map();
});

/** Mediciones que hacen de referencia en la imagen actual: la elegida, o la más fría de cada grupo. */
export const refIds = computed<Set<string>>(() => {
  const doc = currentDoc.value;
  return doc ? referenceIds(doc, results.value) : new Set();
});

/** Rango de cada lectura de la imagen actual si sus parámetros están algo errados. */
export const sensitivities = computed<Map<string, ReadingSensitivity>>(() => {
  const list = results.value;
  const f = frame.value;
  const doc = currentDoc.peek();
  return doc && f ? computeSensitivities(doc, f, list) : new Map();
});

/** Mediciones de la imagen actual cuyo píxel no muestra de verdad al objeto (angosto o de borde). */
export const issues = computed<Map<string, PixelIssue>>(() => {
  const list = results.value;
  const base = temps.value;
  const doc = currentDoc.peek();
  return doc && base ? computeIssues(doc, list, base) : new Map();
});

/** Foto visible asociada a la imagen actual. */
export const currentVisible = computed<VisibleDoc | null>(() => {
  const doc = currentDoc.value;
  return doc?.visibleId ? (visibles.value.find((v) => v.id === doc.visibleId) ?? null) : null;
});
