import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Carpeta con las imágenes de muestra del Thermal SDK de DJI (su carpeta `dataset/`).
 * No se incluyen en el repositorio: `npm run samples` las descarga desde el sitio de DJI a `.cache/`.
 * También se puede apuntar a otra copia con la variable de entorno THERMO_SAMPLES_DIR.
 */
export function samplesDir(): string | null {
  const candidates = [process.env.THERMO_SAMPLES_DIR, join(process.cwd(), '.cache', 'dji-samples', 'dataset')];
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, 'M3T', 'DJI_0001_R.JPG'))) return dir;
  }
  return null;
}

/** Lee una muestra por su clave "CÁMARA/archivo". */
export function readSample(key: string): Uint8Array {
  const dir = samplesDir();
  if (!dir) throw new Error('muestras de DJI no disponibles');
  return new Uint8Array(readFileSync(join(dir, key)));
}
