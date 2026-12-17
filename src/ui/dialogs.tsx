import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { customCriterionProblem, type CustomCriterion } from '../core/analysis';
import { MATERIALS } from '../core/emissivity';
import type { MeasureParams } from '../core/radiometry';
import { clampParams } from '../core/rjpeg';
import { FACTORY_PARAMS } from '../core/uncertainty';
import { formatNumber, formatTemp, fromUnit, UNIT_SYMBOL } from '../core/units';
import { applyParamsTo, autosaveState, autosavedCount, clearAutosaved, refreshSummaries, restoreCameraParams, setParams, summarize, updateMeasurement } from './actions';
import { allCriteria, computeTemps, needsConditions } from './compute';
import { exportReport } from './exports';
import { IconClose } from './icons';
import { NumberField } from './panels';
import { checked, currentDoc, dialog, failures, frame, images, notify, selectedId, settings, updateSettings, visibles } from './store';

function Modal({ title, children, wide = false }: { title: string; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Al mismo tiempo que aparece el diálogo: recibe el foco y Escape lo cierra aunque se pulse de inmediato.
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        dialog.value = null;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, []);
  return (
    <div class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && (dialog.value = null)}>
      <div class={`modal${wide ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header class="modal-head">
          <h2>{title}</h2>
          <button class="icon-btn" type="button" aria-label="Cerrar" onClick={() => (dialog.value = null)}>
            <IconClose />
          </button>
        </header>
        <div class="modal-body">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

/** Fecha y hora locales en el formato de un campo `datetime-local`. */
function localDateTime(d: Date): string {
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function ReportDialog() {
  const all = images.value;
  const current = currentDoc.value;
  const marked = [...checked.value].filter((id) => all.some((d) => d.id === id));
  const withMeasurements = all.filter((d) => d.measurements.length > 0).map((d) => d.id);
  const [scope, setScope] = useState<'current' | 'marked' | 'measured' | 'all'>(marked.length > 0 ? 'marked' : 'current');
  const [format, setFormat] = useState<'pdf' | 'docx' | 'html'>('pdf');
  const [includeVisible, setIncludeVisible] = useState(true);
  const [detected, setDetected] = useState(() => localDateTime(new Date()));
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const r = settings.value.report;
  const setReport = (patch: Partial<typeof r>) => updateSettings({ report: { ...r, ...patch } });
  const ids = scope === 'current' ? (current ? [current.id] : []) : scope === 'marked' ? marked : scope === 'measured' ? withMeasurements : all.map((d) => d.id);
  const withPhoto = all.filter((d) => ids.includes(d.id) && visibles.value.some((v) => v.id === d.visibleId)).length;

  const onLogo = (e: Event) => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) {
      notify('El logo debe ser una imagen PNG o JPG.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setReport({ logo: String(reader.result) });
    reader.readAsDataURL(file);
  };

  const generate = async () => {
    setProgress({ done: 0, total: ids.length });
    try {
      const when = new Date(detected);
      await exportReport(ids, format, includeVisible, (done, total) => setProgress({ done, total }), Number.isNaN(when.getTime()) ? undefined : when);
      dialog.value = null;
    } catch (err) {
      notify(`No se pudo generar el informe: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setProgress(null);
    }
  };

  const text = (id: string, label: string, key: 'title' | 'company' | 'site' | 'inspector', placeholder: string) => (
    <label class="field" for={id}>
      <span class="field-label">{label}</span>
      <input id={id} class="text-input" type="text" value={r[key]} placeholder={placeholder} onChange={(e) => setReport({ [key]: (e.currentTarget as HTMLInputElement).value })} />
    </label>
  );

  return (
    <Modal title="Informe">
      <fieldset class="fieldset">
        <legend>Imágenes que incluye</legend>
        <label class="radio">
          <input type="radio" name="scope" checked={scope === 'current'} disabled={!current} onChange={() => setScope('current')} /> La imagen abierta
        </label>
        <label class="radio">
          <input type="radio" name="scope" checked={scope === 'marked'} disabled={marked.length === 0} onChange={() => setScope('marked')} /> Las marcadas en el lote ({marked.length})
        </label>
        <label class="radio">
          <input type="radio" name="scope" checked={scope === 'measured'} disabled={withMeasurements.length === 0} onChange={() => setScope('measured')} /> Las que tienen mediciones ({withMeasurements.length})
        </label>
        <label class="radio">
          <input type="radio" name="scope" checked={scope === 'all'} onChange={() => setScope('all')} /> Todas ({all.length})
        </label>
      </fieldset>
      <div class="grid-2">
        {text('rep-title', 'Título', 'title', 'Informe de inspección termográfica')}
        {text('rep-company', 'Empresa', 'company', '')}
        {text('rep-site', 'Instalación o equipo', 'site', 'Por ejemplo: línea 66 kV, estructura 12')}
        {text('rep-inspector', 'Inspector', 'inspector', '')}
      </div>
      <div class="logo-row">
        <label class="btn btn-ghost btn-small" for="rep-logo">
          {r.logo ? 'Cambiar logo' : 'Agregar logo'}
          <input id="rep-logo" class="sr-only" type="file" accept="image/png,image/jpeg" onChange={onLogo} />
        </label>
        {r.logo && (
          <>
            <img class="logo-preview" src={r.logo} alt="Logo del informe" />
            <button class="link" type="button" onClick={() => setReport({ logo: null })}>
              Quitar
            </button>
          </>
        )}
      </div>
      <label class="toggle" for="rep-visible">
        <input id="rep-visible" type="checkbox" checked={includeVisible} onChange={(e) => setIncludeVisible((e.currentTarget as HTMLInputElement).checked)} />
        <span>Incluir la foto visible junto a cada termografía, cuando exista</span>
      </label>
      <div class="seg" role="radiogroup" aria-label="Formato">
        <button type="button" role="radio" aria-checked={format === 'pdf'} class={`chip${format === 'pdf' ? ' is-on' : ''}`} onClick={() => setFormat('pdf')}>
          PDF
        </button>
        <button type="button" role="radio" aria-checked={format === 'docx'} class={`chip${format === 'docx' ? ' is-on' : ''}`} onClick={() => setFormat('docx')}>
          Word (editable)
        </button>
        <button type="button" role="radio" aria-checked={format === 'html'} class={`chip${format === 'html' ? ' is-on' : ''}`} onClick={() => setFormat('html')}>
          HTML (Flash Report)
        </button>
      </div>
      {format === 'html' && (
        <>
          <p class="note">
            Un solo archivo que se abre en cualquier navegador y que sirve de entrada al formato Flash Report: cada imagen va como una vista «IR 01, IR 02…» con su
            termografía, los marcadores y valores de sus mediciones, la hora de la toma, las coordenadas y la fecha de detección. Ponle una nota a cada medición (por
            ejemplo «fusible central») para que el reporte use ese nombre.
          </p>
          <label class="field" for="rep-detected">
            <span class="field-label">Fecha y hora de detección (cuándo se analizaron las imágenes)</span>
            <input id="rep-detected" class="text-input" type="datetime-local" value={detected} onChange={(e) => setDetected((e.currentTarget as HTMLInputElement).value)} />
          </label>
          {includeVisible && withPhoto > 0 && withPhoto < ids.length && (
            <p class="note is-warning" data-testid="photos-note">
              Solo {withPhoto} de las {ids.length} imágenes elegidas tienen foto visible. El informe las muestra, pero el Flash Report toma las fotos de un informe solo
              cuando todas sus vistas traen la suya. Las termografías y sus valores no cambian.
            </p>
          )}
        </>
      )}
      <footer class="modal-foot">
        {progress && (
          <span class="progress-text" role="status">
            Preparando imagen {Math.min(progress.done + 1, progress.total)} de {progress.total}…
          </span>
        )}
        <button class="btn btn-ghost" type="button" onClick={() => (dialog.value = null)}>
          Cancelar
        </button>
        <button class="btn btn-primary" type="button" disabled={ids.length === 0 || progress !== null} onClick={generate}>
          Generar informe de {ids.length} {ids.length === 1 ? 'imagen' : 'imágenes'}
        </button>
      </footer>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

function MaterialsDialog() {
  const doc = currentDoc.value;
  const selected = doc?.measurements.find((m) => m.id === selectedId.value) ?? null;
  const [target, setTarget] = useState<'image' | 'measurement'>(selected?.emissivity !== undefined ? 'measurement' : 'image');
  const groups = [...new Set(MATERIALS.map((m) => m.group))];
  const apply = (emissivity: number) => {
    if (!doc) return;
    const value = Math.max(doc.limits.emissivity[0], emissivity);
    if (target === 'measurement' && selected) updateMeasurement(selected.id, { emissivity: value });
    else setParams(doc.id, { emissivity: value });
    dialog.value = null;
  };
  return (
    <Modal title="Emisividad de materiales" wide>
      <p class="note">
        Valores referenciales para cámaras de onda larga (8–14 µm). La emisividad real cambia con la oxidación, la suciedad y el ángulo: un metal brillante es
        difícil de medir. Si puedes, mide sobre una zona pintada, oxidada o con cinta.
      </p>
      {selected && (
        <div class="seg" role="radiogroup" aria-label="Dónde aplicar">
          <button type="button" role="radio" aria-checked={target === 'image'} class={`chip${target === 'image' ? ' is-on' : ''}`} onClick={() => setTarget('image')}>
            Aplicar a toda la imagen
          </button>
          <button type="button" role="radio" aria-checked={target === 'measurement'} class={`chip${target === 'measurement' ? ' is-on' : ''}`} onClick={() => setTarget('measurement')}>
            Solo a la medición {selected.label}
          </button>
        </div>
      )}
      {groups.map((group) => (
        <section key={group} class="materials">
          <h3>{group}</h3>
          <ul>
            {MATERIALS.filter((m) => m.group === group).map((m) => (
              <li key={m.name}>
                <button type="button" class="material" onClick={() => apply(m.emissivity)} disabled={!doc}>
                  <span class="material-name">{m.name}</span>
                  <span class="material-range">{m.range}</span>
                  <span class="material-value">{formatNumber(m.emissivity, 2)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

const EMPTY_CRITERION: CustomCriterion = {
  name: 'Criterio de mi empresa',
  normalBelow: 1,
  levels: [
    { label: 'Atención', upTo: 10, action: 'Programar revisión.' },
    { label: 'Alerta', upTo: 30, action: 'Reparar en la próxima detención.' },
    { label: 'Crítico', upTo: null, action: 'Reparar de inmediato.' },
  ],
};

/** Editor del criterio de severidad propio: umbrales de ΔT, etiquetas y acciones. */
function CriterionEditor() {
  const s = settings.value;
  const c = s.customCriterion;
  const unitSymbol = '°C';
  if (!c) {
    return (
      <button class="btn btn-ghost btn-small" type="button" onClick={() => updateSettings({ customCriterion: EMPTY_CRITERION })}>
        Crear un criterio propio
      </button>
    );
  }
  const problem = customCriterionProblem(c);
  const set = (patch: Partial<CustomCriterion>) => updateSettings({ customCriterion: { ...c, ...patch } });
  const setLevel = (index: number, patch: Partial<CustomCriterion['levels'][number]>) => set({ levels: c.levels.map((l, i) => (i === index ? { ...l, ...patch } : l)) });
  const remove = () => {
    const fallback = (id: string, basis: string) => (id === 'custom' ? basis : id);
    updateSettings({ customCriterion: null, criterionSimilar: fallback(s.criterionSimilar, 'neta-similar'), criterionAmbient: fallback(s.criterionAmbient, 'neta-ambient') });
  };
  return (
    <div class="criterion-editor">
      <label class="field" for="crit-name">
        <span class="field-label">Nombre</span>
        <input id="crit-name" class="text-input" type="text" value={c.name} onChange={(e) => set({ name: (e.currentTarget as HTMLInputElement).value })} />
      </label>
      <NumberField id="crit-normal" label="Normal bajo" value={c.normalBelow} decimals={1} suffix={unitSymbol} min={0} onCommit={(normalBelow) => set({ normalBelow })} />
      <table class="crit-table">
        <thead>
          <tr>
            <th scope="col">Nivel</th>
            <th scope="col">Hasta ({unitSymbol})</th>
            <th scope="col">Acción recomendada</th>
            <th scope="col">
              <span class="sr-only">Quitar</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {c.levels.map((level, i) => {
            const last = i === c.levels.length - 1;
            return (
              <tr key={i}>
                <td>
                  <input class="text-input" type="text" aria-label={`Nombre del nivel ${i + 1}`} value={level.label} onChange={(e) => setLevel(i, { label: (e.currentTarget as HTMLInputElement).value })} />
                </td>
                <td>
                  {last ? (
                    <span class="crit-open">sin tope</span>
                  ) : (
                    <input
                      class="text-input"
                      type="text"
                      inputMode="decimal"
                      aria-label={`Tope del nivel ${i + 1}`}
                      value={level.upTo === null ? '' : formatNumber(level.upTo, 1)}
                      onChange={(e) => {
                        const input = e.currentTarget as HTMLInputElement;
                        const v = Number.parseFloat(input.value.replace(',', '.'));
                        if (Number.isFinite(v) && v > 0) setLevel(i, { upTo: Math.round(v * 10) / 10 });
                        // Un valor que no sirve no se queda a la vista como si se hubiera aceptado.
                        else input.value = level.upTo === null ? '' : formatNumber(level.upTo, 1);
                      }}
                    />
                  )}
                </td>
                <td>
                  <input class="text-input" type="text" aria-label={`Acción del nivel ${i + 1}`} value={level.action} onChange={(e) => setLevel(i, { action: (e.currentTarget as HTMLInputElement).value })} />
                </td>
                <td>
                  <button class="icon-btn" type="button" aria-label={`Quitar el nivel ${i + 1}`} disabled={c.levels.length <= 1} onClick={() => set({ levels: c.levels.filter((_, k) => k !== i).map((l, k, arr) => (k === arr.length - 1 ? { ...l, upTo: null } : l)) })}>
                    <IconClose />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div class="logo-row">
        <button
          class="btn btn-ghost btn-small"
          type="button"
          disabled={c.levels.length >= 4}
          onClick={() => {
            const previous = c.levels.slice(0, -1);
            const lastTop = previous.length ? (previous[previous.length - 1].upTo ?? c.normalBelow) : c.normalBelow;
            const lastLevel = c.levels[c.levels.length - 1];
            set({ levels: [...previous, { ...lastLevel, upTo: lastTop + 10 }, { label: 'Nuevo nivel', upTo: null, action: '' }] });
          }}
        >
          Agregar nivel
        </button>
        <button class="link" type="button" onClick={remove}>
          Eliminar el criterio propio
        </button>
      </div>
      {problem && (
        <p class="note is-warning" role="alert">
          {problem} Mientras no se corrija, el criterio propio no se usa y la severidad se evalúa con el criterio NETA.
        </p>
      )}
      <p class="note">Los umbrales se ingresan en °C de diferencia, cada uno mayor que el anterior. Para usarlo, elígelo en las listas de arriba.</p>
    </div>
  );
}

function SettingsDialog() {
  const s = settings.value;
  const criteria = allCriteria(s);
  const [saved, setSaved] = useState(() => autosavedCount());
  return (
    <Modal title="Ajustes" wide>
      <fieldset class="fieldset">
        <legend>Unidad de temperatura</legend>
        <div class="seg" role="radiogroup" aria-label="Unidad de temperatura">
          {(
            [
              ['C', 'Celsius (°C)'],
              ['F', 'Fahrenheit (°F)'],
              ['K', 'Kelvin (K)'],
            ] as const
          ).map(([unit, label]) => (
            <button key={unit} type="button" role="radio" aria-checked={s.unit === unit} class={`chip${s.unit === unit ? ' is-on' : ''}`} onClick={() => updateSettings({ unit })}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset class="fieldset">
        <legend>Criterio de severidad</legend>
        <div class="grid-2">
          <label class="field" for="set-crit-similar">
            <span class="field-label">Al comparar con un componente similar</span>
            <select id="set-crit-similar" class="select" value={s.criterionSimilar} onChange={(e) => updateSettings({ criterionSimilar: (e.currentTarget as HTMLSelectElement).value })}>
              {criteria.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label class="field" for="set-crit-ambient">
            <span class="field-label">Al comparar con la temperatura ambiente</span>
            <select id="set-crit-ambient" class="select" value={s.criterionAmbient} onChange={(e) => updateSettings({ criterionAmbient: (e.currentTarget as HTMLSelectElement).value })}>
              {criteria.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p class="note">Los criterios incluidos siguen la tabla 100.18 de NETA MTS para equipos eléctricos. Confírmalos con el estándar de tu empresa o define el tuyo.</p>
        <CriterionEditor />
      </fieldset>
      <fieldset class="fieldset">
        <legend>Corrección por carga</legend>
        <NumberField
          id="set-load-exp"
          label="Exponente"
          value={s.loadExponent}
          decimals={1}
          min={1}
          max={2}
          onCommit={(loadExponent) => updateSettings({ loadExponent })}
          hint="ΔT a plena carga = ΔT medido × (100 / carga %)^exponente. Se usa 2 como valor conservador; algunas normas usan entre 1,6 y 1,8."
        />
        <p class="note">Cuando informas la carga del circuito en una imagen, la diferencia de temperatura se lleva a plena carga con este exponente.</p>
      </fieldset>
      <fieldset class="fieldset">
        <legend>Medición</legend>
        <label class="toggle" for="set-clamp">
          <input
            id="set-clamp"
            type="checkbox"
            checked={s.clampLow}
            onChange={(e) => {
              updateSettings({ clampLow: (e.currentTarget as HTMLInputElement).checked });
              // La mínima y el promedio de cada imagen cambian con el recorte: se recalculan para el lote.
              void refreshSummaries();
            }}
          />
          <span>Recortar las temperaturas bajo −20 °C</span>
        </label>
        <p class="note">
          El cielo despejado marca muy por debajo del rango calibrado de la cámara. Activa esta opción si quieres que esas zonas queden en −20 °C, como hace el SDK
          reciente de DJI.
        </p>
        <NumberField
          id="set-pitch"
          label="Tamaño de píxel del sensor térmico"
          value={s.pixelPitch}
          decimals={0}
          suffix="µm"
          min={5}
          max={50}
          onCommit={(pixelPitch) => updateSettings({ pixelPitch })}
          hint="12 µm en las cámaras térmicas DJI actuales. Se usa para calcular cuánto cubre un píxel sobre el objeto."
        />
      </fieldset>
      <fieldset class="fieldset">
        <legend>Guardado automático</legend>
        <p class="note">
          El análisis de cada imagen (parámetros, mediciones y notas) se guarda en este navegador y vuelve al abrir el mismo archivo. Hay {saved}{' '}
          {saved === 1 ? 'imagen guardada' : 'imágenes guardadas'}. Las imágenes mismas no se guardan.
        </p>
        {autosaveState.value !== 'ok' && (
          <p class="note is-warning" role="alert">
            {autosaveState.value === 'full'
              ? 'El espacio del navegador no alcanza para todas las imágenes abiertas: el análisis de algunas no quedó guardado.'
              : 'Aquí el navegador no permite guardar: el análisis se pierde al cerrar la página.'}{' '}
            Usa Exportar → Guardar proyecto para conservarlo.
          </p>
        )}
        <button
          class="btn btn-ghost btn-small"
          type="button"
          disabled={saved === 0}
          onClick={() => {
            clearAutosaved();
            setSaved(0);
            notify('Se borraron los análisis guardados en este navegador.');
          }}
        >
          Borrar los análisis guardados
        </button>
      </fieldset>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

function AboutDialog() {
  return (
    <Modal title="Acerca de THERMO DJI V2" wide>
      <div class="prose">
        <h3>Qué hace</h3>
        <p>
          THERMO DJI V2 abre las termografías radiométricas (R-JPEG) de los drones DJI y mide temperatura sobre ellas. Las imágenes se procesan en este computador: no se
          suben a ningún servidor y los archivos originales nunca se modifican.
        </p>
        <h3>Exactitud</h3>
        <p>
          En las cámaras de la lista «medición exacta», la aplicación calcula la temperatura con el mismo procedimiento que el Thermal SDK de DJI, que es el motor de
          DJI Thermal Analysis Tool 3. Se comprobó sobre las imágenes de muestra oficiales del SDK: el resultado coincide bit a bit con los valores del SDK v1.8
          registrados por el proyecto abierto dji-thermal-cli, tanto con los parámetros guardados como con emisividad, distancia, humedad y temperatura reflejada
          modificadas.
        </p>
        <table class="plain">
          <tbody>
            <tr>
              <th scope="row">Medición exacta</th>
              <td>Mavic 3T · Matrice 30T (modo normal) · Matrice 3TD (modo normal) · Zenmuse H20N · Mavic 2 Enterprise Advanced</td>
            </tr>
            <tr>
              <th scope="row">Medición aproximada</th>
              <td>Zenmuse H30T · Matrice 4T (modo normal): usan una corrección de emisividad propia de DJI que no está incluida</td>
            </tr>
            <tr>
              <th scope="row">Todavía no</th>
              <td>Zenmuse H20T · Zenmuse XT S · Matrice 5T · modos de alta resolución o doble ganancia de Matrice 30T, 3TD y 4T</td>
            </tr>
          </tbody>
        </table>
        <p>
          La exactitud de la cámara misma es otra cosa: DJI declara ±2 °C o ±2 % para el Mavic 3T, y depende de que la emisividad y la distancia ingresadas sean
          correctas y de que el objeto cubra suficientes píxeles.
        </p>
        <h3>Atajos de teclado</h3>
        <dl class="shortcuts">
          <div>
            <dt>
              <kbd>1</kbd>
            </dt>
            <dd>Seleccionar y mover</dd>
          </div>
          <div>
            <dt>
              <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd> <kbd>5</kbd> <kbd>6</kbd>
            </dt>
            <dd>Punto, línea, rectángulo, elipse, polígono</dd>
          </div>
          <div>
            <dt>
              <kbd>←</kbd> <kbd>→</kbd>
            </dt>
            <dd>Imagen anterior y siguiente</dd>
          </div>
          <div>
            <dt>
              <kbd>Supr</kbd>
            </dt>
            <dd>Borrar la medición seleccionada</dd>
          </div>
          <div>
            <dt>
              <kbd>Ctrl</kbd> + <kbd>Z</kbd> / <kbd>Y</kbd>
            </dt>
            <dd>Deshacer y rehacer</dd>
          </div>
          <div>
            <dt>
              <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd>
            </dt>
            <dd>Acercar, alejar, ajustar a la ventana</dd>
          </div>
          <div>
            <dt>Rueda del mouse</dt>
            <dd>Zoom en el cursor. Arrastrar el fondo desplaza la imagen.</dd>
          </div>
          <div>
            <dt>
              <kbd>Enter</kbd> o doble clic
            </dt>
            <dd>Cerrar un polígono</dd>
          </div>
        </dl>
        <p class="note">
          THERMO DJI V2 es un programa independiente; no está afiliado a DJI ni respaldado por DJI. El cálculo de temperatura sigue el procedimiento del Thermal SDK tal como lo documentan los
          proyectos abiertos dji-thermal-cli y dji-thermal-measurement.
        </p>
      </div>
    </Modal>
  );
}

function FailuresDialog() {
  const list = failures.value;
  return (
    <Modal title="Archivos que no se abrieron">
      <ul class="failures">
        {list.map((f, i) => (
          <li key={`${f.name}-${i}`}>
            <strong>{f.name}</strong>
            <span>{f.message}</span>
          </li>
        ))}
      </ul>
      <footer class="modal-foot">
        <button class="btn btn-ghost" type="button" onClick={() => ((failures.value = []), (dialog.value = null))}>
          Limpiar la lista
        </button>
      </footer>
    </Modal>
  );
}

/** Lee un número escrito con coma o punto. Vacío = null (no cambiar); texto que no es número = NaN. */
function optionalNumber(text: string): number | null {
  const clean = text.trim().replace(',', '.').replace('\u2212', '-');
  if (clean === '') return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : NaN;
}

/** Condiciones de la inspección: fija los parámetros de medición de muchas imágenes de una vez. */
function ConditionsDialog() {
  const unit = settings.value.unit;
  const sym = UNIT_SYMBOL[unit];
  const all = images.value;
  const current = currentDoc.value;
  const f = frame.value;
  const marked = all.filter((d) => checked.value.has(d.id));
  const factory = all.filter((d) => needsConditions(d));
  const [scope, setScope] = useState<'factory' | 'marked' | 'all'>(factory.length > 0 ? 'factory' : marked.length > 0 ? 'marked' : 'all');
  const [text, setText] = useState({ reflected: '', distance: '', humidity: '', emissivity: '' });
  const [busy, setBusy] = useState(false);
  const docs = scope === 'factory' ? factory : scope === 'marked' ? marked : all;
  const ids = docs.map((d) => d.id);

  const entered = {
    reflected: optionalNumber(text.reflected),
    distance: optionalNumber(text.distance),
    humidity: optionalNumber(text.humidity),
    emissivity: optionalNumber(text.emissivity),
  };
  const patch: Partial<MeasureParams> = {};
  if (entered.reflected !== null) patch.reflected = fromUnit(entered.reflected, unit);
  if (entered.distance !== null) patch.distance = entered.distance;
  if (entered.humidity !== null) patch.humidity = entered.humidity;
  if (entered.emissivity !== null) patch.emissivity = entered.emissivity;
  const invalid = Object.values(entered).some((v) => v !== null && Number.isNaN(v));
  const empty = Object.keys(patch).length === 0;

  // Efecto sobre la imagen abierta, para ver cuánto pesan estos valores antes de aplicarlos.
  const preview = useMemo(() => {
    if (!current || !f || empty || invalid) return null;
    const clamp = settings.peek().clampLow;
    const before = summarize(computeTemps(f, current.params, clamp), f.width, f.height);
    const after = summarize(computeTemps(f, clampParams({ ...current.params, ...patch }, current.limits), clamp), f.width, f.height);
    return { before, after };
  }, [current, f, text, unit]);

  const heights = docs.map((d) => d.meta.relativeAltitude).filter((h): h is number => h !== undefined);
  const maxDistance = docs.reduce((m, d) => Math.min(m, d.limits.distance[1]), Infinity);
  const set = (key: keyof typeof text) => (e: Event) => setText({ ...text, [key]: (e.currentTarget as HTMLInputElement).value });
  const field = (key: keyof typeof text, label: string, suffix: string, hint: string) => (
    <label class="field" for={`cond-${key}`} title={hint}>
      <span class="field-label">{label}</span>
      <span class="field-box">
        <input
          id={`cond-${key}`}
          type="text"
          inputMode="decimal"
          placeholder="sin cambiar"
          value={text[key]}
          aria-invalid={Number.isNaN(entered[key] ?? 0)}
          onInput={set(key)}
        />
        {suffix && <span class="field-suffix">{suffix}</span>}
      </span>
    </label>
  );
  const run = async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await action();
      notify(done);
      dialog.value = null;
    } finally {
      setBusy(false);
    }
  };
  const count = `${ids.length} ${ids.length === 1 ? 'imagen' : 'imágenes'}`;

  return (
    <Modal title="Condiciones de la inspección">
      <p class="note">
        La cámara guarda en cada imagen los parámetros que tenía al volar. Si nadie los cambió, son los de fábrica (ε {formatNumber(FACTORY_PARAMS.emissivity, 2)} ·{' '}
        {formatNumber(FACTORY_PARAMS.distance, 0)} m · {formatNumber(FACTORY_PARAMS.humidity, 0)} % · {formatTemp(FACTORY_PARAMS.reflected, unit)}) y no los de esta
        inspección. La temperatura absoluta depende de ellos; la diferencia entre componentes, mucho menos.
      </p>
      <fieldset class="fieldset">
        <legend>Imágenes</legend>
        <label class="radio">
          <input type="radio" name="cond-scope" checked={scope === 'factory'} disabled={factory.length === 0} onChange={() => setScope('factory')} /> Las que siguen con los
          parámetros de fábrica ({factory.length})
        </label>
        <label class="radio">
          <input type="radio" name="cond-scope" checked={scope === 'marked'} disabled={marked.length === 0} onChange={() => setScope('marked')} /> Las marcadas en el lote (
          {marked.length})
        </label>
        <label class="radio">
          <input type="radio" name="cond-scope" checked={scope === 'all'} onChange={() => setScope('all')} /> Todas ({all.length})
        </label>
      </fieldset>
      <div class="grid-2">
        {field('reflected', 'Temp. reflejada / del aire', sym, 'Temperatura del aire durante la inspección. En estas cámaras también hace de temperatura reflejada.')}
        {field('distance', 'Distancia al objeto', 'm', 'Distancia típica entre el dron y lo inspeccionado.')}
        {field('humidity', 'Humedad relativa', '%', 'Humedad del aire durante la inspección.')}
        {field('emissivity', 'Emisividad', '', 'Solo si todas las imágenes miran el mismo material. Si no, se ajusta por medición.')}
      </div>
      <p class="note">
        Deja en blanco lo que no quieras cambiar.
        {heights.length > 0 &&
          ` Altura de vuelo registrada en estas imágenes: ${
            Math.round(Math.min(...heights)) === Math.round(Math.max(...heights))
              ? `${formatNumber(Math.min(...heights), 0)} m`
              : `entre ${formatNumber(Math.min(...heights), 0)} y ${formatNumber(Math.max(...heights), 0)} m`
          } sobre el despegue; orienta, pero no es la distancia al objeto.`}
        {Number.isFinite(maxDistance) && ` La cámara corrige hasta ${formatNumber(maxDistance, 0)} m.`}
      </p>
      {invalid && (
        <p class="note is-warning" role="alert">
          Hay un valor que no es un número.
        </p>
      )}
      {preview && current && (
        <p class="note cond-preview" role="status">
          En la imagen abierta, la máxima pasa de <strong>{formatTemp(preview.before.max, unit)}</strong> a <strong>{formatTemp(preview.after.max, unit)}</strong> y la
          temperatura típica de <strong>{formatTemp(preview.before.objectMedian, unit)}</strong> a <strong>{formatTemp(preview.after.objectMedian, unit)}</strong>.
        </p>
      )}
      <p class="note">
        Sin cambiar valores, también puedes{' '}
        <button
          class="link"
          type="button"
          disabled={busy || ids.length === 0}
          title="Marca estas imágenes como revisadas sin cambiar sus parámetros: deja de avisar que están de fábrica"
          onClick={() => void run(() => applyParamsTo(ids, {}), `Parámetros dados por buenos en ${count}.`)}
        >
          dar por buenos los actuales
        </button>{' '}
        o{' '}
        <button class="link" type="button" disabled={busy || ids.length === 0} onClick={() => void run(() => restoreCameraParams(ids), `Parámetros de la cámara restaurados en ${count}.`)}>
          volver a los que guardó la cámara
        </button>
        .
      </p>
      <footer class="modal-foot">
        <button class="btn btn-ghost" type="button" onClick={() => (dialog.value = null)}>
          Cancelar
        </button>
        <button class="btn btn-primary" type="button" disabled={busy || empty || invalid || ids.length === 0} onClick={() => void run(() => applyParamsTo(ids, patch), `Condiciones aplicadas a ${count}.`)}>
          Aplicar a {count}
        </button>
      </footer>
    </Modal>
  );
}

export function Dialogs() {
  switch (dialog.value) {
    case 'conditions':
      return <ConditionsDialog />;
    case 'report':
      return <ReportDialog />;
    case 'materials':
      return <MaterialsDialog />;
    case 'settings':
      return <SettingsDialog />;
    case 'about':
      return <AboutDialog />;
    case 'failures':
      return <FailuresDialog />;
    default:
      return null;
  }
}
