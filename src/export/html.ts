/**
 * Informe en un solo archivo HTML.
 *
 * Además de leerse en cualquier navegador, este informe es la entrada del formato Flash Report de
 * Confiabilidad MVC, cuyo extractor (`extract_dji_html.py`) busca cada vista con expresiones regulares
 * sobre el HTML. Lo que ese extractor exige, y que aquí no se puede cambiar sin romperlo:
 *
 * - la termografía como PNG incrustado, en su tamaño nativo, **antes** del `<svg>` de sus marcadores;
 * - un `<svg viewBox="0 0 ancho alto">` por vista, con al menos un `<text>`, y cada marcador como un
 *   `<rect …></rect><text>ETIQUETA</text>` centrado en el píxel medido;
 * - `<h1>archivo</h1><time>fecha</time><h2>Measurements</h2><table>` sin atributos ni espacios entre el
 *   `</h2>` y el `<table>`, con filas `<tr><td>ETIQUETA</td><td>tipo</td><td>12.34…` (°C, punto decimal);
 * - una segunda tabla inmediatamente después, que lleva la fila `Coordinates`;
 * - las fotos visibles como JPEG de más de 1000 px de ancho, una por vista y en el mismo orden. Si a
 *   alguna vista le falta la foto, quien arma el informe debe entregar las demás de 1000 px o menos, para
 *   que el extractor no se las asigne a la vista equivocada.
 *
 * El extractor numera cada vista («IR 07») con el «(N)» del nombre del archivo y, si no lo trae, con su
 * posición en el informe. `viewIds` sigue la misma regla, para que el número que se lee aquí sea el que
 * después llevan las imágenes extraídas.
 *
 * Las palabras en inglés y los números con punto que el extractor necesita quedan en el archivo, pero la
 * hoja de estilos muestra en su lugar el texto en español y los valores con coma.
 */
import { xmlText } from './xml';

export interface HtmlMeasurement {
  /** Etiqueta de la medición, tal como la ve el usuario. */
  label: string;
  /** Tipo de medición, en palabras: Punto, Rectángulo… */
  type: string;
  /** Píxel del que sale el valor, en coordenadas de la termografía. */
  x: number;
  y: number;
  /** Valor en °C. */
  celsius: number;
  /** Celdas para quien lee: la primera es el valor ya escrito; las demás siguen a `measurementHeader`. */
  cells: string[];
}

export interface HtmlView {
  /** Nombre del archivo de la termografía. */
  name: string;
  /** Fecha y hora de la toma. */
  dateTime: string;
  width: number;
  height: number;
  /** Termografía en falso color, sin anotaciones y en su tamaño nativo. */
  thermalPng: Uint8Array;
  visibleJpeg: Uint8Array | null;
  measurements: HtmlMeasurement[];
  /** Encabezados de `cells`. */
  measurementHeader: string[];
  /** Latitud y longitud en grados decimales con punto, o null si la imagen no trae posición. */
  coordinates: string | null;
  /** Datos de la captura y parámetros: pares nombre, valor. */
  facts: Array<[string, string]>;
  /** Notas bajo las tablas: referencia, advertencias, observaciones. */
  paragraphs: string[];
}

export interface HtmlReport {
  title: string;
  /** Datos generales del informe: pares nombre, valor. */
  facts: Array<[string, string]>;
  /** Cuándo se hizo el análisis; en un hallazgo de inspección, esa es la fecha de detección. */
  analysedAt: string;
  summaryHeader: string[];
  summaryRows: string[][];
  views: HtmlView[];
  footer: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Etiqueta que el extractor puede leer: solo letras, dígitos y guion bajo, y sin repetir.
 * @param used etiquetas ya usadas en la misma vista; se le agrega la nueva
 */
export function machineLabel(label: string, used: Set<string>): string {
  const base = label.replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '') || 'M';
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) candidate = `${base}_${n}`;
  used.add(candidate);
  return candidate;
}

const esc = xmlText;
const irLabel = (n: number) => `IR ${String(n).padStart(2, '0')}`;

/**
 * Número de cada vista, con la regla del extractor: el «(N)» del nombre del archivo o, si no lo trae, la
 * posición. Si así dos vistas quedaran con el mismo número (y el extractor escribiría una imagen sobre la
 * otra), todas se numeran por posición y `byPosition` avisa que hay que ocultarle los paréntesis al extractor.
 */
export function viewIds(names: string[]): { ids: string[]; byPosition: boolean } {
  const numbers = names.map((name, i) => {
    const numbered = /\((\d+)\)/.exec(name);
    return numbered ? Number(numbered[1]) : i + 1;
  });
  const byPosition = new Set(numbers).size !== numbers.length;
  return { ids: numbers.map((n, i) => irLabel(byPosition ? i + 1 : n)), byPosition };
}

/** Número que entiende el extractor: punto decimal y signo menos simple. */
function machineNumber(value: number): string {
  return Number(value.toFixed(2)).toString();
}

const STYLE = `
:root{color-scheme:light}
body{margin:0 auto;padding:28px 32px 40px;max-width:1080px;font:14px/1.5 "Segoe UI",system-ui,-apple-system,sans-serif;color:#1c2126;background:#fff}
.titulo{margin:0 0 10px;font-size:26px;font-weight:600;line-height:1.2}
.h{margin:26px 0 8px;font-size:17px;font-weight:600}
table{border-collapse:collapse;width:100%;margin:6px 0 14px;font-size:13px}
th,td{padding:5px 8px;border-bottom:1px solid #d9dee3;text-align:left;vertical-align:top}
th{background:#eef1f4;font-weight:600}
.datos td:first-child{width:34%;color:#56616c}
.vista{margin-top:34px;padding-top:22px;border-top:2px solid #1c2126;break-before:page}
.ir{margin:0;font-size:12px;font-weight:600;letter-spacing:.08em;color:#b4581f}
.imagenes{display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap;margin:10px 0}
.termica{position:relative;flex:0 1 640px;line-height:0}
.termica img{width:100%;height:auto;image-rendering:pixelated}
.termica svg{position:absolute;inset:0;width:100%;height:100%}
.termica rect{fill:none;stroke:#fff;stroke-width:1.5}
.termica text{font:600 13px "Segoe UI",system-ui,sans-serif;fill:#fff;paint-order:stroke;stroke:#000;stroke-width:3px}
.foto{flex:1 1 320px;min-width:0;max-width:100%;height:auto}
h1{margin:6px 0 0;font-size:19px;font-weight:600;overflow-wrap:anywhere}
time{display:block;color:#56616c}
/* El extractor del Flash Report necesita estas palabras en inglés y los números con punto: se muestran en español. */
time+h2{margin:16px 0 0;font-size:0}
time+h2::after{content:"Mediciones";font-size:15px;font-weight:600}
h2+table td:nth-child(3){font-size:0;white-space:nowrap}
h2+table td:nth-child(3) span{font-size:13px;font-weight:600}
tr.coord td:first-child{font-size:0}
tr.coord td:first-child::after{content:"Coordenadas";font-size:13px}
.nota{margin:6px 0;font-size:12.5px;color:#56616c}
footer{margin-top:36px;padding-top:10px;border-top:1px solid #d9dee3;font-size:12px;color:#7a8590}
@media print{body{padding:0}.vista{border-top:0}}
`.trim();

function table(header: string[] | null, rows: string[][], className = ''): string {
  const head = header ? `<tr>${header.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>` : '';
  const body = rows.map((cells) => `<tr>${cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<table${className ? ` class="${className}"` : ''}>${head}${body}</table>`;
}

function viewHtml(view: HtmlView, id: string, byPosition: boolean): string {
  // Escritos como entidades, los paréntesis se ven igual pero el extractor no los toma por el número de la vista.
  const name = byPosition ? esc(view.name).replace(/\(/g, '&#40;').replace(/\)/g, '&#41;') : esc(view.name);
  const used = new Set<string>();
  const labels = view.measurements.map((m) => machineLabel(m.label, used));
  // El texto con el número de la vista garantiza que el extractor cuente esta vista aunque no tenga mediciones.
  const px = (v: number) => Number(v.toFixed(2));
  const markers = view.measurements
    .map((m, i) => `<rect x="${px(m.x - 6)}" y="${px(m.y - 6)}" width="12" height="12"></rect><text x="${px(m.x + 9)}" y="${px(m.y + 4)}">${esc(labels[i])}</text>`)
    .join('');
  const svg = `<svg viewBox="0 0 ${view.width} ${view.height}" role="img" aria-label="Mediciones de ${esc(id)}"><text x="6" y="16">${esc(id)}</text>${markers}</svg>`;
  const photo = view.visibleJpeg ? `<img class="foto" src="data:image/jpeg;base64,${toBase64(view.visibleJpeg)}" alt="Foto visible de ${esc(id)}">` : '';
  const header = `<tr><th>Medición</th><th>Tipo</th>${view.measurementHeader.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>`;
  const rows = view.measurements
    .map((m, i) => {
      const value = Number.isFinite(m.celsius) ? machineNumber(m.celsius) : '';
      const rest = m.cells.slice(1).map((c) => `<td>${esc(c)}</td>`).join('');
      return `<tr><td>${esc(labels[i])}</td><td>${esc(m.type)}</td><td>${value}<span>${esc(m.cells[0] ?? '')}</span></td>${rest}</tr>`;
    })
    .join('');
  const facts =
    view.facts.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('') +
    (view.coordinates ? `<tr class="coord"><td>Coordinates</td><td>${esc(view.coordinates)}</td></tr>` : '');
  return [
    `<section class="vista">`,
    `<p class="ir">${esc(id)}</p>`,
    `<div class="imagenes"><div class="termica"><img src="data:image/png;base64,${toBase64(view.thermalPng)}" width="${view.width}" height="${view.height}" alt="Termografía ${esc(id)}">${svg}</div>${photo}</div>`,
    `<h1>${name}</h1>`,
    `<time>${esc(view.dateTime)}</time>`,
    // Sin espacio entre </h2> y <table>, y la tabla sin atributos: así lo busca el extractor.
    `<h2>Measurements</h2><table>${header}${rows}</table>`,
    // Esta tabla va siempre, aunque quede vacía: el extractor cierra cada vista en ella.
    `<table class="datos">${facts}</table>`,
    ...view.paragraphs.map((p) => `<p class="nota">${esc(p)}</p>`),
    `</section>`,
  ].join('\n');
}

/** Arma el informe completo. */
export function buildReportHtml(report: HtmlReport): string {
  const partial = report.views.some((v) => v.visibleJpeg) && report.views.some((v) => !v.visibleJpeg);
  const facts: Array<[string, string]> = [...report.facts, ['Análisis realizado', report.analysedAt]];
  const { ids, byPosition } = viewIds(report.views.map((v) => v.name));
  return [
    '<!DOCTYPE html>',
    '<html lang="es">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(report.title)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    // "parcial": no todas las vistas tienen foto; las que hay van reducidas para que el extractor no las cruce.
    `<body${partial ? ' data-fotos="parcial"' : ''}>`,
    `<header><p class="titulo">${esc(report.title)}</p>${table(null, facts, 'datos')}</header>`,
    report.summaryRows.length ? `<p class="h">Resumen</p>${table(report.summaryHeader, report.summaryRows)}` : '',
    ...report.views.map((v, i) => viewHtml(v, ids[i], byPosition)),
    `<footer>${esc(report.footer)}</footer>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
