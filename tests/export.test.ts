import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { matrixCsv, tableCsv } from '../src/export/csv';
import { encodeFloatTiff } from '../src/export/tiff';
import { cleanAnalysis, parseProject, serializeProject, type ProjectFile } from '../src/export/project';
import { buildDocx, type DocBlock } from '../src/export/docx';

describe('matrixCsv', () => {
  const temps = Float32Array.of(20.25, 21.5, -3.125, 40, 41.75, NaN);

  it('escribe una fila por fila de imagen, con punto decimal y coma como separador', () => {
    expect(matrixCsv(temps, 3, 2, { decimals: 2, locale: 'en' })).toBe('20.25,21.50,-3.13\r\n40.00,41.75,\r\n');
  });

  it('en formato español usa coma decimal y punto y coma como separador (como Excel en Chile)', () => {
    expect(matrixCsv(temps, 3, 2, { decimals: 1, locale: 'es' })).toBe('20,3;21,5;-3,1\r\n40,0;41,8;\r\n');
  });
});

describe('tableCsv', () => {
  it('pone encabezados y escapa comillas, separadores y saltos de línea', () => {
    const csv = tableCsv(['Etiqueta', 'Nota'], [['P1', 'dice "hola"; listo'], ['P2', 'dos\nlíneas']], 'es');
    expect(csv).toBe('﻿Etiqueta;Nota\r\nP1;"dice ""hola""; listo"\r\nP2;"dos\nlíneas"\r\n');
  });

  it('formatea los números según el idioma elegido', () => {
    expect(tableCsv(['v'], [[12.5]], 'es')).toContain('12,5');
    expect(tableCsv(['v'], [[12.5]], 'en')).toContain('12.5');
  });
});

describe('encodeFloatTiff', () => {
  const temps = Float32Array.of(1.5, -2.25, 100, 37.125, 0, 22);
  const tiff = encodeFloatTiff(temps, 3, 2, 'Thermo: temperatura en °C');
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);

  const tags = () => {
    const ifd = view.getUint32(4, true);
    const n = view.getUint16(ifd, true);
    const out = new Map<number, { type: number; count: number; value: number }>();
    for (let i = 0; i < n; i++) {
      const p = ifd + 2 + i * 12;
      const type = view.getUint16(p + 2, true);
      out.set(view.getUint16(p, true), {
        type,
        count: view.getUint32(p + 4, true),
        value: type === 3 ? view.getUint16(p + 8, true) : view.getUint32(p + 8, true),
      });
    }
    return out;
  };

  it('empieza con la cabecera TIFF little-endian', () => {
    expect(String.fromCharCode(tiff[0], tiff[1])).toBe('II');
    expect(view.getUint16(2, true)).toBe(42);
  });

  it('declara una imagen de un canal en coma flotante de 32 bits, sin compresión', () => {
    const t = tags();
    expect(t.get(256)!.value).toBe(3); // ancho
    expect(t.get(257)!.value).toBe(2); // alto
    expect(t.get(258)!.value).toBe(32); // bits por muestra
    expect(t.get(259)!.value).toBe(1); // sin compresión
    expect(t.get(277)!.value).toBe(1); // muestras por píxel
    expect(t.get(339)!.value).toBe(3); // formato IEEE float
  });

  it('guarda las temperaturas exactas, recuperables desde el desplazamiento declarado', () => {
    const t = tags();
    const offset = t.get(273)!.value;
    expect(t.get(279)!.value).toBe(24);
    const back = Array.from({ length: 6 }, (_, i) => view.getFloat32(offset + i * 4, true));
    expect(back).toEqual(Array.from(temps));
  });

  it('las etiquetas van en orden creciente, como exige el formato', () => {
    const ids = [...tags().keys()];
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });
});

describe('proyecto guardado', () => {
  const project: ProjectFile = {
    app: 'thermo',
    version: 2,
    savedAt: '2026-12-03T12:00:00.000Z',
    images: {
      'DJI_20240315104205_0001_T.JPG': {
        params: { emissivity: 0.7, distance: 12, humidity: 40, reflected: 18, ambient: 18 },
        measurements: [{ id: 'm1', label: 'P1', shape: { type: 'spot', x: 10.5, y: 20.5, radius: 0 } }],
        reference: { type: 'ambient' },
        notes: 'Conector fase R',
      },
    },
  };

  it('se puede guardar y volver a leer sin perder datos', () => {
    expect(parseProject(serializeProject(project))).toEqual(project);
  });

  it('conserva la exclusión de fondo, la carga y la alineación de la foto', () => {
    const extra: ProjectFile = {
      ...project,
      images: { 'a.jpg': { ignoreBackground: false, loadPercent: 65, fusion: { dx: -12.5, dy: 3, scale: 0.31 } } },
    };
    expect(parseProject(serializeProject(extra)).images['a.jpg']).toEqual(extra.images['a.jpg']);
  });

  it('descarta una carga o una alineación inválidas', () => {
    const text = JSON.stringify({ ...project, images: { 'a.jpg': { loadPercent: -5, fusion: { dx: 1, dy: 2, scale: 0 } } } });
    expect(parseProject(text).images['a.jpg']).toEqual({});
  });

  it('rechaza un archivo que no es un proyecto de Thermo', () => {
    expect(() => parseProject('{"hola": 1}')).toThrow(/proyecto de Thermo/);
    expect(() => parseProject('no es json')).toThrow(/proyecto de Thermo/);
  });

  it('descarta mediciones con formas inválidas en vez de fallar', () => {
    const text = JSON.stringify({
      ...project,
      images: {
        'a.jpg': {
          measurements: [
            { id: 'm1', label: 'P1', shape: { type: 'spot', x: 1, y: 2, radius: 0 } },
            { id: 'm2', label: 'X', shape: { type: 'estrella' } },
            { id: 'm3', label: 'R1', shape: { type: 'rect', x: 'no', y: 0, w: 1, h: 1 } },
          ],
        },
      },
    });
    const parsed = parseProject(text);
    expect(parsed.images['a.jpg'].measurements).toHaveLength(1);
  });

  it('un proyecto de la versión 1 conserva sus números: sus áreas no excluyen el fondo', () => {
    const v1 = JSON.stringify({ ...project, version: 1, images: { 'a.jpg': { notes: 'x' }, 'b.jpg': { ignoreBackground: true } } });
    const parsed = parseProject(v1);
    expect(parsed.version).toBe(2);
    expect(parsed.images['a.jpg'].ignoreBackground).toBe(false);
    expect(parsed.images['b.jpg'].ignoreBackground).toBe(true);
  });

  it('en la versión 2, sin indicación, la exclusión del fondo queda en automático', () => {
    const parsed = parseProject(JSON.stringify({ ...project, images: { 'a.jpg': { notes: 'x' } } }));
    expect('ignoreBackground' in parsed.images['a.jpg']).toBe(false);
  });

  it('conserva la comparación entre fases y el grupo de cada medición', () => {
    const saved = cleanAnalysis({
      reference: { type: 'coolest' },
      measurements: [
        { id: 'a', label: 'P1', shape: { type: 'spot', x: 1, y: 2, radius: 0 }, group: 'B' },
        { id: 'b', label: 'P2', shape: { type: 'spot', x: 3, y: 4, radius: 0 }, group: null },
        { id: 'c', label: 'P3', shape: { type: 'spot', x: 5, y: 6, radius: 0 }, group: 'Z' },
      ],
    });
    expect(saved.reference).toEqual({ type: 'coolest' });
    expect(saved.measurements!.map((m) => m.group)).toEqual(['B', null, undefined]);
  });

  it('cleanAnalysis tolera cualquier cosa guardada en el navegador', () => {
    expect(cleanAnalysis(null)).toEqual({});
    expect(cleanAnalysis('texto')).toEqual({});
    expect(cleanAnalysis([1, 2])).toEqual({});
    expect(cleanAnalysis({ notes: 5, measurements: 'no', params: { emissivity: 'x' } })).toEqual({});
    expect(cleanAnalysis({ notes: 'ok', loadPercent: 60 })).toEqual({ notes: 'ok', loadPercent: 60 });
    expect(cleanAnalysis({ backgroundCutoff: -3.5 })).toEqual({ backgroundCutoff: -3.5 });
    expect(cleanAnalysis({ backgroundCutoff: 'frío' })).toEqual({});
  });

  it('rechaza un proyecto de una versión más nueva que no sabe leer', () => {
    expect(() => parseProject(JSON.stringify({ ...project, version: 99 }))).toThrow(/versión/);
  });
});

describe('buildDocx (informe Word)', () => {
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);
  const blocks: DocBlock[] = [
    { type: 'heading', level: 1, text: 'Informe de inspección <térmica> & más' },
    { type: 'paragraph', text: 'Línea 66 kV, estructura 12.' },
    { type: 'image', data: png, mime: 'image/png', widthPx: 640, heightPx: 512, widthCm: 16 },
    { type: 'table', header: ['Medición', 'Máx.'], rows: [['P1', '38,2 °C'], ['P2', '13,1 °C']] },
    { type: 'pageBreak' },
  ];
  const files = unzipSync(buildDocx(blocks, { title: 'Informe' }));
  const text = (name: string) => strFromU8(files[name]);

  it('contiene las partes obligatorias de un documento Word', () => {
    for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml']) {
      expect(Object.keys(files)).toContain(name);
    }
  });

  it('incluye la imagen como archivo aparte y la referencia desde el documento', () => {
    expect(Array.from(files['word/media/image1.png'])).toEqual(Array.from(png));
    expect(text('word/_rels/document.xml.rels')).toContain('media/image1.png');
    expect(text('word/document.xml')).toContain('r:embed="rId');
  });

  it('escapa los caracteres especiales del texto', () => {
    const doc = text('word/document.xml');
    expect(doc).toContain('Informe de inspección &lt;térmica&gt; &amp; más');
    expect(doc).not.toContain('<térmica>');
  });

  it('escribe la tabla con su encabezado y sus filas', () => {
    const doc = text('word/document.xml');
    expect(doc.match(/<w:tr[ >]/g)).toHaveLength(3);
    expect(doc).toContain('38,2 °C');
  });

  it('el XML del documento está bien formado (etiquetas balanceadas)', () => {
    const doc = text('word/document.xml');
    const open = (doc.match(/<w:p[ >]/g) ?? []).length;
    const close = (doc.match(/<\/w:p>/g) ?? []).length;
    expect(open).toBe(close);
    expect(doc.trim().endsWith('</w:document>')).toBe(true);
  });

  it('respeta la proporción de la imagen al fijar su ancho', () => {
    // 16 cm de ancho → 5 760 000 EMU; alto proporcional 512/640
    const doc = text('word/document.xml');
    expect(doc).toContain('cx="5760000"');
    expect(doc).toContain('cy="4608000"');
  });
});
