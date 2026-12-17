import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { LOAD_MIN, loadCorrectionState, measurableSize, pixelFootprint } from '../core/analysis';
import { PALETTES, buildPaletteLut } from '../core/palettes';
import { lineProfile, shapeIndices } from '../core/roi';
import { formatCount, formatDelta, formatNumber, formatTemp, fromUnit, toUnit, UNIT_SYMBOL, type TempUnit } from '../core/units';
import {
  applyParamsTo,
  calibrateEmissivity,
  clearMeasurements,
  detectHotspots,
  removeMeasurement,
  resetParams,
  setBackgroundCutoff,
  setFusion,
  setIgnoreBackground,
  setLoadPercent,
  setNotes,
  setParams,
  setReference,
  setVisible,
  updateMeasurement,
} from './actions';
import { Histogram, Profile } from './charts';
import { DEFAULT_TOLERANCE, type ReadingSensitivity } from '../core/uncertainty';
import { autoAlign, MIN_ALIGN_SCORE } from './align';
import { placementFor } from './viewer';
import { backgroundCutoff, criterionFor, excludesBackground, groupOf, issueText, needsConditions } from './compute';
import { IconFlame, IconStar, IconTrash, IconWarning } from './icons';
import { SEVERITY_COLORS } from './overlay';
import type { MeasurementResult } from './compute';
import {
  aligning,
  compare,
  currentDoc,
  currentVisible,
  deltas,
  dialog,
  display,
  images,
  issues,
  notify,
  panelTab,
  profile,
  range,
  refIds,
  results,
  selectedId,
  sensitivities,
  settings,
  temps,
  updateDisplay,
  visibles,
  GROUPS,
  type ImageDoc,
} from './store';

// ---------------------------------------------------------------------------------------------
// Controles

interface NumberFieldProps {
  id: string;
  label: string;
  value: number;
  decimals: number;
  suffix?: string;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
  hint?: string;
}

/** Campo numérico que acepta coma o punto decimal y confirma al salir o con Enter. */
export function NumberField({ id, label, value, decimals, suffix, min, max, onCommit, hint }: NumberFieldProps) {
  const commit = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const parsed = Number.parseFloat(input.value.replace(',', '.').replace('−', '-'));
    if (!Number.isFinite(parsed)) {
      input.value = formatNumber(value, decimals);
      return;
    }
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
    onCommit(clamped);
    input.value = formatNumber(clamped, decimals);
  };
  return (
    <label class="field" for={id} title={hint}>
      <span class="field-label">{label}</span>
      <span class="field-box">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={formatNumber(value, decimals)}
          onChange={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
        {suffix && <span class="field-suffix">{suffix}</span>}
      </span>
    </label>
  );
}

function Section({ title, children, actions }: { title: string; children: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <section class="section">
      <header class="section-head">
        <h2>{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  );
}

function Toggle({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="toggle" for={id}>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)} />
      <span>{label}</span>
    </label>
  );
}

// ---------------------------------------------------------------------------------------------
// Parámetros de medición

function ParamsSection({ doc }: { doc: ImageDoc }) {
  const unit = settings.value.unit;
  const sym = UNIT_SYMBOL[unit];
  const p = doc.params;
  const edited = (Object.keys(p) as Array<keyof typeof p>).some((k) => Math.abs(p[k] - doc.stored[k]) > 1e-6);
  const others = images.value.length - 1;
  const focal = doc.meta.focalLength;
  const pitch = settings.value.pixelPitch;
  const footprint = focal ? pixelFootprint(p.distance, focal, pitch) : NaN;
  const lrf = doc.meta.lrfDistance;
  const tempField = (key: 'reflected' | 'ambient', label: string, hint: string) => (
    <NumberField
      id={`param-${key}`}
      label={label}
      value={toUnit(p[key], unit)}
      decimals={1}
      suffix={sym}
      min={toUnit(doc.limits[key][0], unit)}
      max={toUnit(doc.limits[key][1], unit)}
      onCommit={(v) => setParams(doc.id, { [key]: fromUnit(v, unit) })}
      hint={hint}
    />
  );
  return (
    <Section
      title="Parámetros"
      actions={
        edited ? (
          <button class="link" type="button" onClick={() => resetParams(doc.id)} title="Vuelve a los valores guardados por la cámara">
            Valores del archivo
          </button>
        ) : undefined
      }
    >
      <div class="emissivity">
        <NumberField
          id="param-emissivity"
          label="Emisividad"
          value={p.emissivity}
          decimals={2}
          min={doc.limits.emissivity[0]}
          max={doc.limits.emissivity[1]}
          onCommit={(v) => setParams(doc.id, { emissivity: v })}
          hint="Qué tan bien emite radiación la superficie. Es el parámetro que más afecta la medición."
        />
        <input
          class="slider"
          type="range"
          aria-label="Emisividad"
          min={0.1}
          max={1}
          step={0.01}
          value={p.emissivity}
          onInput={(e) => setParams(doc.id, { emissivity: Number((e.currentTarget as HTMLInputElement).value) })}
        />
        <button class="btn btn-ghost btn-small" type="button" onClick={() => (dialog.value = 'materials')}>
          Materiales…
        </button>
      </div>
      <div class="grid-2">
        <NumberField
          id="param-distance"
          label="Distancia"
          value={p.distance}
          decimals={1}
          suffix="m"
          min={doc.limits.distance[0]}
          max={doc.limits.distance[1]}
          onCommit={(v) => setParams(doc.id, { distance: v })}
          hint={`Distancia al objeto. La cámara acepta de ${doc.limits.distance[0]} a ${doc.limits.distance[1]} m.`}
        />
        <NumberField
          id="param-humidity"
          label="Humedad relativa"
          value={p.humidity}
          decimals={0}
          suffix="%"
          min={doc.limits.humidity[0]}
          max={doc.limits.humidity[1]}
          onCommit={(v) => setParams(doc.id, { humidity: v })}
        />
        {tempField(
          'reflected',
          doc.ambientParam ? 'Temp. reflejada' : 'Temp. reflejada / aire',
          doc.ambientParam
            ? 'Temperatura de lo que se refleja en la superficie medida.'
            : 'Temperatura del entorno que se refleja en el objeto. En esta cámara también se usa como temperatura del aire.',
        )}
        {doc.ambientParam && tempField('ambient', 'Temp. del aire', 'Temperatura del aire entre la cámara y el objeto.')}
      </div>
      {lrf !== undefined && Math.abs(lrf - p.distance) > 0.05 && (
        <button class="hint-action" type="button" onClick={() => setParams(doc.id, { distance: lrf })}>
          Usar la distancia del telémetro: {formatNumber(lrf, 1)} m
          {lrf > doc.limits.distance[1] ? ` (se limita a ${doc.limits.distance[1]} m)` : ''}
        </button>
      )}
      {Number.isFinite(footprint) && (
        <p class="note">
          A {formatNumber(p.distance, 1)} m cada píxel cubre <strong>{formatNumber(footprint, 1)} mm</strong>. Un objeto necesita al menos{' '}
          <strong>{formatNumber(measurableSize(p.distance, focal!, pitch), 0)} mm</strong> de ancho para medirse bien; uno más angosto marca
          menos de lo real.
        </p>
      )}
      {doc.warnings.length > 0 && (
        <p class="note is-warning">
          <IconWarning />
          <span>
            {doc.warnings.includes('no-calibration')
              ? 'El archivo no trae su tabla de calibración atmosférica. Las temperaturas son aproximadas.'
              : 'Esta cámara corrige la emisividad con una tabla propia de DJI. Las temperaturas son aproximadas.'}
          </span>
        </p>
      )}
      {needsConditions(doc) && (
        <p class="note is-warning" role="status" data-testid="factory-warning">
          <IconWarning />
          <span>
            <strong>Parámetros de fábrica.</strong> Esta imagen conserva los valores con que sale la cámara, no los de la inspección. La temperatura absoluta depende
            de ellos; la diferencia entre componentes, mucho menos.
          </span>
        </p>
      )}
      <div class="param-actions">
        <button class="btn btn-ghost btn-small" type="button" onClick={() => (dialog.value = 'conditions')} title="Fija la temperatura del aire, la distancia, la humedad y la emisividad en muchas imágenes de una vez">
          Condiciones de la inspección…
        </button>
        {others > 0 && (
          <button
            class="btn btn-ghost btn-small"
            type="button"
            onClick={() => {
              const ids = images.value.filter((d) => d.id !== doc.id).map((d) => d.id);
              void applyParamsTo(ids, doc.params).then(() => notify(`Parámetros aplicados a ${ids.length} ${ids.length === 1 ? 'imagen' : 'imágenes'}.`));
            }}
          >
            Aplicar estos parámetros a las otras {others}
          </button>
        )}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Mediciones

const SHAPE_NAME = { spot: 'Punto', line: 'Línea', rect: 'Rectángulo', ellipse: 'Elipse', polygon: 'Polígono' } as const;

function MeasurementsSection({ doc }: { doc: ImageDoc }) {
  const unit = settings.value.unit;
  const list = results.value;
  const deltaMap = deltas.value;
  const issueMap = issues.value;
  const refs = refIds.value;
  // Con más de un grupo de comparación en uso, cada referencia dice de qué grupo es.
  const grouped = doc.reference.type === 'coolest' && list.some((r) => groupOf(r.m, r.value) !== 'A' && groupOf(r.m, r.value) !== null);
  const selected = list.find((r) => r.m.id === selectedId.value) ?? null;
  const refId = doc.reference.type === 'measurement' ? doc.reference.id : null;

  return (
    <Section
      title="Mediciones"
      actions={
        <div class="section-actions">
          <button
            class="btn btn-ghost btn-small"
            type="button"
            title="Marca con puntos las zonas más calientes del objeto"
            onClick={() => {
              const n = detectHotspots();
              notify(n > 0 ? `${n} ${n === 1 ? 'zona caliente marcada' : 'zonas calientes marcadas'}.` : 'No se encontraron zonas calientes nuevas.');
            }}
          >
            <IconFlame /> Detectar
          </button>
          {list.length > 0 && (
            <button class="icon-btn" type="button" title="Borrar todas las mediciones" aria-label="Borrar todas las mediciones" onClick={clearMeasurements}>
              <IconTrash />
            </button>
          )}
        </div>
      }
    >
      {list.length === 0 ? (
        <p class="empty">
          Elige una herramienta a la izquierda y marca sobre la imagen. Con <kbd>2</kbd> pones puntos; con <kbd>4</kbd>, un rectángulo.
        </p>
      ) : (
        <div class="table-wrap">
          <table class="mtable">
            <thead>
              <tr>
                <th scope="col">Med.</th>
                <th scope="col" class="num">
                  Máx.
                </th>
                <th scope="col" class="num">
                  Prom.
                </th>
                <th scope="col" class="num">
                  Mín.
                </th>
                <th scope="col" class="num">
                  ΔT
                </th>
                <th scope="col">
                  <span class="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => {
                const d = deltaMap.get(r.m.id);
                const isRef = refId === r.m.id;
                const area = r.m.shape.type !== 'spot';
                const sev = d?.classification.severity ?? 0;
                return (
                  <tr
                    key={r.m.id}
                    class={`${selectedId.value === r.m.id ? 'is-selected' : ''}`}
                    onClick={() => (selectedId.value = r.m.id)}
                    style={sev > 0 ? { '--sev': SEVERITY_COLORS[Math.min(sev, 4)] } : undefined}
                  >
                    <th scope="row">
                      <span class={`sev-stripe${sev > 0 ? ' is-on' : ''}`} />
                      {r.m.label}
                      {r.m.emissivity !== undefined && <span class="tag-eps" title={`Emisividad propia: ${formatNumber(r.m.emissivity, 2)}`}>ε</span>}
                      {issueMap.has(r.m.id) && (
                        <span class="tag-warn" role="img" aria-label="Lectura poco confiable" title={issueText(issueMap.get(r.m.id)!)}>
                          <IconWarning />
                        </span>
                      )}
                    </th>
                    <td class="num strong">{r.stats ? formatNumber(toUnit(area ? r.stats.max : r.value, unit)) : '—'}</td>
                    <td class="num">{r.stats && area ? formatNumber(toUnit(r.stats.mean, unit)) : ''}</td>
                    <td class="num">{r.stats && area ? formatNumber(toUnit(r.stats.min, unit)) : ''}</td>
                    <td class="num">
                      {refs.has(r.m.id) ? (
                        <span class="ref-chip">{grouped ? `REF ${groupOf(r.m, r.value)}` : 'REF'}</span>
                      ) : d ? (
                        formatDelta(d.delta, unit).replace(` ${UNIT_SYMBOL[unit]}`, '')
                      ) : (
                        ''
                      )}
                    </td>
                    <td class="row-actions">
                      <button
                        class={`icon-btn${isRef ? ' is-on' : ''}`}
                        type="button"
                        title={isRef ? 'Quitar como referencia' : 'Usar como referencia para ΔT'}
                        aria-label={isRef ? `Quitar ${r.m.label} como referencia` : `Usar ${r.m.label} como referencia`}
                        aria-pressed={isRef}
                        onClick={(e) => {
                          e.stopPropagation();
                          setReference(isRef ? { type: 'none' } : { type: 'measurement', id: r.m.id });
                        }}
                      >
                        <IconStar filled={isRef} />
                      </button>
                      <button
                        class="icon-btn"
                        type="button"
                        title="Borrar medición"
                        aria-label={`Borrar ${r.m.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeMeasurement(r.m.id);
                        }}
                      >
                        <IconTrash />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p class="table-unit">Temperaturas en {UNIT_SYMBOL[unit]}</p>
        </div>
      )}
      {profile.value?.hasBackground && (
        <div title="Las líneas y áreas dejan fuera los píxeles del fondo frío: así el promedio y el mínimo corresponden al objeto y no al fondo. Se activa sola únicamente cuando el fondo es cielo.">
          <Toggle
            id="m-ignore-bg"
            label={profile.value.sky ? 'Excluir el cielo de las áreas' : 'Excluir el fondo frío de las áreas'}
            checked={excludesBackground(doc, profile.value)}
            onChange={(on) => setIgnoreBackground(doc.id, on)}
          />
          {excludesBackground(doc, profile.value) && (
            <>
              <NumberField
                id="m-bg-cutoff"
                label="Es fondo lo que marca bajo"
                value={toUnit(backgroundCutoff(doc, profile.value), unit)}
                decimals={1}
                suffix={UNIT_SYMBOL[unit]}
                onCommit={(v) => setBackgroundCutoff(doc.id, fromUnit(v, unit))}
                hint="El programa propone el corte entre el cielo y el objeto. Súbelo si queda cielo dentro de las áreas (cielo nublado o cerca del horizonte); bájalo si deja fuera partes frías del objeto."
              />
              <p class="note">
                En líneas y áreas quedan fuera ese fondo y los bordes mezclados con él. La máxima no cambia.{' '}
                {doc.backgroundCutoff !== null && (
                  <button class="link" type="button" onClick={() => setBackgroundCutoff(doc.id, null)}>
                    Volver al umbral automático ({formatTemp(profile.value.cutoff, unit)})
                  </button>
                )}
              </p>
            </>
          )}
        </div>
      )}
      {selected && (
        <div class="detail">
          <div class="detail-head">
            <label class="field field-inline" for="m-label">
              <span class="sr-only">Etiqueta</span>
              <input
                id="m-label"
                class="label-input"
                type="text"
                maxLength={12}
                value={selected.m.label}
                onChange={(e) => {
                  const v = (e.currentTarget as HTMLInputElement).value.trim();
                  if (v) updateMeasurement(selected.m.id, { label: v });
                }}
              />
            </label>
            <span class="detail-type">{SHAPE_NAME[selected.m.shape.type]}</span>
            {deltaMap.get(selected.m.id) && (
              <span class="sev-chip" style={{ '--sev': SEVERITY_COLORS[Math.min(deltaMap.get(selected.m.id)!.classification.severity, 4)] }}>
                {deltaMap.get(selected.m.id)!.classification.label}
              </span>
            )}
          </div>
          {selected.stats && (
            <dl class="stats">
              {selected.m.shape.type === 'spot' ? (
                <>
                  <div>
                    <dt>Temperatura</dt>
                    <dd>{formatTemp(selected.value, unit, 2)}</dd>
                  </div>
                  <div>
                    <dt>Posición</dt>
                    <dd>
                      x {Math.floor(selected.m.shape.x)} · y {Math.floor(selected.m.shape.y)}
                    </dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>Máxima</dt>
                    <dd>{formatTemp(selected.stats.max, unit, 2)}</dd>
                  </div>
                  <div>
                    <dt>Promedio</dt>
                    <dd>{formatTemp(selected.stats.mean, unit, 2)}</dd>
                  </div>
                  <div>
                    <dt>Mínima</dt>
                    <dd>{formatTemp(selected.stats.min, unit, 2)}</dd>
                  </div>
                  <div>
                    <dt>Desv. estándar</dt>
                    <dd>{formatNumber(selected.stats.std * (unit === 'F' ? 1.8 : 1), 2)}</dd>
                  </div>
                  <div>
                    <dt>Píxeles</dt>
                    <dd>{formatCount(selected.stats.count)}</dd>
                  </div>
                </>
              )}
            </dl>
          )}
          {issueMap.has(selected.m.id) && (
            <p class="note is-warning" role="status" data-testid="pixel-warning">
              <IconWarning />
              <span>{issueText(issueMap.get(selected.m.id)!)} Acércate más o usa el zoom térmico.</span>
            </p>
          )}
          <Uncertainty s={sensitivities.value.get(selected.m.id)} unit={unit} />
          {deltaMap.get(selected.m.id) && (
            <p class="note">
              {deltaMap.get(selected.m.id)!.corrected !== null && (
                <>
                  A plena carga: <strong>{formatDelta(deltaMap.get(selected.m.id)!.corrected!, unit)}</strong> (estimado).{' '}
                </>
              )}
              {deltaMap.get(selected.m.id)!.classification.action}
            </p>
          )}
          <div class="detail-row">
            <Toggle
              id="m-own-eps"
              label="Emisividad propia"
              checked={selected.m.emissivity !== undefined}
              onChange={(on) => updateMeasurement(selected.m.id, { emissivity: on ? doc.params.emissivity : undefined })}
            />
            {selected.m.emissivity !== undefined && (
              <NumberField
                id="m-eps"
                label=""
                value={selected.m.emissivity}
                decimals={2}
                min={doc.limits.emissivity[0]}
                max={1}
                onCommit={(v) => updateMeasurement(selected.m.id, { emissivity: v })}
              />
            )}
          </div>
          <KnownTemperature key={selected.m.id} result={selected} />
          {doc.reference.type === 'coolest' && (
            <div class="detail-row">
              <span class="field-label" title="Las mediciones de un mismo grupo se comparan entre sí. Usa un grupo por tipo de pieza: las tres cadenas de aisladores en uno, los tres conectores en otro.">
                Grupo de comparación
              </span>
              <div class="seg" role="radiogroup" aria-label="Grupo de comparación">
                {[...GROUPS, null].map((g) => {
                  const on = groupOf(selected.m, selected.value) === g;
                  return (
                    <button
                      key={g ?? 'fuera'}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      class={`chip${on ? ' is-on' : ''}`}
                      title={g === null ? 'No se compara con las demás (por ejemplo, un punto sobre el cielo)' : `Se compara con las demás mediciones del grupo ${g}`}
                      onClick={() => updateMeasurement(selected.m.id, { group: g })}
                    >
                      {g ?? 'Fuera'}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {selected.m.shape.type === 'spot' && (
            <div class="detail-row">
              <span class="field-label">Tamaño del punto</span>
              <div class="seg" role="radiogroup" aria-label="Tamaño del punto">
                {[0, 1, 2].map((radius) => {
                  const shape = selected.m.shape;
                  const on = shape.type === 'spot' && shape.radius === radius;
                  return (
                    <button
                      key={radius}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      class={`chip${on ? ' is-on' : ''}`}
                      title={radius === 0 ? 'Lee un solo píxel' : `Promedia ${radius * 2 + 1}×${radius * 2 + 1} píxeles: menos ruido`}
                      onClick={() => shape.type === 'spot' && updateMeasurement(selected.m.id, { shape: { ...shape, radius } })}
                    >
                      {radius === 0 ? '1 px' : `${radius * 2 + 1}×${radius * 2 + 1}`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <label class="field" for="m-note">
            <span class="field-label">Nota</span>
            <input
              id="m-note"
              type="text"
              class="text-input"
              placeholder="Por ejemplo: grampa fase R"
              value={selected.m.note ?? ''}
              onChange={(e) => updateMeasurement(selected.m.id, { note: (e.currentTarget as HTMLInputElement).value })}
            />
          </label>
        </div>
      )}
    </Section>
  );
}

/** Rango de una lectura si sus parámetros están algo errados, con el detalle por parámetro. */
function Uncertainty({ s, unit }: { s: ReadingSensitivity | undefined; unit: TempUnit }) {
  if (!s || !Number.isFinite(s.low) || !Number.isFinite(s.high)) return null;
  const f = unit === 'F' ? 1.8 : 1;
  const swing = ([low, high]: [number, number]) => {
    const a = (low - s.value) * f;
    const b = (high - s.value) * f;
    const sign = (v: number) => `${v >= 0 ? '+' : '\u2212'}${formatNumber(Math.abs(v), 1)}`;
    return `${sign(a)} / ${sign(b)}`;
  };
  const t = DEFAULT_TOLERANCE;
  return (
    <details class="uncert">
      <summary>
        Entre <strong>{formatTemp(s.low, unit)}</strong> y <strong>{formatTemp(s.high, unit)}</strong> si los parámetros están algo errados
      </summary>
      <table class="uncert-table">
        <thead>
          <tr>
            <th scope="col">Si cambia</th>
            <th scope="col" class="num">
              La lectura cambia ({UNIT_SYMBOL[unit]})
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Emisividad ±{formatNumber(t.emissivity, 2)}</th>
            <td class="num">{swing(s.emissivity)}</td>
          </tr>
          <tr>
            <th scope="row">Temp. reflejada ±{formatNumber(t.reflected * f, 0)} {UNIT_SYMBOL[unit]}</th>
            <td class="num">{swing(s.reflected)}</td>
          </tr>
          <tr>
            <th scope="row">Distancia ±{formatNumber(t.distanceFraction * 100, 0)} %</th>
            <td class="num">{swing(s.distance)}</td>
          </tr>
          <tr>
            <th scope="row">Humedad ±{formatNumber(t.humidity, 0)} puntos</th>
            <td class="num">{swing(s.humidity)}</td>
          </tr>
        </tbody>
      </table>
      <p class="note">
        Cada fila muestra el efecto de bajar y de subir ese parámetro. El rango de arriba combina los cuatro. No incluye la exactitud propia de la cámara (±2 °C
        según DJI).
      </p>
    </details>
  );
}

/** Un umbral de ΔT tal como es: sin decimales si es entero, con uno si no (2,5 no se muestra como 3). */
function threshold(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return formatNumber(rounded, Number.isInteger(rounded) ? 0 : 1);
}

/** Ajusta la emisividad de una medición para que marque una temperatura conocida (método de la cinta). */
function KnownTemperature({ result }: { result: MeasurementResult }) {
  const unit = settings.value.unit;
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  if (!result.stats) return null;
  const shape = result.m.shape;
  // En un punto se ajusta su lectura (el promedio de su bloque); en una línea o área, su píxel más caliente.
  const at = shape.type === 'spot' ? { x: shape.x, y: shape.y } : { x: result.stats.maxAt.x + 0.5, y: result.stats.maxAt.y + 0.5 };
  const apply = () => {
    const known = Number.parseFloat(value.replace(',', '.').replace('\u2212', '-'));
    if (!Number.isFinite(known)) return;
    const emissivity = calibrateEmissivity(result.m.id, fromUnit(known, unit), at);
    if (emissivity === null) {
      notify('Ninguna emisividad entre 0,10 y 1,00 da esa temperatura en este punto. Revisa la temperatura reflejada.', 'error');
    } else {
      notify(`Emisividad de ${result.m.label} ajustada a ${formatNumber(emissivity, 3)}.`);
      setOpen(false);
      setValue('');
    }
  };
  if (!open) {
    return (
      <button class="link" type="button" onClick={() => setOpen(true)} title="Si conoces la temperatura real de este punto (termómetro de contacto, cinta de emisividad conocida), calcula la emisividad del material.">
        Ajustar la emisividad a una temperatura conocida…
      </button>
    );
  }
  return (
    <div class="known">
      <label class="field" for="known-temp">
        <span class="field-label">Temperatura real {shape.type === 'spot' ? 'del punto' : 'del máximo del área'}</span>
        <span class="field-box">
          <input id="known-temp" type="text" inputMode="decimal" value={value} onInput={(e) => setValue((e.currentTarget as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && apply()} />
          <span class="field-suffix">{UNIT_SYMBOL[unit]}</span>
        </span>
      </label>
      <button class="btn btn-primary btn-small" type="button" onClick={apply}>
        Calcular
      </button>
      <button class="btn btn-ghost btn-small" type="button" onClick={() => setOpen(false)}>
        Cancelar
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Referencia y severidad

function ReferenceSection({ doc }: { doc: ImageDoc }) {
  const unit = settings.value.unit;
  const ref = doc.reference;
  const list = results.value;
  const criterion = criterionFor(ref, settings.value);
  const value = ref.type === 'measurement' ? `m:${ref.id}` : ref.type;
  const onChange = (e: Event) => {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v === 'none') setReference({ type: 'none' });
    else if (v === 'coolest') setReference({ type: 'coolest' });
    else if (v === 'ambient') setReference({ type: 'ambient' });
    else if (v === 'manual') setReference({ type: 'manual', value: doc.params.reflected });
    else setReference({ type: 'measurement', id: v.slice(2) });
  };
  return (
    <Section title="Diferencia de temperatura (ΔT)">
      <label class="field" for="ref-select">
        <span class="field-label">Comparar contra</span>
        <select id="ref-select" class="select" value={value} onChange={onChange}>
          <option value="none">Sin referencia</option>
          <option value="coolest">La más fría de las mediciones (comparar fases)</option>
          {list.map((r) => (
            <option key={r.m.id} value={`m:${r.m.id}`}>
              {`Medición ${r.m.label} (componente similar)`}
            </option>
          ))}
          <option value="ambient">{`Temperatura ambiente (${formatTemp(doc.ambientParam ? doc.params.ambient : doc.params.reflected, unit)})`}</option>
          <option value="manual">Un valor que ingreso</option>
        </select>
      </label>
      {ref.type === 'coolest' && (
        <p class="note" data-testid="phases-note">
          {refIds.value.size === 0
            ? 'Marca la misma pieza en cada fase (al menos dos mediciones): cada una se compara con la más fría.'
            : 'Cada medición se compara con la más fría de su grupo. Para comparar por separado piezas distintas, o dejar una medición fuera, elige su grupo en el detalle de la medición.'}
        </p>
      )}
      {ref.type === 'manual' && (
        <NumberField
          id="ref-manual"
          label="Temperatura de referencia"
          value={toUnit(ref.value, unit)}
          decimals={1}
          suffix={UNIT_SYMBOL[unit]}
          onCommit={(v) => setReference({ type: 'manual', value: fromUnit(v, unit) })}
        />
      )}
      {ref.type !== 'none' && (
        <div class="load">
          <label class="field" for="load-percent" title="Si la inspección se hizo con el circuito a carga parcial, la diferencia de temperatura se lleva a plena carga para clasificarla.">
            <span class="field-label">Carga durante la inspección</span>
            <span class="field-box">
              <input
                id="load-percent"
                type="text"
                inputMode="decimal"
                placeholder="sin informar"
                value={doc.loadPercent === null ? '' : formatNumber(doc.loadPercent, 0)}
                onChange={(e) => {
                  const v = Number.parseFloat((e.currentTarget as HTMLInputElement).value.replace(',', '.'));
                  setLoadPercent(doc.id, Number.isFinite(v) && v > 0 ? Math.min(150, v) : null);
                }}
              />
              <span class="field-suffix">% de la nominal</span>
            </span>
          </label>
          {doc.loadPercent !== null && (
            <p class={`note${loadCorrectionState(doc.loadPercent) === 'too-low' ? ' is-warning' : ''}`}>
              {loadCorrectionState(doc.loadPercent) === 'too-low'
                ? `Con menos de ${LOAD_MIN} % de carga no se estima el ΔT a plena carga: la severidad usa lo medido y puede estar subestimada. Conviene repetir la inspección con más carga.`
                : loadCorrectionState(doc.loadPercent) === 'applied'
                  ? `La severidad se evalúa con el ΔT estimado a plena carga: ΔT × (100 / ${formatNumber(doc.loadPercent, 0)})^${formatNumber(settings.value.loadExponent, 1)}.`
                  : 'A plena carga o sobre ella no se corrige: la severidad usa el ΔT medido.'}
            </p>
          )}
        </div>
      )}
      {ref.type !== 'none' && (
        <div class="criterion">
          <p class="criterion-name">{criterion.name}</p>
          <ul class="legend">
            <li>
              <span class="dot" style={{ background: SEVERITY_COLORS[0] }} />
              <span>Normal</span>
              <span class="legend-range">bajo {threshold(criterion.normalBelow * (unit === 'F' ? 1.8 : 1))}</span>
            </li>
            {criterion.levels.map((level, i) => {
              const from = i === 0 ? criterion.normalBelow : criterion.levels[i - 1].upTo;
              const f = unit === 'F' ? 1.8 : 1;
              return (
                <li key={level.label + i}>
                  <span class="dot" style={{ background: SEVERITY_COLORS[i + 1] }} />
                  <span>{level.label}</span>
                  <span class="legend-range">
                    {Number.isFinite(level.upTo) ? `${threshold(from * f)} a ${threshold(level.upTo * f)}` : `sobre ${threshold(from * f)}`}
                  </span>
                </li>
              );
            })}
          </ul>
          <p class="note">Umbrales en {UNIT_SYMBOL[unit]} de diferencia. Verifícalos contra el estándar de tu empresa.</p>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Gráfico: histograma de la imagen o de la región seleccionada, o perfil de una línea

function ChartSection({ doc }: { doc: ImageDoc }) {
  const t = temps.value;
  const unit = settings.value.unit;
  const selected = results.value.find((r) => r.m.id === selectedId.value) ?? null;
  const shape = selected?.m.shape ?? null;
  const r = range.value;
  const focal = doc.meta.focalLength;
  const indices = useMemo(
    () => (shape && shape.type !== 'spot' && shape.type !== 'line' ? shapeIndices(shape, doc.width, doc.height) : undefined),
    [shape, doc.width, doc.height],
  );
  const profile = useMemo(() => (t && shape?.type === 'line' ? lineProfile(t, doc.width, doc.height, shape) : null), [t, shape, doc.width, doc.height]);
  if (!t) return null;
  if (profile && selected) {
    const mm = focal ? pixelFootprint(doc.params.distance, focal, settings.value.pixelPitch) : undefined;
    return (
      <Section title={`Perfil de ${selected.m.label}`}>
        <Profile distance={profile.distance} temp={profile.temp} unit={unit} mmPerPixel={Number.isFinite(mm) ? mm : undefined} />
      </Section>
    );
  }
  const stats = indices && selected?.stats ? selected.stats : null;
  return (
    <Section title={stats && selected ? `Distribución en ${selected.m.label}` : 'Distribución de temperaturas'}>
      <Histogram temps={t} indices={indices} min={stats ? stats.min : r.min} max={stats ? Math.max(stats.max, stats.min + 0.1) : r.max} unit={unit} />
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Imagen: paleta, isoterma y opciones de vista

function gradientOf(id: string, invert: boolean): string {
  const lut = buildPaletteLut(PALETTES.find((p) => p.id === id) ?? PALETTES[0], invert);
  const stops: string[] = [];
  for (let i = 0; i <= 12; i++) {
    const v = lut[Math.round((i / 12) * 255)];
    stops.push(`rgb(${v & 0xff},${(v >> 8) & 0xff},${(v >> 16) & 0xff})`);
  }
  return `linear-gradient(to right, ${stops.join(',')})`;
}

function PaletteSection() {
  const d = display.value;
  return (
    <Section title="Paleta">
      <div class="palettes" role="radiogroup" aria-label="Paleta de color">
        {PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={d.paletteId === p.id}
            class={`palette${d.paletteId === p.id ? ' is-on' : ''}`}
            onClick={() => updateDisplay({ paletteId: p.id })}
          >
            <span class="palette-swatch" style={{ background: gradientOf(p.id, d.invert) }} />
            <span class="palette-name">{p.name}</span>
          </button>
        ))}
      </div>
      <Toggle id="pal-invert" label="Invertir la paleta" checked={d.invert} onChange={(invert) => updateDisplay({ invert })} />
    </Section>
  );
}

function IsothermSection() {
  const d = display.value;
  const unit = settings.value.unit;
  const iso = d.isotherm;
  const sym = UNIT_SYMBOL[unit];
  const set = (patch: Partial<typeof iso>) => updateDisplay({ isotherm: { ...iso, ...patch } });
  return (
    <Section title="Isoterma">
      <Toggle
        id="iso-on"
        label="Resaltar un rango de temperatura"
        checked={d.isothermOn}
        onChange={(on) => {
          if (on) {
            // parte en el 25 % superior de la escala actual
            const r = range.value;
            const high = r.max - (r.max - r.min) * 0.25;
            updateDisplay({ isothermOn: true, isotherm: { ...iso, high, low: Math.min(iso.low, high - 1) } });
          } else updateDisplay({ isothermOn: false });
        }}
      />
      {d.isothermOn && (
        <>
          <div class="seg" role="radiogroup" aria-label="Qué resaltar">
            {(
              [
                ['above', 'Sobre'],
                ['between', 'Entre'],
                ['below', 'Bajo'],
              ] as const
            ).map(([mode, label]) => (
              <button key={mode} type="button" role="radio" aria-checked={iso.mode === mode} class={`chip${iso.mode === mode ? ' is-on' : ''}`} onClick={() => set({ mode })}>
                {label}
              </button>
            ))}
          </div>
          <div class="grid-2">
            {iso.mode !== 'above' && (
              <NumberField
                id="iso-low"
                label={iso.mode === 'below' ? 'Bajo' : 'Desde'}
                value={toUnit(iso.low, unit)}
                decimals={1}
                suffix={sym}
                onCommit={(v) => set({ low: fromUnit(v, unit), high: iso.mode === 'between' ? Math.max(iso.high, fromUnit(v, unit) + 0.1) : iso.high })}
              />
            )}
            {iso.mode !== 'below' && (
              <NumberField
                id="iso-high"
                label={iso.mode === 'above' ? 'Sobre' : 'Hasta'}
                value={toUnit(iso.high, unit)}
                decimals={1}
                suffix={sym}
                onCommit={(v) => set({ high: fromUnit(v, unit), low: iso.mode === 'between' ? Math.min(iso.low, fromUnit(v, unit) - 0.1) : iso.low })}
              />
            )}
          </div>
          <div class="seg" role="radiogroup" aria-label="Estilo del resaltado">
            <button type="button" role="radio" aria-checked={iso.style === 'gray-rest'} class={`chip${iso.style === 'gray-rest' ? ' is-on' : ''}`} onClick={() => set({ style: 'gray-rest' })}>
              Resto en gris
            </button>
            <button type="button" role="radio" aria-checked={iso.style === 'solid'} class={`chip${iso.style === 'solid' ? ' is-on' : ''}`} onClick={() => set({ style: 'solid' })}>
              Color sólido
            </button>
          </div>
        </>
      )}
    </Section>
  );
}

function FusionSection({ doc }: { doc: ImageDoc }) {
  const visible = currentVisible.value;
  const d = display.value;
  const mode = compare.value;
  const [aligningAuto, setAligningAuto] = useState(false);
  if (!visible) return null;
  const alignAuto = async () => {
    const t = temps.peek();
    if (!t) return;
    setAligningAuto(true);
    try {
      // Parte de la estimación de las cámaras, no de un ajuste manual anterior.
      const result = await autoAlign(doc, visible, t, placementFor({ ...doc, fusion: null }, visible));
      if (result.score < MIN_ALIGN_SCORE) {
        notify(`No se encontró un calce claro entre los contornos de la foto y de la termografía (coincidencia: ${Math.round(result.score * 100)} %). Alinéala a mano.`, 'error');
      } else {
        setFusion(doc.id, result.placement);
        notify(`Foto alineada con la termografía (coincidencia de contornos: ${Math.round(result.score * 100)} %).`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo alinear la foto.', 'error');
    } finally {
      setAligningAuto(false);
    }
  };
  const setMode = (m: typeof mode) => {
    compare.value = m;
    if (m !== 'fusion') aligning.value = false;
  };
  return (
    <Section title="Foto visible">
      <div class="seg" role="radiogroup" aria-label="Cómo mostrar la foto visible">
        {(
          [
            ['thermal', 'Solo térmica'],
            ['split', 'Al lado'],
            ['fusion', 'Fusión'],
          ] as const
        ).map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} class={`chip${mode === m ? ' is-on' : ''}`} onClick={() => setMode(m)}>
            {label}
          </button>
        ))}
      </div>
      {mode === 'fusion' && (
        <>
          <Toggle id="fusion-hot" label="Mostrar solo lo caliente sobre la foto" checked={d.fusionHotOnly} onChange={(fusionHotOnly) => updateDisplay({ fusionHotOnly })} />
          {d.fusionHotOnly ? (
            <label class="field" for="fusion-from">
              <span class="field-label">Desde el {Math.round(d.fusionHotFrom * 100)} % de la escala</span>
              <input id="fusion-from" class="slider" type="range" min={0} max={0.95} step={0.01} value={d.fusionHotFrom} onInput={(e) => updateDisplay({ fusionHotFrom: Number((e.currentTarget as HTMLInputElement).value) })} />
            </label>
          ) : (
            <label class="field" for="fusion-opacity">
              <span class="field-label">Opacidad de la termografía: {Math.round(d.fusionOpacity * 100)} %</span>
              <input id="fusion-opacity" class="slider" type="range" min={0.05} max={1} step={0.01} value={d.fusionOpacity} onInput={(e) => updateDisplay({ fusionOpacity: Number((e.currentTarget as HTMLInputElement).value) })} />
            </label>
          )}
          <button id="fusion-auto" class="btn btn-ghost btn-small" type="button" disabled={aligningAuto} onClick={() => void alignAuto()} title="Busca el mejor calce entre los contornos de la foto y los de la termografía">
            {aligningAuto ? 'Alineando…' : 'Alinear automáticamente'}
          </button>
          <Toggle id="fusion-align" label="Alinear la foto con el mouse" checked={aligning.value} onChange={(on) => (aligning.value = on)} />
          {doc.fusion && (
            <button class="link" type="button" onClick={() => setFusion(doc.id, null)}>
              Volver a la alineación estimada
            </button>
          )}
          <p class="note">
            La posición inicial se estima con las focales de las dos cámaras. «Alinear automáticamente» la corrige buscando dónde calzan los contornos de las dos
            imágenes; si no queda bien, ajústala a mano. La alineación se guarda con la imagen.
          </p>
        </>
      )}
    </Section>
  );
}

function ViewSection() {
  const d = display.value;
  return (
    <Section title="Vista">
      <Toggle id="view-labels" label="Mostrar etiquetas de las mediciones" checked={d.showLabels} onChange={(showLabels) => updateDisplay({ showLabels })} />
      <Toggle id="view-extremes" label="Marcar máximo y mínimo de cada área" checked={d.showExtremes} onChange={(showExtremes) => updateDisplay({ showExtremes })} />
      <Toggle id="view-smooth" label="Suavizar al ampliar" checked={d.smooth} onChange={(smooth) => updateDisplay({ smooth })} />
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Datos de captura y notas

function dateText(iso: string | undefined): string {
  if (!iso) return '—';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}:${m[6]}` : iso;
}

function MetaSection({ doc }: { doc: ImageDoc }) {
  const m = doc.meta;
  const unit = settings.value.unit;
  const rows: Array<[string, ComponentChildren]> = [
    ['Archivo', doc.name],
    ['Fecha de captura', dateText(m.dateTime)],
    ['Cámara', [m.make, m.model].filter(Boolean).join(' ') || '—'],
    ['Resolución térmica', `${doc.width} × ${doc.height}`],
  ];
  if (m.serial) rows.push(['N.º de serie', m.serial]);
  if (m.software) rows.push(['Firmware', m.software]);
  if (m.focalLength) rows.push(['Distancia focal', `${formatNumber(m.focalLength, 1)} mm`]);
  if (m.gps) {
    const q = `${m.gps.latitude.toFixed(6)},${m.gps.longitude.toFixed(6)}`;
    rows.push([
      'Posición',
      <a key="gps" href={`https://www.google.com/maps?q=${q}`} target="_blank" rel="noreferrer">
        {formatNumber(m.gps.latitude, 6)}; {formatNumber(m.gps.longitude, 6)}
      </a>,
    ]);
  }
  if (m.absoluteAltitude !== undefined) rows.push(['Altitud', `${formatNumber(m.absoluteAltitude, 1)} m s. n. m.`]);
  if (m.relativeAltitude !== undefined) rows.push(['Altura de vuelo', `${formatNumber(m.relativeAltitude, 1)} m`]);
  if (m.gimbal) rows.push(['Gimbal', `inclinación ${formatNumber(m.gimbal.pitch, 1)}° · rumbo ${formatNumber(m.gimbal.yaw, 1)}°`]);
  if (m.lrfDistance !== undefined) rows.push(['Telémetro láser', `${formatNumber(m.lrfDistance, 1)} m`]);
  rows.push([
    'Guardado por la cámara',
    `ε ${formatNumber(doc.stored.emissivity, 2)} · ${formatNumber(doc.stored.distance, 1)} m · ${formatNumber(doc.stored.humidity, 0)} % · ${formatTemp(doc.stored.reflected, unit)}`,
  ]);
  if (doc.summary) {
    rows.push(['Máxima de la imagen', formatTemp(doc.summary.max, unit)]);
    rows.push(['Mínima de la imagen', formatTemp(doc.summary.min, unit)]);
  }
  return (
    <Section title="Datos de captura">
      <dl class="meta">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function VisibleSection({ doc }: { doc: ImageDoc }) {
  const list = visibles.value;
  if (list.length === 0) return null;
  return (
    <Section title="Foto visible">
      <label class="field" for="visible-select">
        <span class="field-label">Asociada a esta termografía</span>
        <select id="visible-select" class="select" value={doc.visibleId ?? ''} onChange={(e) => setVisible(doc.id, (e.currentTarget as HTMLSelectElement).value || null)}>
          <option value="">Ninguna</option>
          {list.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </label>
    </Section>
  );
}

function NotesSection({ doc }: { doc: ImageDoc }) {
  return (
    <Section title="Observaciones">
      <label class="field" for="notes">
        <span class="sr-only">Observaciones de la imagen</span>
        <textarea
          id="notes"
          class="textarea"
          rows={5}
          placeholder="Lo que quieras dejar registrado en el informe: equipo, condición, carga, clima…"
          value={doc.notes}
          onChange={(e) => setNotes(doc.id, (e.currentTarget as HTMLTextAreaElement).value)}
        />
      </label>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------

const TABS = [
  { id: 'measure', label: 'Medir' },
  { id: 'image', label: 'Imagen' },
  { id: 'data', label: 'Datos' },
] as const;

export function SidePanel() {
  const doc = currentDoc.value;
  const tab = panelTab.value;
  return (
    <aside class="panel" aria-label="Panel de análisis">
      <div class="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} class={`tab${tab === t.id ? ' is-on' : ''}`} onClick={() => (panelTab.value = t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div class="panel-body" role="tabpanel">
        {!doc ? (
          <p class="empty">Abre una termografía para empezar.</p>
        ) : tab === 'measure' ? (
          <>
            <ParamsSection doc={doc} />
            <MeasurementsSection doc={doc} />
            <ReferenceSection doc={doc} />
            <ChartSection doc={doc} />
          </>
        ) : tab === 'image' ? (
          <>
            <PaletteSection />
            <IsothermSection />
            <FusionSection doc={doc} />
            <ViewSection />
          </>
        ) : (
          <>
            <MetaSection doc={doc} />
            <VisibleSection doc={doc} />
            <NotesSection doc={doc} />
          </>
        )}
      </div>
    </aside>
  );
}
