import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatTemp } from '../core/units';
import { isHosted, prepareSaving } from '../export/save';
import { addFiles, go, loadDemo, openImage, redo, removeMeasurement, startAutosave, startFrameLoader, undo } from './actions';
import { Dialogs } from './dialogs';
import { exportAnnotatedPng, exportBatchCsv, exportKml, exportMatrixCsv, exportMeasurementsCsv, exportTiff, exportWorkbook, openProjectText, saveProject } from './exports';
import {
  IconActual,
  IconChevron,
  IconDownload,
  IconEllipse,
  IconFit,
  IconFolder,
  IconImages,
  IconInfo,
  IconLine,
  IconNext,
  IconPolygon,
  IconPrev,
  IconRect,
  IconRedo,
  IconReport,
  IconSelect,
  IconSettings,
  IconSplit,
  IconSpot,
  IconTable,
  IconUndo,
  IconZoomIn,
  IconZoomOut,
} from './icons';
import { Library } from './library';
import { SidePanel } from './panels';
import { ScaleBar } from './scalebar';
import {
  aligning,
  compare,
  currentDoc,
  currentId,
  currentVisible,
  dialog,
  failures,
  hover,
  images,
  loading,
  selectedId,
  settings,
  toast,
  tool,
  updateSettings,
  view,
  type Tool,
} from './store';
import { sendViewCommand, Viewer, zoomPercent } from './viewer';

const TOOLS: Array<{ id: Tool; label: string; key: string; icon: () => preact.JSX.Element }> = [
  { id: 'select', label: 'Seleccionar y mover', key: '1', icon: IconSelect },
  { id: 'spot', label: 'Punto', key: '2', icon: IconSpot },
  { id: 'line', label: 'Línea (perfil)', key: '3', icon: IconLine },
  { id: 'rect', label: 'Rectángulo', key: '4', icon: IconRect },
  { id: 'ellipse', label: 'Elipse', key: '5', icon: IconEllipse },
  { id: 'polygon', label: 'Polígono', key: '6', icon: IconPolygon },
];

function openPicker(input: HTMLInputElement | null): void {
  if (!input) return;
  input.value = '';
  input.click();
}

async function handleFiles(list: FileList | File[] | null): Promise<void> {
  if (!list) return;
  await addFiles(Array.from(list), { onProject: (text) => openProjectText(text) });
}

/** Recorre carpetas soltadas sobre la ventana y devuelve todos sus archivos. */
async function filesFromDrop(e: DragEvent): Promise<File[]> {
  const items = e.dataTransfer?.items;
  if (!items) return Array.from(e.dataTransfer?.files ?? []);
  type Entry = { isFile: boolean; isDirectory: boolean; file?: (ok: (f: File) => void, err: (e: unknown) => void) => void; createReader?: () => { readEntries: (ok: (list: Entry[]) => void, err: (e: unknown) => void) => void } };
  const entries: Entry[] = [];
  const loose: File[] = [];
  for (const item of Array.from(items)) {
    if (item.kind !== 'file') continue;
    const entry = (item as unknown as { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
    else {
      const f = item.getAsFile();
      if (f) loose.push(f);
    }
  }
  const out: File[] = [...loose];
  const walk = async (entry: Entry): Promise<void> => {
    if (entry.isFile && entry.file) {
      out.push(await new Promise<File>((ok, err) => entry.file!(ok, err)));
    } else if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise<Entry[]>((ok, err) => reader.readEntries(ok, err));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) {
    try {
      await walk(entry);
    } catch {
      // una carpeta que no se puede leer no impide abrir el resto
    }
  }
  return out;
}

function ExportMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  // Se registra al mismo tiempo que aparece el menú: Escape lo cierra aunque se pulse de inmediato.
  useLayoutEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const has = currentDoc.value !== null;
  const many = images.value.length > 0;
  const item = (label: string, hint: string, action: () => void, enabled = has) => (
    <button
      type="button"
      role="menuitem"
      class="menu-item"
      disabled={!enabled}
      onClick={() => {
        setOpen(false);
        action();
      }}
    >
      <span>{label}</span>
      <small>{hint}</small>
    </button>
  );
  return (
    <div class="menu" ref={ref}>
      <button class="btn btn-ghost" type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconDownload /> Exportar <IconChevron />
      </button>
      {open && (
        <div class="menu-list" role="menu">
          <p class="menu-title">Imagen abierta</p>
          {item('Imagen con mediciones', 'PNG con escala de color', () => void exportAnnotatedPng())}
          {item('Temperatura de cada píxel', 'CSV para Excel', () => void exportMatrixCsv())}
          {item('Imagen radiométrica', isHosted() ? 'TIFF de 32 bits, dentro de un ZIP' : 'TIFF de 32 bits para QGIS, ImageJ, Python', () => void exportTiff())}
          {item('Mediciones de esta imagen', 'CSV', () => void exportMeasurementsCsv('current'))}
          <p class="menu-title">Todas las imágenes</p>
          {item('Libro Excel del lote', 'Resumen y mediciones en un .xlsx', () => void exportWorkbook(), many)}
          {item('Mediciones de todas', 'CSV', () => void exportMeasurementsCsv('all'), many)}
          {item('Resumen del lote', 'CSV: una fila por imagen', () => void exportBatchCsv(), many)}
          {item('Posiciones para Google Earth', isHosted() ? 'KML dentro de un ZIP' : 'KML con la máxima de cada imagen', () => void exportKml(), images.value.some((d) => d.meta.gps))}
          <p class="menu-title">Proyecto</p>
          {item('Guardar proyecto', 'Parámetros, mediciones y notas (sin las imágenes)', () => void saveProject(), many)}
          {item('Abrir proyecto…', 'Recupera un análisis guardado', () => openPicker(projectInput.current), true)}
        </div>
      )}
      <input
        ref={projectInput}
        class="sr-only"
        type="file"
        accept=".json,application/json"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void handleFiles((e.currentTarget as HTMLInputElement).files)}
      />
    </div>
  );
}

function TopBar({ onOpenFiles, onOpenFolder }: { onOpenFiles: () => void; onOpenFolder: () => void }) {
  const count = images.value.length;
  const unit = settings.value.unit;
  return (
    <header class="topbar">
      <div class="brand" aria-label="THERMO DJI V2">
        <span class="brand-mark" aria-hidden="true" />
        <span class="brand-name">Thermo DJI</span>
        <span class="brand-tag">V2</span>
      </div>
      <div class="topbar-group">
        <button class="btn btn-primary" type="button" onClick={onOpenFiles}>
          <IconImages /> Abrir imágenes
        </button>
        <button class="btn btn-ghost" type="button" onClick={onOpenFolder} title="Abre todas las imágenes de una carpeta">
          <IconFolder /> Carpeta
        </button>
      </div>
      <div class="seg view-switch" role="tablist" aria-label="Vista">
        <button type="button" role="tab" aria-selected={view.value === 'analysis'} class={`chip${view.value === 'analysis' ? ' is-on' : ''}`} onClick={() => (view.value = 'analysis')}>
          Análisis
        </button>
        <button type="button" role="tab" aria-selected={view.value === 'library'} class={`chip${view.value === 'library' ? ' is-on' : ''}`} onClick={() => (view.value = 'library')} disabled={count === 0}>
          <IconTable /> Lote{count > 0 ? ` (${count})` : ''}
        </button>
      </div>
      <div class="topbar-spacer" />
      <div class="seg" role="radiogroup" aria-label="Unidad de temperatura">
        {(['C', 'F', 'K'] as const).map((u) => (
          <button key={u} type="button" role="radio" aria-checked={unit === u} class={`chip${unit === u ? ' is-on' : ''}`} onClick={() => updateSettings({ unit: u })}>
            {u === 'K' ? 'K' : `°${u}`}
          </button>
        ))}
      </div>
      <ExportMenu />
      <button class="btn btn-ghost" type="button" disabled={count === 0} onClick={() => (dialog.value = 'report')}>
        <IconReport /> Informe
      </button>
      <button class="icon-btn" type="button" title="Ajustes" aria-label="Ajustes" onClick={() => (dialog.value = 'settings')}>
        <IconSettings />
      </button>
      <button class="icon-btn" type="button" title="Acerca de la aplicación, exactitud y atajos" aria-label="Acerca de la aplicación" onClick={() => (dialog.value = 'about')}>
        <IconInfo />
      </button>
    </header>
  );
}

function ToolRail() {
  const active = tool.value;
  const hasVisible = currentVisible.value !== null;
  return (
    <nav class="rail" aria-label="Herramientas">
      {TOOLS.map((t) => (
        <button
          key={t.id}
          type="button"
          class={`rail-btn${active === t.id ? ' is-on' : ''}`}
          title={`${t.label} (${t.key})`}
          aria-label={t.label}
          aria-pressed={active === t.id}
          onClick={() => (tool.value = t.id)}
        >
          <t.icon />
        </button>
      ))}
      <span class="rail-sep" />
      <button type="button" class="rail-btn" title="Deshacer (Ctrl+Z)" aria-label="Deshacer" onClick={undo}>
        <IconUndo />
      </button>
      <button type="button" class="rail-btn" title="Rehacer (Ctrl+Y)" aria-label="Rehacer" onClick={redo}>
        <IconRedo />
      </button>
      <span class="rail-sep" />
      <button type="button" class="rail-btn" title="Acercar (+)" aria-label="Acercar" onClick={() => sendViewCommand('zoom-in')}>
        <IconZoomIn />
      </button>
      <button type="button" class="rail-btn" title="Alejar (−)" aria-label="Alejar" onClick={() => sendViewCommand('zoom-out')}>
        <IconZoomOut />
      </button>
      <button type="button" class="rail-btn" title="Ajustar a la ventana (0)" aria-label="Ajustar a la ventana" onClick={() => sendViewCommand('fit')}>
        <IconFit />
      </button>
      <button type="button" class="rail-btn" title="Tamaño real: un píxel térmico por píxel de pantalla" aria-label="Tamaño real" onClick={() => sendViewCommand('actual')}>
        <IconActual />
      </button>
      <span class="rail-sep" />
      <button
        type="button"
        class={`rail-btn${compare.value !== 'thermal' ? ' is-on' : ''}`}
        title={
          !hasVisible
            ? 'Esta termografía no tiene una foto visible asociada'
            : compare.value === 'thermal'
              ? 'Mostrar la foto visible al lado'
              : compare.value === 'split'
                ? 'Fusionar la termografía con la foto'
                : 'Volver a la termografía sola'
        }
        aria-label="Cambiar la vista de la foto visible"
        aria-pressed={compare.value !== 'thermal'}
        disabled={!hasVisible}
        onClick={() => {
          compare.value = compare.value === 'thermal' ? 'split' : compare.value === 'split' ? 'fusion' : 'thermal';
          if (compare.value !== 'fusion') aligning.value = false;
        }}
      >
        <IconSplit />
      </button>
    </nav>
  );
}

function Filmstrip() {
  const list = images.value;
  const current = currentId.value;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('.film.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  if (list.length < 2) return null;
  const index = list.findIndex((d) => d.id === current);
  const unit = settings.value.unit;
  return (
    <div class="filmstrip">
      <button class="icon-btn" type="button" aria-label="Imagen anterior" title="Imagen anterior (←)" disabled={index <= 0} onClick={() => go(-1)}>
        <IconPrev />
      </button>
      <div class="film-track" ref={ref}>
        {list.map((d) => (
          <button key={d.id} type="button" class={`film${d.id === current ? ' is-on' : ''}`} onClick={() => openImage(d.id)} title={d.name}>
            {d.thumb ? <img src={d.thumb} alt="" loading="lazy" /> : <span class="thumb-missing" />}
            <span class="film-temp">{d.summary ? formatTemp(d.summary.max, unit, 0) : ''}</span>
            {d.measurements.length > 0 && <span class="film-count">{d.measurements.length}</span>}
          </button>
        ))}
      </div>
      <button class="icon-btn" type="button" aria-label="Imagen siguiente" title="Imagen siguiente (→)" disabled={index >= list.length - 1} onClick={() => go(1)}>
        <IconNext />
      </button>
      <span class="film-pos">
        {index + 1} / {list.length}
      </span>
    </div>
  );
}

function StatusBar() {
  const doc = currentDoc.value;
  const h = hover.value;
  const unit = settings.value.unit;
  const load = loading.value;
  const failed = failures.value.length;
  return (
    <footer class="status">
      {load ? (
        <span class="status-item" role="status">
          {load.label ?? 'Abriendo'} {load.done} de {load.total}…
        </span>
      ) : doc ? (
        <>
          <span class="status-item status-name">{doc.name}</span>
          {doc.demo && <span class="pill is-demo">ejemplo sintético</span>}
          {doc.summary && (
            <span class="status-item">
              máx. <strong>{formatTemp(doc.summary.max, unit)}</strong>
            </span>
          )}
        </>
      ) : (
        <span class="status-item">Sin imágenes abiertas</span>
      )}
      <span class="status-spacer" />
      {failed > 0 && (
        <button class="link" type="button" onClick={() => (dialog.value = 'failures')}>
          {failed} {failed === 1 ? 'archivo no se abrió' : 'archivos no se abrieron'}
        </button>
      )}
      {doc && (
        <span class="status-item status-cursor">
          {h ? (
            <>
              x {h.x} · y {h.y} · <strong>{formatTemp(h.temp, unit, 2)}</strong>
            </>
          ) : (
            'Pasa el cursor sobre la imagen para leer la temperatura'
          )}
        </span>
      )}
      {doc && <span class="status-item">{zoomPercent.value} %</span>}
    </footer>
  );
}

function EmptyState({ onOpenFiles, onOpenFolder }: { onOpenFiles: () => void; onOpenFolder: () => void }) {
  return (
    <div class="empty-state">
      <h1>Arrastra aquí tus termografías</h1>
      <p>
        La aplicación lee los archivos R-JPEG originales de la tarjeta del dron (los que terminan en <code>_T.JPG</code>). Si arrastras también las fotos visibles, las
        empareja por nombre. Nada sale de este computador.
      </p>
      <div class="empty-actions">
        <button class="btn btn-primary" type="button" onClick={onOpenFiles}>
          <IconImages /> Abrir imágenes
        </button>
        <button class="btn btn-ghost" type="button" onClick={onOpenFolder}>
          <IconFolder /> Abrir una carpeta
        </button>
        <button class="btn btn-ghost" type="button" onClick={() => void loadDemo()}>
          Ver un ejemplo
        </button>
      </div>
      <p class="note">
        Una imagen enviada por WhatsApp, correo o chat casi siempre llega recomprimida y sin datos térmicos: se ve igual, pero ya no se puede medir. Usa los
        archivos tal como salen de la tarjeta.
      </p>
    </div>
  );
}

function Toast() {
  const t = toast.value;
  if (!t) return null;
  return (
    <div class={`toast is-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
      {t.text}
    </div>
  );
}

function ComparePane() {
  const v = currentVisible.value;
  if (!v || compare.value !== 'split') return null;
  return (
    <div class="compare-pane">
      <img src={v.url} alt={`Foto visible ${v.name}`} />
      <span class="compare-name">{v.name}</span>
    </div>
  );
}

/** true si el foco está en un control que usa el teclado para sí (escribir, mover un deslizador, elegir de una lista). */
function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  // Una casilla recién marcada conserva el foco, pero no escribe: los atajos deben seguir funcionando.
  if (el.tagName === 'INPUT') return !['checkbox', 'button', 'file'].includes((el as HTMLInputElement).type);
  return el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

export function App() {
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    prepareSaving();
    const stop = startFrameLoader();
    const stopAutosave = startAutosave();
    // Abre con la imagen de ejemplo para que la herramienta no parta vacía.
    if (images.peek().length === 0) void loadDemo();

    const onKey = (e: KeyboardEvent) => {
      if (dialog.peek() || isTyping(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod || e.altKey) return;
      const byKey = TOOLS.find((t) => t.key === e.key);
      if (byKey) {
        tool.value = byKey.id;
        return;
      }
      switch (e.key) {
        case 'Escape':
          sendViewCommand('cancel');
          tool.value = 'select';
          break;
        case 'Delete':
        case 'Backspace':
          if (selectedId.peek()) {
            e.preventDefault();
            removeMeasurement(selectedId.peek()!);
          }
          break;
        case 'ArrowLeft':
          go(-1);
          break;
        case 'ArrowRight':
          go(1);
          break;
        case '+':
        case '=':
          sendViewCommand('zoom-in');
          break;
        case '-':
          sendViewCommand('zoom-out');
          break;
        case '0':
          sendViewCommand('fit');
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      stop();
      stopAutosave();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = await filesFromDrop(e);
    await handleFiles(files);
  };

  const openFiles = () => openPicker(filesInput.current);
  const openFolder = () => openPicker(folderInput.current);
  const has = images.value.length > 0;

  return (
    <div
      class={`app${dragging ? ' is-dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <TopBar onOpenFiles={openFiles} onOpenFolder={openFolder} />
      {view.value === 'library' && has ? (
        <Library />
      ) : (
        <div class="workspace">
          <ToolRail />
          <main class="stage">
            {has ? (
              <>
                <div class={`stage-main${compare.value === 'split' && currentVisible.value ? ' is-split' : ''}`}>
                  <Viewer />
                  <ComparePane />
                  <ScaleBar />
                </div>
                <Filmstrip />
              </>
            ) : (
              <EmptyState onOpenFiles={openFiles} onOpenFolder={openFolder} />
            )}
          </main>
          <SidePanel />
        </div>
      )}
      <StatusBar />
      <Toast />
      <Dialogs />
      {dragging && (
        <div class="drop-overlay" aria-hidden="true">
          <span>Suelta las imágenes para abrirlas</span>
        </div>
      )}
      <input ref={filesInput} class="sr-only" type="file" accept=".jpg,.jpeg,.json,image/jpeg" multiple tabIndex={-1} aria-hidden="true" onChange={(e) => void handleFiles((e.currentTarget as HTMLInputElement).files)} />
      <input
        ref={folderInput}
        class="sr-only"
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        {...({ webkitdirectory: true, directory: true } as Record<string, unknown>)}
        onChange={(e) => void handleFiles((e.currentTarget as HTMLInputElement).files)}
      />
    </div>
  );
}
