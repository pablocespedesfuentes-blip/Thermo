import { describe, expect, it } from 'vitest';
import { buildReportHtml, machineLabel, viewIds, type HtmlReport } from '../src/export/html';

/** PNG mínimo: solo la firma y la cabecera IHDR con su tamaño (basta para leer ancho y alto). */
function fakePng(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}
const fakeJpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);

/**
 * Lo mismo que hace `extract_dji_html.py`, el extractor del formato Flash Report: estas expresiones son las
 * suyas. Si el informe deja de calzar con ellas, el Flash Report ya no puede leerlo.
 */
function extract(html: string) {
  const images = [...html.matchAll(/data:image\/(\w+);base64,([A-Za-z0-9+/=]+)/g)].map((m) => {
    const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const png = m[1] === 'png' && bytes.length >= 24;
    return { pos: m.index!, fmt: m[1], width: png ? view.getUint32(16) : 0, height: png ? view.getUint32(20) : 0 };
  });
  const text = html.replace(/data:[^"')\s]+/g, '[DATA]');
  const svgs = [...html.matchAll(/<svg[^>]*viewBox="0 0 (\d+) (\d+)"[^>]*>.*?<\/svg>/gs)].filter((m) => m[0].includes('<text'));
  const blocks = [...text.matchAll(/<h1>([^<]+)<\/h1>\s*<time>([^<]+)<\/time>\s*<h2>Measurements<\/h2><table>(.*?)<\/table>(.*?)<\/table>/gs)];
  return svgs.map((m, index) => {
    const marks: Record<string, [number, number]> = {};
    for (const r of m[0].matchAll(/<rect([^>]*)>(?:<\/rect>)?\s*<text[^>]*>([^<]+)<\/text>/g)) {
      const a = Object.fromEntries([...r[1].matchAll(/(\w+)="([^"]+)"/g)].map((x) => [x[1], x[2]]));
      marks[r[2]] = [Number(a.x) + Number(a.width ?? 0) / 2, Number(a.y) + Number(a.height ?? 0) / 2];
    }
    const thermal = images.filter((i) => i.pos < m.index! && i.fmt === 'png' && i.width === Number(m[1]) && i.height === Number(m[2])).pop();
    const block = blocks[index];
    const temps: Record<string, number> = {};
    if (block) for (const r of block[3].matchAll(/<tr><td>(\w+)<\/td><td>[^<]+<\/td><td>([\d.\-]+)/g)) temps[r[1]] = Number(r[2]);
    // El extractor numera la vista con el «(N)» del nombre del archivo; si no lo trae, con su posición.
    const numbered = /\((\d+)\)/.exec(block?.[1] ?? '');
    return {
      id: `IR ${String(numbered ? Number(numbered[1]) : index + 1).padStart(2, '0')}`,
      marks,
      thermal,
      file: block?.[1].trim(),
      time: block?.[2].trim(),
      temps,
      coordinates: block ? /Coordinates<\/td><td>([^<]+)</.exec(block[4])?.[1] : undefined,
    };
  });
}

const view = (patch: Partial<HtmlReport['views'][number]> = {}): HtmlReport['views'][number] => ({
  name: 'DJI_20240315104205_0001_T.JPG',
  dateTime: '2024-03-15 10:42:05',
  width: 640,
  height: 512,
  thermalPng: fakePng(640, 512),
  visibleJpeg: null,
  measurements: [
    { label: 'P1', type: 'Punto', x: 320.5, y: 256.5, celsius: 31.89, cells: ['31,89 °C', '—', '—', '0,95', 'Referencia', '', ''] },
    { label: 'R1', type: 'Rectángulo', x: 250.5, y: 180.5, celsius: -12.3, cells: ['−12,3 °C', '−20,1 °C', '−33,0 °C', '0,95', '+4,7 °C', 'Deficiencia probable. Reparar cuando la operación lo permita.', 'Fusible central'] },
  ],
  measurementHeader: ['Valor', 'Promedio', 'Mínima', 'Emisividad', 'Diferencia', 'Evaluación y acción', 'Nota'],
  coordinates: '-34.170094, -70.741667',
  facts: [['Cámara', 'DJI M3T'], ['Emisividad', '0,95']],
  paragraphs: ['Diferencias calculadas respecto de la medición P1 (31,9 °C).'],
  ...patch,
});
const report = (views: HtmlReport['views']): HtmlReport => ({
  title: 'Informe de inspección termográfica',
  facts: [['Instalación', 'Línea 66 kV <estructura 12>']],
  analysedAt: '17-12-2026 08:00',
  summaryHeader: ['Vista', 'Imagen', 'Máxima'],
  summaryRows: views.map((v, i) => [`IR ${String(i + 1).padStart(2, '0')}`, v.name, '50,6 °C']),
  views,
  footer: 'Generado con THERMO DJI V2',
});

describe('informe HTML: lo que lee el extractor del Flash Report', () => {
  const html = buildReportHtml(report([view(), view({ name: 'DJI_20240315104300_0002_T.JPG', coordinates: null, measurements: [] })]));
  const views = extract(html);

  it('encuentra una vista por imagen, en el mismo orden', () => {
    expect(views).toHaveLength(2);
    expect(views[0].file).toBe('DJI_20240315104205_0001_T.JPG');
    expect(views[1].file).toBe('DJI_20240315104300_0002_T.JPG');
    expect(views[0].time).toBe('2024-03-15 10:42:05');
  });

  it('cada vista tiene su imagen térmica en tamaño nativo, antes de sus marcadores', () => {
    expect(views[0].thermal).toMatchObject({ width: 640, height: 512 });
    expect(views[1].thermal!.pos).toBeGreaterThan(views[0].thermal!.pos);
  });

  it('los marcadores quedan centrados en el píxel de cada medición', () => {
    expect(views[0].marks.P1).toEqual([320.5, 256.5]);
    expect(views[0].marks.R1).toEqual([250.5, 180.5]);
  });

  it('las temperaturas van en °C con punto decimal y signo menos simple, que es lo que el extractor entiende', () => {
    expect(views[0].temps).toEqual({ P1: 31.89, R1: -12.3 });
  });

  it('las coordenadas van en la tabla que sigue a las mediciones', () => {
    expect(views[0].coordinates).toBe('-34.170094, -70.741667');
    expect(views[1].coordinates).toBeUndefined();
  });

  it('una imagen sin mediciones igual cuenta como vista, para que no se corran las siguientes', () => {
    expect(views[1].marks).toEqual({});
    expect(views[1].temps).toEqual({});
  });
});

describe('informe HTML: para quien lo lee', () => {
  const html = buildReportHtml(report([view()]));

  it('muestra los valores con coma decimal junto al número que lee el extractor', () => {
    expect(html).toContain('<tr><td>P1</td><td>Punto</td><td>31.89<span>31,89 °C</span></td>');
  });

  it('escapa el texto', () => {
    expect(html).toContain('Línea 66 kV &lt;estructura 12&gt;');
    expect(html).not.toContain('<estructura 12>');
  });

  it('dice cuándo se hizo el análisis: es la fecha de detección que pide el Flash Report', () => {
    expect(html).toContain('17-12-2026 08:00');
  });

  it('es un documento completo y autocontenido', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).not.toMatch(/<script|https?:\/\//);
  });

  it('no trae otros SVG con texto que el extractor pueda tomar por una vista', () => {
    expect([...html.matchAll(/<svg/g)]).toHaveLength(1);
  });
});

describe('fotos visibles y el extractor', () => {
  const jpegCount = (html: string) => [...html.matchAll(/data:image\/jpeg;base64/g)].length;

  it('si todas las vistas tienen foto, van todas', () => {
    const html = buildReportHtml(report([view({ visibleJpeg: fakeJpeg }), view({ visibleJpeg: fakeJpeg })]));
    expect(jpegCount(html)).toBe(2);
  });

  it('una vista sin foto no deja un hueco que corra las fotos de las siguientes: la marca queda en el texto', () => {
    const html = buildReportHtml(report([view({ visibleJpeg: null }), view({ visibleJpeg: fakeJpeg })]));
    expect(jpegCount(html)).toBe(1);
    expect(html).toContain('data-fotos="parcial"');
  });
});

describe('numeración de las vistas: la misma que les pone el extractor', () => {
  const named = (...names: string[]) => buildReportHtml(report(names.map((name) => view({ name }))));
  const shown = (html: string) => [...html.matchAll(/<p class="ir">([^<]+)<\/p>/g)].map((m) => m[1]);

  it('con los nombres de la cámara, las vistas se numeran por su posición', () => {
    const html = named('DJI_20240315104205_0001_T.JPG', 'DJI_20240315104300_0002_T.JPG');
    expect(shown(html)).toEqual(['IR 01', 'IR 02']);
    expect(extract(html).map((v) => v.id)).toEqual(['IR 01', 'IR 02']);
  });

  it('si los archivos traen «(N)» en el nombre, ese es el número de la vista', () => {
    const html = named('Empalme (7).JPG', 'Empalme (12).JPG');
    expect(shown(html)).toEqual(['IR 07', 'IR 12']);
    expect(extract(html).map((v) => v.id)).toEqual(['IR 07', 'IR 12']);
    expect(html).toContain('<h1>Empalme (7).JPG</h1>');
  });

  it('si dos vistas quedarían con el mismo número, vuelve a la posición y el extractor también', () => {
    const html = named('Torre A (1).JPG', 'Torre B (1).JPG');
    expect(shown(html)).toEqual(['IR 01', 'IR 02']);
    expect(extract(html).map((v) => v.id)).toEqual(['IR 01', 'IR 02']);
  });

  it('también cuando el «(N)» de una choca con la posición de otra', () => {
    const html = named('Empalme (2).JPG', 'DJI_20240315104300_0005_T.JPG');
    expect(shown(html)).toEqual(['IR 01', 'IR 02']);
    expect(extract(html).map((v) => v.id)).toEqual(['IR 01', 'IR 02']);
  });

  it('viewIds entrega la misma numeración, para la tabla de resumen', () => {
    expect(viewIds(['a.JPG', 'b.JPG']).ids).toEqual(['IR 01', 'IR 02']);
    expect(viewIds(['x (7).JPG', 'x (123).JPG']).ids).toEqual(['IR 07', 'IR 123']);
    expect(viewIds(['a (1).JPG', 'b (1).JPG'])).toEqual({ ids: ['IR 01', 'IR 02'], byPosition: true });
  });
});

describe('machineLabel: etiquetas que el extractor puede leer', () => {
  it('deja igual las etiquetas normales', () => {
    expect(machineLabel('P1', new Set())).toBe('P1');
  });

  it('cambia espacios y signos por guion bajo', () => {
    expect(machineLabel('Fusible central', new Set())).toBe('Fusible_central');
    expect(machineLabel('fase R (izq.)', new Set())).toBe('fase_R_izq');
  });

  it('no repite etiquetas', () => {
    const used = new Set<string>();
    expect(machineLabel('P1', used)).toBe('P1');
    expect(machineLabel('P1', used)).toBe('P1_2');
    expect(machineLabel('', used)).toBe('M');
  });
});
