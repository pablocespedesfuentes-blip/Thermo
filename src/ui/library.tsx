import { useMemo, useState } from 'preact/hooks';
import { compareNames } from '../core/files';
import { deltaToUnit, formatDelta, formatNumber, formatTemp, toUnit, UNIT_SYMBOL } from '../core/units';
import { applyParamsTo, detectHotspotsAll, openImage, removeImages } from './actions';
import { exportBatchCsv, exportWorkbook } from './exports';
import { needsConditions } from './compute';
import { IconDownload, IconFlame, IconReport, IconTrash, IconWarning } from './icons';
import { checked, currentDoc, dialog, images, notify, settings, view, type ImageDoc } from './store';

type SortKey = 'name' | 'date' | 'max' | 'excess' | 'measurements';

function dateText(iso: string | undefined): string {
  if (!iso) return '—';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` : iso;
}

const parse = (text: string) => Number.parseFloat(text.replace(',', '.'));

/** Vista de lote: todas las imágenes abiertas en una tabla, con filtro, orden y acciones en conjunto. */
export function Library() {
  const unit = settings.value.unit;
  const sym = UNIT_SYMBOL[unit];
  const [query, setQuery] = useState('');
  const [minTemp, setMinTemp] = useState('');
  const [minExcess, setMinExcess] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const all = images.value;
  const selected = checked.value;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const threshold = parse(minTemp);
    const excess = parse(minExcess);
    const filtered = all.filter((d) => {
      if (q && !d.name.toLowerCase().includes(q) && !d.notes.toLowerCase().includes(q)) return false;
      if (Number.isFinite(threshold) && !(d.summary && toUnit(d.summary.max, unit) >= threshold)) return false;
      if (Number.isFinite(excess) && !(d.summary && deltaToUnit(d.summary.excess, unit) >= excess)) return false;
      return true;
    });
    const value = (d: ImageDoc): string | number => {
      if (sort.key === 'name') return d.name;
      if (sort.key === 'date') return d.meta.dateTime ?? '';
      if (sort.key === 'max') return d.summary?.max ?? -Infinity;
      if (sort.key === 'excess') return d.summary?.excess ?? -Infinity;
      return d.measurements.length;
    };
    return [...filtered].sort((a, b) => {
      if (sort.key === 'name') return compareNames(a.name, b.name) * sort.dir;
      const va = value(a);
      const vb = value(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [all, query, minTemp, minExcess, sort, unit]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    checked.value = next;
  };
  const allChecked = rows.length > 0 && rows.every((d) => selected.has(d.id));
  const toggleAll = () => {
    checked.value = allChecked ? new Set() : new Set(rows.map((d) => d.id));
  };
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' || key === 'date' ? 1 : -1 }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : '');
  const ids = [...selected].filter((id) => all.some((d) => d.id === id));
  const current = currentDoc.value;
  const open = (id: string) => {
    openImage(id);
    view.value = 'analysis';
  };

  const factory = all.filter((d) => needsConditions(d)).length;

  return (
    <div class="library">
      {factory > 0 && (
        <div class="library-banner" role="status" data-testid="factory-banner">
          <IconWarning />
          <span>
            <strong>
              {factory === all.length ? (factory === 1 ? 'La imagen sigue' : `Las ${factory} imágenes siguen`) : `${factory} de ${all.length} imágenes siguen`} con los
              parámetros de fábrica de la cámara.
            </strong>{' '}
            Las temperaturas absolutas no corresponden todavía a las condiciones de la inspección.
          </span>
          <button class="btn btn-primary btn-small" type="button" onClick={() => (dialog.value = 'conditions')}>
            Fijar las condiciones
          </button>
        </div>
      )}
      <div class="library-bar">
        <label class="field field-inline" for="lib-search">
          <span class="sr-only">Buscar por nombre u observación</span>
          <input id="lib-search" class="text-input" type="search" placeholder="Buscar por nombre u observación" value={query} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <label class="field field-inline" for="lib-min">
          <span class="field-label">Máxima desde</span>
          <span class="field-box">
            <input id="lib-min" type="text" inputMode="decimal" value={minTemp} onInput={(e) => setMinTemp((e.currentTarget as HTMLInputElement).value)} />
            <span class="field-suffix">{sym}</span>
          </span>
        </label>
        <label class="field field-inline" for="lib-excess" title="Exceso: cuánto supera el punto más caliente a la temperatura típica del objeto en la misma imagen. Sirve para encontrar rápido las imágenes con algo anormal.">
          <span class="field-label">Exceso desde</span>
          <span class="field-box">
            <input id="lib-excess" type="text" inputMode="decimal" value={minExcess} onInput={(e) => setMinExcess((e.currentTarget as HTMLInputElement).value)} />
            <span class="field-suffix">{sym}</span>
          </span>
        </label>
        <span class="library-count">
          {rows.length} de {all.length} {all.length === 1 ? 'imagen' : 'imágenes'}
          {ids.length > 0 && ` · ${ids.length} marcadas`}
        </span>
        <div class="library-actions">
          <button
            class="btn btn-ghost"
            type="button"
            title="Marca con puntos las zonas más calientes de cada imagen que todavía no tiene mediciones"
            onClick={() =>
              void detectHotspotsAll().then(({ examined, touched }) =>
                notify(
                  examined === 0
                    ? 'No había imágenes sin mediciones.'
                    : touched === 0
                      ? `No se encontraron zonas calientes en ${examined === 1 ? 'la imagen revisada' : `las ${examined} imágenes revisadas`}.`
                      : `Zonas calientes marcadas en ${touched} ${touched === 1 ? 'imagen' : 'imágenes'}.`,
                ),
              )
            }
          >
            <IconFlame /> Detectar en todas
          </button>
          <button class="btn btn-ghost" type="button" onClick={() => (dialog.value = 'conditions')} title="Fija la temperatura del aire, la distancia, la humedad y la emisividad en muchas imágenes de una vez">
            Condiciones
          </button>
          <button
            class="btn btn-ghost"
            type="button"
            disabled={ids.length === 0 || !current}
            title="Copia los parámetros de la imagen abierta a las marcadas"
            onClick={() => current && void applyParamsTo(ids.filter((id) => id !== current.id), current.params).then(() => notify('Parámetros aplicados a las imágenes marcadas.'))}
          >
            Aplicar parámetros
          </button>
          <button class="btn btn-ghost" type="button" onClick={() => void exportWorkbook(ids.length ? ids : undefined)} title="Libro Excel con el resumen y todas las mediciones">
            <IconDownload /> Excel
          </button>
          <button class="btn btn-ghost" type="button" onClick={() => void exportBatchCsv(ids.length ? ids : undefined)}>
            CSV
          </button>
          <button class="btn btn-primary" type="button" disabled={all.length === 0} onClick={() => (dialog.value = 'report')}>
            <IconReport /> Informe
          </button>
          <button class="icon-btn" type="button" disabled={ids.length === 0} title="Quitar las imágenes marcadas (no borra los archivos)" aria-label="Quitar las imágenes marcadas" onClick={() => removeImages(ids)}>
            <IconTrash />
          </button>
        </div>
      </div>
      <div class="library-table">
        <table>
          <thead>
            <tr>
              <th scope="col" class="check">
                <input type="checkbox" aria-label="Marcar todas" checked={allChecked} onChange={toggleAll} />
              </th>
              <th scope="col">
                <span class="sr-only">Miniatura</span>
              </th>
              <th scope="col">
                <button type="button" class="th-sort" onClick={() => sortBy('name')}>
                  Imagen{arrow('name')}
                </button>
              </th>
              <th scope="col">
                <button type="button" class="th-sort" onClick={() => sortBy('date')}>
                  Fecha{arrow('date')}
                </button>
              </th>
              <th scope="col" class="num">
                <button type="button" class="th-sort" onClick={() => sortBy('max')}>
                  Máxima{arrow('max')}
                </button>
              </th>
              <th scope="col" class="num">
                Típica
              </th>
              <th scope="col" class="num">
                <button type="button" class="th-sort" onClick={() => sortBy('excess')}>
                  Exceso{arrow('excess')}
                </button>
              </th>
              <th scope="col" class="num">
                ε
              </th>
              <th scope="col" class="num">
                Dist.
              </th>
              <th scope="col" class="num">
                <button type="button" class="th-sort" onClick={() => sortBy('measurements')}>
                  Mediciones{arrow('measurements')}
                </button>
              </th>
              <th scope="col">Observaciones</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id} class={d.id === current?.id ? 'is-current' : ''}>
                <td class="check">
                  <input type="checkbox" aria-label={`Marcar ${d.name}`} checked={selected.has(d.id)} onChange={() => toggle(d.id)} />
                </td>
                <td class="thumb-cell">
                  <button type="button" class="thumb-btn" onClick={() => open(d.id)} aria-label={`Abrir ${d.name}`}>
                    {d.thumb ? <img src={d.thumb} alt="" width="80" height="64" /> : <span class="thumb-missing" />}
                  </button>
                </td>
                <th scope="row">
                  <button type="button" class="link-row" onClick={() => open(d.id)}>
                    {d.name}
                  </button>
                  {d.warnings.length > 0 && <span class="pill is-warn">aprox.</span>}
                  {needsConditions(d) && (
                    <span class="pill is-warn" title="Conserva los parámetros con que sale la cámara, no los de la inspección">
                      de fábrica
                    </span>
                  )}
                  {d.visibleId && <span class="pill">con foto</span>}
                </th>
                <td>{dateText(d.meta.dateTime)}</td>
                <td class="num strong">{d.summary ? formatTemp(d.summary.max, unit) : '—'}</td>
                <td class="num">{d.summary ? formatTemp(d.summary.objectMedian, unit) : '—'}</td>
                <td class="num">{d.summary ? formatDelta(d.summary.excess, unit) : '—'}</td>
                <td class="num">{formatNumber(d.params.emissivity, 2)}</td>
                <td class="num">{formatNumber(d.params.distance, 1)} m</td>
                <td class="num">{d.measurements.length || ''}</td>
                <td class="notes-cell">{d.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p class="empty">Ninguna imagen cumple el filtro.</p>}
      </div>
    </div>
  );
}
