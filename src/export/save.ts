import { zipSync } from 'fflate';

/** Resultado de intentar guardar un archivo. */
export type SaveOutcome = 'saved' | 'declined' | 'unavailable';

interface ArtifactDownloads {
  save(request: { filename: string; data: string | Blob | ArrayBuffer | ArrayBufferView }): Promise<{ status: string }>;
}

/** Extensiones que acepta el guardado de archivos cuando Thermo corre como página publicada en Claude. */
const HOSTED_EXTENSIONS = new Set(
  'gif png jpg jpeg webp mp4 webm mov txt json md docx pptx epub csv ttf html svg pdf xlsx zip fig'.split(' '),
);

interface ClaudeRuntime {
  use(name: string): Promise<unknown>;
}

function runtime(): ClaudeRuntime | null {
  const claude = (window as unknown as { claude?: ClaudeRuntime }).claude;
  return claude && typeof claude.use === 'function' ? claude : null;
}

let hosted: Promise<ArtifactDownloads | null> | null = null;

/** true si la página corre publicada dentro de Claude (donde las descargas directas no están permitidas). */
export function isHosted(): boolean {
  return runtime() !== null;
}

/** Pide por adelantado el permiso de guardado de la página publicada. */
export function prepareSaving(): void {
  const claude = runtime();
  if (claude && !hosted) {
    hosted = claude
      .use('downloads')
      .then((d) => (d as ArtifactDownloads | null) ?? null)
      .catch(() => null);
  }
}

function toBlob(data: Blob | Uint8Array | string, mime: string): Blob {
  if (data instanceof Blob) return data;
  // Uint8Array o texto: BlobPart acepta ambos
  return new Blob([data as BlobPart], { type: mime });
}

/**
 * Guarda un archivo generado por Thermo.
 * Abierto como archivo local o desde un sitio web, lo descarga el navegador.
 * Publicado dentro de Claude, usa el guardado de la plataforma (que pide confirmación).
 */
export async function saveFile(filename: string, data: Blob | Uint8Array | string, mime: string): Promise<SaveOutcome> {
  if (isHosted()) {
    prepareSaving();
    const downloads = await hosted;
    if (!downloads) return 'unavailable';
    let name = filename;
    let payload: Blob | Uint8Array | string = data;
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    if (!HOSTED_EXTENSIONS.has(ext)) {
      // Formato que la plataforma no deja guardar directamente (por ejemplo .tiff): va dentro de un .zip.
      const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : typeof data === 'string' ? new TextEncoder().encode(data) : data;
      payload = zipSync({ [filename]: bytes });
      name = `${filename}.zip`;
    }
    try {
      await downloads.save({ filename: name, data: payload instanceof Blob ? payload : toBlob(payload, mime) });
      return 'saved';
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      return code === 'declined' ? 'declined' : 'unavailable';
    }
  }
  const url = URL.createObjectURL(toBlob(data, mime));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return 'saved';
}

/** Quita la extensión de un nombre de archivo. */
export function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}
