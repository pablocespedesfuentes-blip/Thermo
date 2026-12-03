/**
 * Prueba de punta a punta: maneja la aplicación compilada (dist/index.html) en un navegador real.
 * Usa las muestras oficiales del Mavic 3T (`npm run samples`) y compara lo que muestra la pantalla
 * con valores calculados por el núcleo verificado contra el SDK de DJI.
 *
 * Uso: npm run build && npm run e2e
 */
const { chromium } = require('playwright');
const { resolve, join } = require('node:path');
const fs = require('node:fs');
const { unzipSync, strFromU8 } = require('fflate');

const OUT = resolve('e2e-out');
const SAMPLES = process.env.THERMO_SAMPLES_DIR || resolve('.cache/dji-samples/dataset');
const INPUT = join(OUT, 'input');

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const num = (text) => Number.parseFloat(String(text).replace('−', '-').replace(/\./g, '').replace(',', '.'));

async function main() {
  if (!fs.existsSync(join(SAMPLES, 'M3T', 'DJI_0001_R.JPG'))) {
    console.error('Faltan las muestras de DJI. Ejecuta: npm run samples');
    process.exit(2);
  }
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(INPUT, { recursive: true });
  // Copias con el nombre moderno de DJI para probar el emparejamiento térmica + visible.
  const thermalPaired = join(INPUT, 'DJI_20240315104205_0001_T.JPG');
  const visiblePaired = join(INPUT, 'DJI_20240315104205_0001_V.JPG');
  fs.copyFileSync(join(SAMPLES, 'M3T', 'DJI_0001_R.JPG'), thermalPaired);

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  // Una foto "visible" cualquiera: un JPEG común generado en el navegador.
  await page.goto('about:blank');
  const jpegB64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 300;
    const g = c.getContext('2d');
    g.fillStyle = '#3b7ac4';
    g.fillRect(0, 0, 400, 300);
    g.fillStyle = '#ddd';
    g.fillRect(150, 120, 100, 180);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  fs.writeFileSync(visiblePaired, Buffer.from(jpegB64, 'base64'));
  const recompressed = join(INPUT, 'termica_recomprimida.jpg');
  fs.writeFileSync(recompressed, Buffer.from(jpegB64, 'base64'));

  const url = 'file://' + resolve('dist/index.html');
  const viewer = '[data-testid="viewer"]';
  const fileInput = 'input[type=file][accept*=".jpg"]';

  /** Convierte coordenadas de imagen a coordenadas de pantalla, igual que el ajuste a la ventana del visor. */
  async function toScreen(x, y, w = 640, h = 512) {
    const box = await page.locator(viewer).boundingBox();
    const scale = Math.min((box.width - 24) / w, (box.height - 24) / h);
    return [box.x + (box.width - w * scale) / 2 + x * scale, box.y + (box.height - h * scale) / 2 + y * scale];
  }
  const rows = () => page.locator('.mtable tbody tr');
  const rowText = async (label) => (await page.locator('.mtable tbody tr', { has: page.locator('th', { hasText: new RegExp(`^${label}`) }) }).first().innerText()).replace(/\s+/g, ' ');
  async function download(action) {
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), action()]);
    const path = join(OUT, d.suggestedFilename());
    await d.saveAs(path);
    return path;
  }
  async function exportItem(label) {
    await page.getByRole('button', { name: /Exportar/ }).click();
    return download(() => page.getByRole('menuitem', { name: new RegExp(label) }).click());
  }

  // ------------------------------------------------------------------ 1. Arranque con el ejemplo
  console.log('\n1. Arranque');
  await page.goto(url);
  await page.waitForSelector(viewer);
  await page.waitForSelector('.mtable tbody tr');
  check('abre con la imagen de ejemplo, marcada como tal', (await page.locator('.status').innerText()).includes('ejemplo sintético'));
  check('el ejemplo trae tres mediciones', (await rows().count()) === 3);
  check('el conector caliente del ejemplo queda clasificado', (await page.locator('.sev-chip').innerText()).includes('Discrepancia mayor'));
  await page.screenshot({ path: join(OUT, '01-ejemplo.png') });

  // ------------------------------------------------------------------ 2. Abrir muestras reales
  console.log('\n2. Abrir imágenes reales del Mavic 3T');
  const m3t = [2, 3, 4, 5].map((i) => join(SAMPLES, 'M3T', `DJI_000${i}_R.JPG`));
  await page.setInputFiles(fileInput, [thermalPaired, visiblePaired, ...m3t]);
  await page.waitForFunction(() => document.querySelectorAll('.film').length === 5, null, { timeout: 20000 });
  check('quedan las 5 termografías y se retira el ejemplo', (await page.locator('.film').count()) === 5 && !(await page.locator('.status').innerText()).includes('ejemplo'));
  check('abre la primera por nombre', (await page.locator('.status-name').innerText()) === 'DJI_0002_R.JPG');
  await page.locator('.film[title="DJI_20240315104205_0001_T.JPG"]').click();
  await page.waitForFunction(() => document.querySelector('.status-name')?.textContent === 'DJI_20240315104205_0001_T.JPG');
  await page.waitForTimeout(300);
  const status = (await page.locator('.status').innerText()).replace(/\s+/g, ' ');
  check('al elegir otra en la tira, la barra de estado muestra su máxima (50,6 °C)', status.includes('50,6'), status);
  check('no hay mediciones al abrir', (await rows().count()) === 0);

  // ------------------------------------------------------------------ 3. Medir
  console.log('\n3. Mediciones');
  await page.keyboard.press('2');
  let [sx, sy] = await toScreen(320.5, 256.5);
  await page.mouse.click(sx, sy);
  await page.waitForSelector('.mtable tbody tr');
  const p1 = await rowText('P1');
  check('punto en (320, 256): 31,9 °C', p1.includes('31,9'), p1);
  check('el detalle muestra 31,89 °C', (await page.locator('.stats').innerText()).includes('31,89'));

  await page.keyboard.press('4');
  const [ax, ay] = await toScreen(200, 150);
  const [bx, by] = await toScreen(300, 250);
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  await page.mouse.move((ax + bx) / 2, (ay + by) / 2, { steps: 4 });
  await page.mouse.move(bx, by, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll('.mtable tbody tr').length === 2);
  const r1 = await rowText('R1');
  check('rectángulo 100×100: máx 36,6 · prom 33,0 · mín 31,8', r1.includes('36,6') && r1.includes('33,0') && r1.includes('31,8'), r1);
  const stats = await page.locator('.stats').innerText();
  check('el rectángulo abarca 10 000 píxeles', /10[.\s]?000/.test(stats), stats.replace(/\s+/g, ' '));
  check('tras dibujar un área vuelve a la herramienta de selección', (await page.locator('.rail-btn.is-on').first().getAttribute('aria-label')) === 'Seleccionar y mover');

  // ------------------------------------------------------------------ 4. Parámetros
  console.log('\n4. Parámetros');
  await page.locator('.mtable tbody tr').first().click();
  await page.fill('#param-emissivity', '0,60');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.stats')?.textContent.includes('35,70'), null, { timeout: 5000 }).catch(() => {});
  check('con emisividad 0,60 el punto sube a 35,70 °C', (await page.locator('.stats').innerText()).includes('35,70'), (await page.locator('.stats').innerText()).replace(/\s+/g, ' '));
  await page.getByRole('button', { name: 'Valores del archivo' }).click();
  await page.waitForFunction(() => document.querySelector('.stats')?.textContent.includes('31,89'), null, { timeout: 5000 }).catch(() => {});
  check('«Valores del archivo» restituye 31,89 °C', (await page.locator('.stats').innerText()).includes('31,89'));

  // ------------------------------------------------------------------ 5. ΔT y severidad
  console.log('\n5. Referencia y ΔT');
  await page.getByRole('button', { name: 'Usar P1 como referencia' }).click();
  await page.waitForSelector('.ref-chip');
  const r1b = await rowText('R1');
  check('R1 queda a +4,7 °C de la referencia P1', r1b.includes('+4,7'), r1b);
  await page.locator('.mtable tbody tr').nth(1).click();
  check('+4,7 °C entre similares = deficiencia probable', (await page.locator('.sev-chip').innerText()).includes('Deficiencia probable'));

  // ------------------------------------------------------------------ 6. Puntos calientes y deshacer
  console.log('\n6. Detección y deshacer');
  await page.getByRole('button', { name: /Detectar/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.mtable tbody tr').length > 2);
  const afterDetect = await rows().count();
  const tableText = (await page.locator('.mtable').innerText()).replace(/\s+/g, ' ');
  check('detecta la zona más caliente de la imagen (50,6 °C)', tableText.includes('50,6'), tableText);
  await page.keyboard.press('Control+z');
  await page.waitForFunction((n) => document.querySelectorAll('.mtable tbody tr').length < n, afterDetect);
  check('Ctrl+Z deshace la detección', (await rows().count()) === 2);
  await page.keyboard.press('Control+y');
  await page.waitForFunction((n) => document.querySelectorAll('.mtable tbody tr').length === n, afterDetect);
  check('Ctrl+Y la rehace', (await rows().count()) === afterDetect);

  // ------------------------------------------------------------------ 7. Línea, polígono, borrar
  console.log('\n7. Línea, polígono y borrado');
  await page.keyboard.press('3');
  const [lx1, ly1] = await toScreen(100, 100);
  const [lx2, ly2] = await toScreen(500, 100);
  await page.mouse.move(lx1, ly1);
  await page.mouse.down();
  await page.mouse.move(lx2, ly2, { steps: 5 });
  await page.mouse.up();
  await page.waitForSelector('text=Perfil de L1');
  check('una línea muestra su perfil de temperatura', (await page.locator('.chart-line').count()) === 1);
  await page.keyboard.press('6');
  for (const [x, y] of [[400, 300], [500, 300], [450, 380]]) {
    const [px, py] = await toScreen(x, y);
    await page.mouse.click(px, py);
  }
  await page.keyboard.press('Enter');
  await page.waitForSelector('.mtable tbody tr th:has-text("Pol1")');
  check('un polígono de 3 vértices se cierra con Enter', true);
  const before = await rows().count();
  await page.keyboard.press('Delete');
  await page.waitForFunction((n) => document.querySelectorAll('.mtable tbody tr').length === n - 1, before);
  check('Supr borra la medición seleccionada', (await rows().count()) === before - 1);
  await page.screenshot({ path: join(OUT, '02-mediciones.png') });

  // ------------------------------------------------------------------ 8. Paleta, isoterma, foto visible
  console.log('\n8. Imagen');
  await page.getByRole('tab', { name: 'Imagen' }).click();
  await page.getByRole('radio', { name: 'Arcoíris', exact: true }).click();
  await page.locator('label[for="iso-on"]').click();
  await page.waitForSelector('#iso-high');
  check('la isoterma muestra su umbral', (await page.locator('#iso-high').inputValue()).length > 0);
  await page.screenshot({ path: join(OUT, '03-arcoiris-isoterma.png') });
  await page.locator('label[for="iso-on"]').click();
  await page.getByRole('radio', { name: 'Hierro', exact: true }).click();
  const split = page.getByRole('button', { name: 'Mostrar la foto visible al lado' });
  check('la térmica quedó emparejada con su foto visible', await split.isEnabled());
  await split.click();
  await page.waitForSelector('.compare-pane img');
  await page.screenshot({ path: join(OUT, '04-con-foto-visible.png') });
  await split.click();
  await page.getByRole('tab', { name: 'Medir' }).click();

  // ------------------------------------------------------------------ 9. Exportaciones
  console.log('\n9. Exportaciones');
  const png = await exportItem('Imagen con mediciones');
  const pngBytes = fs.readFileSync(png);
  check('PNG válido de 1920 px de imagen más la escala', pngBytes.subarray(1, 4).toString() === 'PNG' && pngBytes.readUInt32BE(16) > 1920 && pngBytes.readUInt32BE(20) >= 1536, `${pngBytes.readUInt32BE(16)}×${pngBytes.readUInt32BE(20)}`);
  fs.copyFileSync(png, join(OUT, '05-exportada.png'));

  const csv = fs.readFileSync(await exportItem('Temperatura de cada píxel'), 'utf8').trimEnd().split('\r\n');
  const cell = csv[256].split(';')[320];
  check('CSV de 512 filas × 640 columnas', csv.length === 512 && csv[0].split(';').length === 640, `${csv.length}×${csv[0].split(';').length}`);
  check('el CSV trae 31,89 en el píxel (320, 256)', cell === '31,89', cell);

  const tiff = fs.readFileSync(await exportItem('Imagen radiométrica'));
  const ifd = tiff.readUInt32LE(4);
  let strip = 0;
  for (let i = 0; i < tiff.readUInt16LE(ifd); i++) if (tiff.readUInt16LE(ifd + 2 + i * 12) === 273) strip = tiff.readUInt32LE(ifd + 2 + i * 12 + 8);
  const tiffValue = tiff.readFloatLE(strip + (256 * 640 + 320) * 4);
  check('el TIFF guarda el valor exacto de 32 bits (31,888086…)', near(tiffValue, 31.888086318969727, 1e-6), String(tiffValue));
  let tiffMax = -Infinity;
  for (let i = 0; i < 640 * 512; i++) tiffMax = Math.max(tiffMax, tiff.readFloatLE(strip + i * 4));
  check('máxima del TIFF = 50,639153 °C, igual que el núcleo verificado', near(tiffMax, 50.63915252685547, 1e-6), String(tiffMax));

  const mcsv = fs.readFileSync(await exportItem('Mediciones de esta imagen'), 'utf8');
  check('CSV de mediciones con encabezado y filas', mcsv.includes('Medición;Tipo') && mcsv.includes('R1;Rectángulo') && mcsv.includes('Referencia'), mcsv.slice(0, 200));
  const bcsv = fs.readFileSync(await exportItem('Resumen del lote'), 'utf8').trimEnd().split('\r\n');
  check('resumen del lote: encabezado más 5 imágenes', bcsv.length === 6, String(bcsv.length));
  const projectPath = await exportItem('Guardar proyecto');
  const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  const saved = project.images['DJI_20240315104205_0001_T.JPG'];
  check('el proyecto guarda mediciones, referencia y parámetros', project.app === 'thermo' && saved.measurements.length === (await rows().count()) && saved.reference.type === 'measurement');

  // ------------------------------------------------------------------ 10. Informes
  console.log('\n10. Informes');
  await page.getByRole('button', { name: 'Informe', exact: true }).click();
  await page.getByLabel(/Todas \(5\)/).check();
  await page.fill('#rep-company', 'Empresa de prueba');
  await page.fill('#rep-site', 'Línea 66 kV');
  const pdfPath = await download(() => page.getByRole('button', { name: /Generar informe de 5/ }).click());
  const pdf = fs.readFileSync(pdfPath);
  check('informe PDF generado con las 5 imágenes', pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 200000, `${pdf.length} bytes`);
  const pageCount = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  check('el PDF tiene portada con resumen más una página por imagen', pageCount >= 6, `${pageCount} páginas`);

  await page.getByRole('button', { name: 'Informe', exact: true }).click();
  await page.getByLabel(/La imagen abierta/).check();
  await page.getByRole('radio', { name: 'Word (editable)' }).click();
  const docxPath = await download(() => page.getByRole('button', { name: /Generar informe de 1/ }).click());
  const docx = unzipSync(new Uint8Array(fs.readFileSync(docxPath)));
  const documentXml = strFromU8(docx['word/document.xml']);
  check('informe Word con sus dos imágenes (térmica y visible) y la tabla de mediciones', Object.keys(docx).filter((k) => k.startsWith('word/media/')).length === 2 && documentXml.includes('Rectángulo') && documentXml.includes('Empresa de prueba'));

  // ------------------------------------------------------------------ 11. Lote
  console.log('\n11. Vista de lote');
  await page.getByRole('tab', { name: /Lote/ }).click();
  await page.waitForSelector('.library-table tbody tr');
  check('la tabla del lote lista las 5 imágenes', (await page.locator('.library-table tbody tr').count()) === 5);
  check('marca la imagen que tiene foto visible', (await page.locator('.library-table').innerText()).includes('con foto'));
  await page.fill('#lib-min', '50');
  await page.waitForFunction(() => document.querySelectorAll('.library-table tbody tr').length < 5);
  check('el filtro «máxima desde 50» deja solo las imágenes que la superan', (await page.locator('.library-table tbody tr').count()) === 2, String(await page.locator('.library-table tbody tr').count()));
  await page.fill('#lib-min', '');
  await page.getByRole('button', { name: /^Máxima/ }).click();
  const firstMax = num(await page.locator('.library-table tbody tr').first().locator('td.num').first().innerText());
  check('ordena por temperatura máxima, la mayor primero', near(firstMax, 53.9, 0.6), String(firstMax));
  await page.screenshot({ path: join(OUT, '06-lote.png') });
  await page.getByRole('tab', { name: 'Análisis' }).click();

  // ------------------------------------------------------------------ 12. Recuperar un proyecto
  console.log('\n12. Proyecto guardado');
  const expectedRows = saved.measurements.length;
  await page.reload();
  await page.waitForSelector(viewer);
  await page.setInputFiles(fileInput, [thermalPaired, ...m3t]);
  await page.waitForFunction(() => document.querySelectorAll('.film').length === 5, null, { timeout: 20000 });
  await page.locator('.film[title="DJI_20240315104205_0001_T.JPG"]').click();
  await page.waitForFunction(() => document.querySelector('.status-name')?.textContent === 'DJI_20240315104205_0001_T.JPG');
  check('al reabrir las imágenes no quedan mediciones', (await rows().count()) === 0);
  await page.setInputFiles(fileInput, [projectPath]);
  await page.waitForFunction((n) => document.querySelectorAll('.mtable tbody tr').length === n, expectedRows, { timeout: 8000 }).catch(() => {});
  check('abrir el proyecto recupera las mediciones y la referencia', (await rows().count()) === expectedRows && (await page.locator('.ref-chip').count()) === 1);

  // ------------------------------------------------------------------ 13. Archivos que no sirven
  console.log('\n13. Archivos sin datos térmicos o no soportados');
  await page.reload();
  await page.waitForSelector(viewer);
  await page.setInputFiles(fileInput, [recompressed]);
  await page.waitForSelector('.toast.is-error');
  check('una térmica recomprimida se explica como «sin datos térmicos»', (await page.locator('.toast').innerText()).includes('no trae datos térmicos'));
  await page.setInputFiles(fileInput, [join(SAMPLES, 'H20T', 'DJI_0001_R.JPG')]);
  await page.waitForFunction(() => document.querySelector('.toast')?.textContent.includes('H20T'), null, { timeout: 8000 }).catch(() => {});
  check('una cámara no soportada se nombra en el aviso', (await page.locator('.toast').innerText()).includes('H20T'), await page.locator('.toast').innerText());
  check('el ejemplo sigue abierto cuando ningún archivo sirvió', (await page.locator('.status').innerText()).includes('ejemplo'));

  // ------------------------------------------------------------------ 14. Pantalla angosta
  console.log('\n14. Pantalla angosta');
  await page.setViewportSize({ width: 420, height: 820 });
  await page.waitForTimeout(400);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('a 420 px de ancho la página no se desborda hacia el lado', overflow <= 1, `${overflow} px`);
  await page.screenshot({ path: join(OUT, '07-angosta.png'), fullPage: true });

  check('sin errores en la consola del navegador', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(`\n${passed} comprobaciones correctas, ${failed} fallidas.`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
