// Descarga las imágenes de muestra del Thermal SDK de DJI (carpeta dataset/) a .cache/dji-samples/.
// Son archivos R-JPEG reales de cada cámara; las pruebas los usan para comparar con el SDK.
// No se incluyen en el repositorio porque pertenecen a DJI: se bajan desde su sitio oficial.
//
// Uso: npm run samples            (o: node scripts/fetch-samples.mjs <carpeta-destino>)
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { unzipSync } from 'fflate';

const SDK_URL = 'https://terra-1-g.djicdn.com/2640963bcd8e45c0a4f0cb9829739d6b/TSDK/v1.9/dji_thermal_sdk_v1.9_20260526.zip';
const target = resolve(process.argv[2] ?? '.cache/dji-samples');

if (existsSync(join(target, 'dataset', 'M3T', 'DJI_0001_R.JPG'))) {
  console.log(`Las muestras ya están en ${target}`);
  process.exit(0);
}

console.log('Descargando el Thermal SDK de DJI (unos 70 MB)…');
const response = await fetch(SDK_URL);
if (!response.ok) {
  console.error(`No se pudo descargar: HTTP ${response.status}. Baja el SDK a mano desde https://www.dji.com/downloads/softwares/dji-thermal-sdk`);
  console.error(`y copia su carpeta dataset/ a ${join(target, 'dataset')}`);
  process.exit(1);
}
const zip = new Uint8Array(await response.arrayBuffer());
console.log('Extrayendo las imágenes de muestra…');
const files = unzipSync(zip, { filter: (file) => /\/dataset\/[^/]+\/[^/]+\.jpe?g$/i.test(file.name) });
let count = 0;
for (const [name, data] of Object.entries(files)) {
  const relative = name.slice(name.indexOf('/dataset/') + 1);
  const out = join(target, relative);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, data);
  count++;
}
console.log(`${count} imágenes de muestra en ${join(target, 'dataset')}`);
