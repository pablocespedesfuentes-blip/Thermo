import { strToU8, zipSync } from 'fflate';

/** Imagen dentro de un documento. */
export interface DocImage {
  data: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  widthPx: number;
  heightPx: number;
  /** Ancho con que se muestra, en centímetros; el alto mantiene la proporción. */
  widthCm: number;
}

export type DocCell = string | ({ type: 'image' } & DocImage);

/** Bloques con que se arma un documento Word. */
export type DocBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string; bold?: boolean; small?: boolean; align?: 'left' | 'center' }
  | ({ type: 'image' } & DocImage)
  | {
      type: 'table';
      header?: string[];
      rows: DocCell[][];
      /** Anchos relativos de las columnas. */
      widths?: number[];
      /** Sin bordes (para poner imágenes lado a lado). */
      plain?: boolean;
    }
  | { type: 'pageBreak' };

export interface DocOptions {
  title: string;
  author?: string;
}

const EMU_PER_CM = 360000;
/** Ancho útil de una hoja A4 con márgenes de 2 cm, en vigésimos de punto. */
const CONTENT_WIDTH_TWIPS = 9638;

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function run(text: string, props = ''): string {
  // Los saltos de línea del texto se convierten en saltos dentro del párrafo.
  const parts = text.split('\n').map((line) => `<w:t xml:space="preserve">${esc(line)}</w:t>`);
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${parts.join('<w:br/>')}</w:r>`;
}

class Builder {
  private readonly media: Array<{ name: string; data: Uint8Array; rel: string }> = [];
  private drawingId = 0;

  image(img: DocImage): string {
    const ext = img.mime === 'image/png' ? 'png' : 'jpeg';
    const index = this.media.length + 1;
    const rel = `rId${index + 1}`; // rId1 es la hoja de estilos
    this.media.push({ name: `image${index}.${ext}`, data: img.data, rel });
    const cx = Math.round(img.widthCm * EMU_PER_CM);
    const cy = Math.round((cx * img.heightPx) / img.widthPx);
    const id = ++this.drawingId;
    return (
      `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Imagen ${id}"/>` +
      `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
      `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:nvPicPr><pic:cNvPr id="${id}" name="image${index}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
      `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    );
  }

  block(b: DocBlock): string {
    switch (b.type) {
      case 'heading':
        return `<w:p><w:pPr><w:pStyle w:val="Titulo${b.level}"/></w:pPr>${run(b.text)}</w:p>`;
      case 'paragraph': {
        const props = `${b.bold ? '<w:b/>' : ''}${b.small ? '<w:sz w:val="17"/><w:color w:val="5A6470"/>' : ''}`;
        const align = b.align === 'center' ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : '';
        return `<w:p>${align}${run(b.text, props)}</w:p>`;
      }
      case 'image':
        return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${this.image(b)}</w:p>`;
      case 'pageBreak':
        return `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;
      case 'table':
        return this.table(b);
    }
  }

  private table(t: Extract<DocBlock, { type: 'table' }>): string {
    const columns = Math.max(t.header?.length ?? 0, ...t.rows.map((r) => r.length), 1);
    const weights = t.widths && t.widths.length === columns ? t.widths : new Array<number>(columns).fill(1);
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => Math.round((w / total) * CONTENT_WIDTH_TWIPS));
    const border = t.plain
      ? ''
      : `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
          .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="B8C0CA"/>`)
          .join('')}</w:tblBorders>`;
    const cell = (content: DocCell, col: number, header: boolean): string => {
      const shade = header ? '<w:shd w:val="clear" w:color="auto" w:fill="E9EDF1"/>' : '';
      const inner =
        typeof content === 'string'
          ? `<w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>${run(content, header ? '<w:b/>' : '')}</w:p>`
          : `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${this.image(content)}</w:p>`;
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[col]}" w:type="dxa"/>${shade}</w:tcPr>${inner}</w:tc>`;
    };
    const row = (cells: DocCell[], header: boolean): string => {
      const padded = [...cells];
      while (padded.length < columns) padded.push('');
      return `<w:tr>${padded.map((c, i) => cell(c, i, header)).join('')}</w:tr>`;
    };
    return (
      `<w:tbl><w:tblPr><w:tblW w:w="${CONTENT_WIDTH_TWIPS}" w:type="dxa"/>${border}` +
      `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>` +
      (t.header ? row(t.header, true) : '') +
      t.rows.map((r) => row(r, false)).join('') +
      `</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="60"/></w:pPr></w:p>`
    );
  }

  files(body: string, options: DocOptions): Record<string, Uint8Array> {
    const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
    const document =
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
      `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
      `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
      `<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>` +
      `</w:body></w:document>`;
    const styles =
      `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>` +
      `<w:sz w:val="21"/><w:lang w:val="es-CL"/></w:rPr></w:rPrDefault>` +
      `<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
      [
        [1, 34, '1F2933', 240],
        [2, 26, '1F2933', 200],
        [3, 22, '3D4852', 160],
      ]
        .map(
          ([level, size, color, before]) =>
            `<w:style w:type="paragraph" w:styleId="Titulo${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/>` +
            `<w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/><w:outlineLvl w:val="${Number(level) - 1}"/></w:pPr>` +
            `<w:rPr><w:b/><w:sz w:val="${size}"/><w:color w:val="${color}"/></w:rPr></w:style>`,
        )
        .join('') +
      `</w:styles>`;
    const rels =
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      this.media
        .map((m) => `<Relationship Id="${m.rel}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`)
        .join('') +
      `</Relationships>`;
    const contentTypes =
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
      `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
      `</Types>`;
    const rootRels =
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
      `</Relationships>`;
    const core =
      `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
      `xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(options.title)}</dc:title>` +
      `<dc:creator>${esc(options.author ?? 'Thermo')}</dc:creator></cp:coreProperties>`;
    const out: Record<string, Uint8Array> = {
      '[Content_Types].xml': xml(contentTypes),
      '_rels/.rels': xml(rootRels),
      'docProps/core.xml': xml(core),
      'word/document.xml': xml(document),
      'word/styles.xml': xml(styles),
      'word/_rels/document.xml.rels': xml(rels),
    };
    for (const m of this.media) out[`word/media/${m.name}`] = m.data;
    return out;
  }
}

/** Arma un archivo .docx (Word) a partir de bloques de contenido. */
export function buildDocx(blocks: DocBlock[], options: DocOptions): Uint8Array {
  const builder = new Builder();
  const body = blocks.map((b) => builder.block(b)).join('');
  // Las imágenes ya vienen comprimidas: no se recomprimen.
  const files = builder.files(body, options);
  const input: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  for (const [name, data] of Object.entries(files)) input[name] = [data, { level: name.startsWith('word/media/') ? 0 : 6 }];
  return zipSync(input);
}
