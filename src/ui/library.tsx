import { useMemo, useState } from 'preact/hooks';
import { formatNumber, formatTemp, toUnit, UNIT_SYMBOL } from '../core/units';
import { applyParamsTo, openImage, removeImages } from './actions';
import { exportBatchCsv } from './exports';
import { IconDownload, IconReport, IconTrash } from './icons';
import { checked, currentDoc, dialog, images, notify, settings, view, type ImageDoc } from './store';

type SortKey = 'name' | 'date' | 'max' | 'measurements';

function dateText(iso: string | undefined): string {
  if (!iso) return '—';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` : iso;
}

/** Vista de lote: todas las imágenes abiertas en una tabla, con filtro, orden y acciones en conjunto. */
export function Library() {
  const unit = settings.value.unit;
  const sym = UNIT_SYMBOL[unit];
  const [query, setQuery] = useState('');
  const [minTemp, setMinTemp] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const all = images.value;
  const selected = checked.value;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const threshold = Number.parseFloat(minTemp.replace(',', '.'));
    const filtered = all.filter((d) => {
      if (q && !d.name.toLowerCase().includes(q) && !d.notes.toLowerCase().includes(q)) return false;
      if (Number.isFinite(threshold) && !(d.summary && toUnit(d.summary.max, unit) >= threshold)) return false;
      return true;
    });
    const value = (d: ImageDoc): string | number => {
      if (sort.key === 'name') return d.name;
      if (sort.key === 'date') return d.meta.dateTime ?? '';
      if (sort.key === 'max') return d.summary?.max ?? -Infinity;
      return d.measurements.length;
    };
    return [...filtered].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [all, query, minTemp, sort, unit]);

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

  return (
    <div class="library">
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
        <span class="library-count">
          {rows.length} de {all.length} {all.length === 1 ? 'imagen' : 'imágenes'}
          {ids.length > 0 && ` · ${ids.length} marcadas`}
        </span>
        <div class="library-actions">
          <button class="btn btn-ghost" type="button" disabled={ids.length === 0 || !current} title="Copia los parámetros de la imagen abierta a las marcadas"
            onClick={() => current && void applyParamsTo(ids.filter((id) => id !== current.id), current.params).then(() => notify('Parámetros aplicados a las imágenes marcadas.'))}>
            Aplicar parámetros de la imagen abierta
          </button>
          <button class="btn btn-ghost" type="button" onClick={() => void exportBatchCsv(ids.length ? ids : undefined)}>
            <IconDownload /> Resumen CSV
          </button>
          <button class="btn btn-primary" type="button" disabled={all.length === 0} onClick={() => (dialog.value = 'report')}>
            <IconReport /> Informe
          </button>
          <button class="icon-btn" type="button" disabled={ids.length === 0} title="Quitar las imágenes marcadas de Thermo (no borra los archivos)" aria-label="Quitar las imágenes marcadas" onClick={() => removeImages(ids)}>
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
                  <button type="button" class="thumb-btn" onClick={() => (openImage(d.id), (view.value = 'analysis'))} aria-label={`Abrir ${d.name}`}>
                    {d.thumb ? <img src={d.thumb} alt="" width="80" height="64" /> : <span class="thumb-missing" />}
                  </button>
                </td>
                <th scope="row">
                  <button type="button" class="link-row" onClick={() => (openImage(d.id), (view.value = 'analysis'))}>
                    {d.name}
                  </button>
                  {d.warnings.length > 0 && <span class="pill is-warn">aprox.</span>}
                  {d.visibleId && <span class="pill">con foto</span>}
                </th>
                <td>{dateText(d.meta.dateTime)}</td>
                <td class="num strong">{d.summary ? formatTemp(d.summary.max, unit) : '—'}</td>
                <td class="num">{d.summary ? formatTemp(d.summary.objectMedian, unit) : '—'}</td>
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
