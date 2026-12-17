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

/** Ancho y alto de un JPEG, leídos de su cabecera. */
function jpegSize(buf) {
  for (let i = 2; i + 9 < buf.length && buf[i] === 0xff; i += 2 + buf.readUInt16BE(i + 2)) {
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
  }
  return { width: 0, height: 0 };
}

/**
 * Lee un informe HTML igual que `extract_dji_html.py`, el extractor del formato Flash Report: mismas
 * expresiones y mismas reglas (térmica = último PNG del tamaño del viewBox antes del svg; fotos = los JPEG
 * de más de 1000 px de ancho, repartidos por orden; número de vista = «(N)» del nombre o la posición).
 */
function readHtmlReport(html) {
  const images = [...html.matchAll(/data:image\/(\w+);base64,([A-Za-z0-9+/=]+)/g)].map((m) => {
    const bytes = Buffer.from(m[2], 'base64');
    const size = m[1] === 'png' ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : m[1] === 'jpeg' ? jpegSize(bytes) : { width: 0, height: 0 };
    return { pos: m.index, fmt: m[1], ...size };
  });
  const text = html.replace(/data:[^"')\s]+/g, '[DATA]');
  const svgs = [...html.matchAll(/<svg[^>]*viewBox="0 0 (\d+) (\d+)"[^>]*>.*?<\/svg>/gs)].filter((m) => m[0].includes('<text'));
  const blocks = [...text.matchAll(/<h1>([^<]+)<\/h1>\s*<time>([^<]+)<\/time>\s*<h2>Measurements<\/h2><table>(.*?)<\/table>(.*?)<\/table>/gs)];
  const photos = images.filter((i) => i.fmt === 'jpeg' && i.width > 1000);
  return svgs.map((m, index) => {
    const marks = {};
    for (const r of m[0].matchAll(/<rect([^>]*)>(?:<\/rect>)?\s*<text[^>]*>([^<]+)<\/text>/g)) {
      const a = Object.fromEntries([...r[1].matchAll(/(\w+)="([^"]+)"/g)].map((x) => [x[1], x[2]]));
      marks[r[2]] = [Number(a.x) + Number(a.width ?? 0) / 2, Number(a.y) + Number(a.height ?? 0) / 2];
    }
    const block = blocks[index];
    const temps = {};
    if (block) for (const r of block[3].matchAll(/<tr><td>(\w+)<\/td><td>[^<]+<\/td><td>([\d.\-]+)/g)) temps[r[1]] = Number(r[2]);
    const numbered = /\((\d+)\)/.exec(block ? block[1] : '');
    return {
      id: `IR ${String(numbered ? Number(numbered[1]) : index + 1).padStart(2, '0')}`,
      marks,
      temps,
      thermal: images.filter((i) => i.pos < m.index && i.fmt === 'png' && i.width === Number(m[1]) && i.height === Number(m[2])).pop(),
      photo: photos[index],
      file: block ? block[1].trim() : undefined,
      time: block ? block[2].trim() : undefined,
    };
  });
}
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
  // La foto "visible" que acompaña a la térmica: la misma escena en gris, al doble de tamaño y corrida
  // (70, 40) píxeles dentro de una foto de 1400×1120. Así la alineación automática tiene una respuesta
  // conocida: escala 0,5 y esquina de la foto en (−35, −20).
  const sample = fs.readFileSync(join(SAMPLES, 'M3T', 'DJI_0001_R.JPG'));
  const rawParts = [];
  for (let pos = 2; pos < sample.length && sample[pos] === 0xff && sample[pos + 1] !== 0xda; ) {
    const length = sample.readUInt16BE(pos + 2);
    if (sample[pos + 1] === 0xe3) rawParts.push(sample.subarray(pos + 4, pos + 2 + length));
    pos += 2 + length;
  }
  const visibleB64 = await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const raw = new Uint16Array(bytes.buffer, 0, 640 * 512);
    let min = Infinity;
    let max = -Infinity;
    for (const v of raw) { if (v < min) min = v; if (v > max) max = v; }
    const small = document.createElement('canvas');
    small.width = 640;
    small.height = 512;
    const sctx = small.getContext('2d');
    const data = sctx.createImageData(640, 512);
    for (let i = 0; i < raw.length; i++) {
      const g = Math.round((255 * (raw[i] - min)) / (max - min));
      data.data.set([g, g, g, 255], i * 4);
    }
    sctx.putImageData(data, 0, 0);
    const c = document.createElement('canvas');
    c.width = 1400;
    c.height = 1120;
    const g = c.getContext('2d');
    // Una foto real cubre más que la termografía y no tiene marco: aquí el margen se rellena con la misma
    // escena reflejada, para que no aparezca un borde artificial justo en el límite de la térmica.
    for (const ix of [-1, 0, 1]) {
      for (const iy of [-1, 0, 1]) {
        g.save();
        g.translate(70 + ix * 1280 + (ix ? 1280 : 0), 40 + iy * 1024 + (iy ? 1024 : 0));
        g.scale(ix ? -1 : 1, iy ? -1 : 1);
        g.drawImage(small, 0, 0, 1280, 1024);
        g.restore();
      }
    }
    return c.toDataURL('image/jpeg', 0.92).split(',')[1];
  }, Buffer.concat(rawParts).toString('base64'));
  fs.writeFileSync(visiblePaired, Buffer.from(visibleB64, 'base64'));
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
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), action()]).catch(async (err) => {
      // Si no llega la descarga, lo que haya dicho la aplicación explica por qué.
      const toasts = await page.locator('.toast').allInnerTexts().catch(() => []);
      throw new Error(`${err.message}\n  avisos: ${toasts.join(' | ') || '—'}\n  consola: ${errors.join(' | ') || '—'}`);
    });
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
  const demoR1 = await rowText('R1');
  // El cielo del ejemplo está bajo −29 °C y los aisladores cerca de 11 °C. Con el cielo dentro del
  // rectángulo el promedio sería negativo; sin él, promedio y mínima quedan en el objeto.
  const demoMean = num(demoR1.trim().split(' ')[2]);
  const demoMin = num(demoR1.trim().split(' ')[3]);
  check('en el ejemplo, el rectángulo sobre los aisladores no cuenta el cielo (promedio sobre 10 °C, mínima lejos del cielo)', demoMean > 10 && demoMin > -25, demoR1);
  await page.locator('label[for="m-ignore-bg"]').click();
  await page.waitForFunction(() => /\u2212\d/.test(document.querySelector('.mtable tbody tr:nth-child(3)')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  check('al desactivar «Excluir el cielo», el mínimo vuelve a ser el del cielo', num((await rowText('R1')).trim().split(' ')[3]) < -20, await rowText('R1'));
  await page.locator('label[for="m-ignore-bg"]').click();
  // Tras marcar una casilla el foco queda en ella: los atajos de herramienta deben seguir respondiendo.
  await page.keyboard.press('4');
  check('después de usar una casilla, el atajo «4» sigue eligiendo el rectángulo', (await page.getByRole('button', { name: 'Rectángulo', exact: true }).getAttribute('aria-pressed')) === 'true');
  await page.keyboard.press('1');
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
  check('avisa que la imagen conserva los parámetros de fábrica de la cámara', (await page.locator('[data-testid="factory-warning"]').count()) === 1);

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
  const uncert = (await page.locator('.uncert summary').innerText()).replace(/\s+/g, ' ');
  const [uLow, uHigh] = (uncert.match(/[−-]?\d+,\d/g) || []).map(num);
  check('cada medición muestra su rango si los parámetros están algo errados (contiene 31,9 °C)', uLow < 31.89 && uHigh > 31.89 && uHigh - uLow < 15, uncert);
  check('un punto sobre una superficie amplia no lleva advertencia', (await page.locator('[data-testid="pixel-warning"]').count()) === 0);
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

  await page.fill('#load-percent', '50');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.detail')?.textContent.includes('A plena carga'), null, { timeout: 5000 }).catch(() => {});
  const detail = (await page.locator('.detail').innerText()).replace(/\s+/g, ' ');
  check('con 50 % de carga, +4,7 °C equivale a +19,0 °C a plena carga', detail.includes('+19,0'), detail);
  check('y la severidad pasa a discrepancia mayor', (await page.locator('.sev-chip').innerText()).includes('Discrepancia mayor'));
  await page.fill('#load-percent', '30');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.load')?.textContent.includes('no se estima'), null, { timeout: 5000 }).catch(() => {});
  const lowLoad = (await page.locator('.detail').innerText()).replace(/\s+/g, ' ');
  check('con 30 % de carga no se extrapola: avisa y la severidad vuelve a lo medido', !lowLoad.includes('A plena carga') && (await page.locator('.load').innerText()).includes('no se estima') && (await page.locator('.sev-chip').innerText()).includes('Deficiencia probable'), lowLoad);
  await page.fill('#load-percent', '120');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.load')?.textContent.includes('no se corrige'), null, { timeout: 5000 }).catch(() => {});
  check('con 120 % de carga la diferencia no se rebaja', !(await page.locator('.detail').innerText()).includes('A plena carga') && (await page.locator('.sev-chip').innerText()).includes('Deficiencia probable'));
  await page.fill('#load-percent', '');
  await page.keyboard.press('Enter');
  check('en una escena sin cielo no se ofrece excluir el fondo de las áreas', (await page.locator('#m-ignore-bg').count()) === 0);

  console.log('\n5b. Emisividad a partir de una temperatura conocida');
  await page.locator('.mtable tbody tr').first().click();
  await page.getByRole('button', { name: /Ajustar la emisividad a una temperatura conocida/ }).click();
  await page.fill('#known-temp', '35,70');
  await page.getByRole('button', { name: 'Calcular' }).click();
  await page.waitForSelector('#m-eps');
  const solved = num(await page.locator('#m-eps').inputValue());
  check('35,70 °C conocidos en P1 dan una emisividad de 0,60', near(solved, 0.6, 0.011), String(solved));
  check('y P1 pasa a marcar 35,7 °C', (await rowText('P1')).includes('35,7'), await rowText('P1'));
  // Un punto de 3×3 muestra el promedio de nueve píxeles: el ajuste debe dejar ese promedio en la temperatura conocida.
  await page.getByRole('radio', { name: '3×3' }).click();
  await page.getByRole('button', { name: /Ajustar la emisividad a una temperatura conocida/ }).click();
  await page.fill('#known-temp', '36,50');
  await page.getByRole('button', { name: 'Calcular' }).click();
  await page.waitForFunction(() => document.querySelector('.mtable tbody tr')?.textContent.includes('36,5'), null, { timeout: 5000 }).catch(() => {});
  check('con el punto en 3×3, 36,50 °C conocidos dejan la lectura en 36,5 °C', (await rowText('P1')).includes('36,5'), await rowText('P1'));
  await page.getByRole('radio', { name: '1 px' }).click();
  await page.locator('label[for="m-own-eps"]').click();
  await page.waitForFunction(() => document.querySelector('.stats')?.textContent.includes('31,89'), null, { timeout: 5000 }).catch(() => {});

  console.log('\n5c. Comparación entre fases');
  await page.selectOption('#ref-select', 'coolest');
  await page.waitForSelector('[data-testid="phases-note"]');
  await page.waitForFunction(() => /REF/.test(document.querySelector('.mtable tbody tr')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  check('al comparar fases, la más fría (P1) hace de referencia y R1 queda a +4,7 °C', (await rowText('P1')).includes('REF') && (await rowText('R1')).includes('+4,7'), `${await rowText('P1')} | ${await rowText('R1')}`);
  await page.locator('.mtable tbody tr').first().click();
  await page.getByRole('radio', { name: 'Fuera' }).click();
  await page.waitForFunction(() => !/REF/.test(document.querySelector('.mtable')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  check('una medición dejada fuera no se compara ni hace de referencia', !(await rowText('P1')).includes('REF') && !(await rowText('R1')).includes('+4,7'), `${await rowText('P1')} | ${await rowText('R1')}`);
  await page.getByRole('radio', { name: 'B', exact: true }).click();
  check('ni con otra en un grupo distinto: cada grupo necesita al menos dos', !(await page.locator('.mtable').innerText()).includes('REF'));
  await page.getByRole('radio', { name: 'A', exact: true }).click();
  // de vuelta a la referencia que usa el resto de la prueba
  await page.getByRole('button', { name: 'Usar P1 como referencia' }).click();
  await page.waitForFunction(() => /\+4,7/.test(document.querySelector('.mtable')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  check('se puede volver a una referencia fija', (await rowText('R1')).includes('+4,7'));

  // ------------------------------------------------------------------ 6. Puntos calientes y deshacer
  console.log('\n6. Detección y deshacer');
  await page.getByRole('button', { name: /Detectar/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.mtable tbody tr').length > 2);
  const afterDetect = await rows().count();
  const tableText = (await page.locator('.mtable').innerText()).replace(/\s+/g, ' ');
  check('detecta la zona más caliente de la imagen (50,6 °C)', tableText.includes('50,6'), tableText);
  await page.locator('.mtable tbody tr', { hasText: '50,6' }).first().click();
  const warning = (await page.locator('[data-testid="pixel-warning"]').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  check('esa zona mide unos 2 píxeles: avisa que la cámara no la resuelve y la lectura queda corta', warning.includes('unos 2 píxeles') && (await page.locator('.mtable .tag-warn').count()) >= 1, warning);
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
  const photo = page.getByRole('button', { name: 'Cambiar la vista de la foto visible' });
  check('la térmica quedó emparejada con su foto visible', await photo.isEnabled());
  await photo.click();
  await page.waitForSelector('.compare-pane img');
  await page.screenshot({ path: join(OUT, '04-con-foto-visible.png') });
  await photo.click();
  await page.waitForSelector('#fusion-opacity');
  check('el tercer modo es la fusión, con control de opacidad', (await page.locator('.compare-pane').count()) === 0);
  await page.waitForTimeout(400);
  // el centro de la imagen debe mezclar la foto (azul) con la termografía
  const mixed = await page.evaluate(() => {
    const c = document.querySelector('canvas.viewer-canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(Math.floor(c.width / 2), Math.floor(c.height * 0.3), 1, 1).data;
    return [d[0], d[1], d[2]];
  });
  await page.locator('#fusion-opacity').fill('1');
  await page.waitForTimeout(300);
  const opaque = await page.evaluate(() => {
    const c = document.querySelector('canvas.viewer-canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(Math.floor(c.width / 2), Math.floor(c.height * 0.3), 1, 1).data;
    return [d[0], d[1], d[2]];
  });
  check('con opacidad parcial se ve la foto a través de la termografía', mixed.join() !== opaque.join(), `${mixed} / ${opaque}`);
  await page.locator('#fusion-opacity').fill('0.6');
  await page.locator('label[for="fusion-align"]').click();
  const [fx, fy] = await toScreen(320, 256);
  await page.mouse.move(fx, fy);
  await page.mouse.down();
  await page.mouse.move(fx + 40, fy + 25, { steps: 4 });
  await page.mouse.up();
  await page.waitForSelector('text=Volver a la alineación estimada');
  check('arrastrar en modo alinear mueve la foto y guarda la alineación', true);
  await page.locator('label[for="fusion-align"]').click();
  await page.click('#fusion-auto');
  await page.waitForFunction(() => /alineada|No se encontró|No se pudo/.test(document.querySelector('.toast')?.textContent ?? ''), null, { timeout: 60000 });
  const alignToast = (await page.locator('.toast').innerText()).replace(/\s+/g, ' ');
  check('la alineación automática encuentra el calce entre la foto y la termografía', alignToast.includes('Foto alineada'), alignToast);
  await page.screenshot({ path: join(OUT, '04b-fusion.png') });
  await page.locator('label[for="fusion-hot"]').click();
  await page.waitForSelector('#fusion-from');
  await page.screenshot({ path: join(OUT, '04c-fusion-solo-caliente.png') });
  await page.locator('label[for="fusion-hot"]').click();
  await photo.click();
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
  const xlsx = unzipSync(new Uint8Array(fs.readFileSync(await exportItem('Libro Excel del lote'))));
  const sheet1 = strFromU8(xlsx['xl/worksheets/sheet1.xml']);
  const sheet2 = strFromU8(xlsx['xl/worksheets/sheet2.xml']);
  check('libro Excel: hoja de resumen con las 5 imágenes y hoja de mediciones', (sheet1.match(/<row /g) || []).length === 6 && sheet2.includes('Rectángulo') && sheet1.includes('<v>50.64</v>'), `${(sheet1.match(/<row /g) || []).length} filas`);
  await page.getByRole('button', { name: /Exportar/ }).click();
  check('sin GPS en las imágenes, la exportación a Google Earth queda deshabilitada', await page.getByRole('menuitem', { name: /Google Earth/ }).isDisabled());
  await page.keyboard.press('Escape');
  const projectPath = await exportItem('Guardar proyecto');
  const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  const saved = project.images['DJI_20240315104205_0001_T.JPG'];
  // En la foto de prueba, el centro de la termografía (320, 256) está en el píxel (710, 552) y la escala es 0,5.
  const f = saved.fusion ?? { scale: NaN, dx: NaN, dy: NaN };
  const centre = [(320 - f.dx) / f.scale, (256 - f.dy) / f.scale];
  check('la alineación automática deja la foto donde corresponde (a menos de 2 px térmicos y 0,8 % de escala)', near(f.scale, 0.5, 0.004) && near(centre[0], 710, 4) && near(centre[1], 552, 4), `${JSON.stringify(saved.fusion)} → centro ${centre.map((v) => v.toFixed(1))}`);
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
  check('el informe advierte los parámetros de fábrica, la zona que la cámara no resuelve y qué significa el rango', documentXml.includes('son los de fábrica de la cámara') && documentXml.includes('unos 2 píxeles') && documentXml.includes('Entre paréntesis, el rango de cada lectura'));

  // Informe HTML: es la entrada del formato Flash Report, así que se lee como lo lee su extractor.
  await page.getByRole('button', { name: 'Informe', exact: true }).click();
  await page.getByLabel(/La imagen abierta/).check();
  await page.getByRole('radio', { name: 'HTML (Flash Report)' }).click();
  check('con todas las vistas con foto, el diálogo no advierte nada sobre las fotos', (await page.locator('[data-testid="photos-note"]').count()) === 0);
  await page.fill('#rep-detected', '2026-12-17T08:30');
  const htmlPath = await download(() => page.getByRole('button', { name: /Generar informe de 1/ }).click());
  const html = fs.readFileSync(htmlPath, 'utf8');
  const [view] = readHtmlReport(html);
  check('informe HTML: una vista «IR 01» con el nombre y la hora de la toma', readHtmlReport(html).length === 1 && view.id === 'IR 01' && view.file === 'DJI_20240315104205_0001_T.JPG' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(view.time), `${view.id} · ${view.file} · ${view.time}`);
  check('trae la termografía sin anotaciones en su tamaño nativo (640×512) y la foto visible', !!view.thermal && view.thermal.width === 640 && !!view.photo, JSON.stringify([view.thermal, view.photo]));
  const savedByLabel = Object.fromEntries(saved.measurements.map((m) => [m.label, m]));
  const tableValues = Object.fromEntries(await Promise.all(Object.keys(view.temps).map(async (label) => [label, num((await rowText(label)).split(' ').find((t) => /^[−-]?\d+,\d$/.test(t)))])));
  check('cada medición de la pantalla va con su marcador y su valor', Object.keys(view.temps).length === (await rows().count()) && Object.keys(view.marks).length === (await rows().count()), `${Object.keys(view.temps)} / ${Object.keys(view.marks)}`);
  check('los valores del informe son los de la pantalla', Object.keys(view.temps).every((label) => near(view.temps[label], tableValues[label], 0.051)), JSON.stringify([view.temps, tableValues]));
  const spot = savedByLabel.P1.shape;
  check('el marcador de un punto queda en su píxel, y el de un área en un píxel de la imagen', near(view.marks.P1[0], spot.x, 0.01) && near(view.marks.P1[1], spot.y, 0.01) && Object.values(view.marks).every(([x, y]) => x > 0 && x < 640 && y > 0 && y < 512), JSON.stringify(view.marks));
  check('lleva la fecha de detección que se indicó en el diálogo', html.includes('17-12-2026 a las 08:30 (fecha y hora de detección)'));
  check('el informe HTML no trae programas ni enlaces a la red', !/<script|https?:\/\//.test(html));

  await page.getByRole('button', { name: 'Informe', exact: true }).click();
  await page.getByLabel(/Todas \(5\)/).check();
  await page.getByRole('radio', { name: 'HTML (Flash Report)' }).click();
  check('si solo algunas imágenes tienen foto, el diálogo avisa que el Flash Report no las tomará', (await page.locator('[data-testid="photos-note"]').innerText().catch(() => '')).includes('Solo 1 de las 5'));
  const html5 = fs.readFileSync(await download(() => page.getByRole('button', { name: /Generar informe de 5/ }).click()), 'utf8');
  const views5 = readHtmlReport(html5);
  check('informe HTML del lote: 5 vistas numeradas, cada una con su termografía', views5.length === 5 && views5.map((v) => v.id).join() === 'IR 01,IR 02,IR 03,IR 04,IR 05' && views5.every((v) => v.thermal && v.file), views5.map((v) => `${v.id} ${v.file}`).join(' | '));
  check('con fotos solo en algunas vistas, ninguna queda al alcance del extractor (no las cruzaría de vista)', views5.every((v) => !v.photo) && html5.includes('data:image/jpeg') && html5.includes('data-fotos="parcial"'));

  // ------------------------------------------------------------------ 11. Lote
  console.log('\n11. Vista de lote');
  await page.getByRole('tab', { name: /Lote/ }).click();
  await page.waitForSelector('.library-table tbody tr');
  check('la tabla del lote lista las 5 imágenes', (await page.locator('.library-table tbody tr').count()) === 5);
  check('marca la imagen que tiene foto visible', (await page.locator('.library-table').innerText()).includes('con foto'));

  // Condiciones de la inspección para todo el lote
  const banner = () => page.locator('[data-testid="factory-banner"]');
  check('el lote avisa que las 5 imágenes siguen con los parámetros de fábrica', (await banner().innerText()).includes('Las 5 imágenes siguen'), await banner().innerText().catch(() => 'sin aviso'));
  check('y cada fila lo marca', (await page.locator('.library-table .pill', { hasText: 'de fábrica' }).count()) === 5);
  const tableMax = async () => (await page.locator('.library-table tbody tr', { hasText: 'DJI_20240315104205_0001_T.JPG' }).locator('td.num').first().innerText()).trim();
  const maxBefore = await tableMax();
  await page.getByRole('button', { name: 'Fijar las condiciones' }).click();
  await page.fill('#cond-reflected', '10');
  await page.fill('#cond-distance', '12');
  await page.waitForSelector('.cond-preview');
  const previewText = (await page.locator('.cond-preview').innerText()).replace(/\s+/g, ' ');
  check('el diálogo muestra cuánto cambia la imagen abierta antes de aplicar', /la máxima pasa de 50,6 °C a \d+,\d °C/.test(previewText), previewText);
  await page.fill('#cond-humidity', 'mucha');
  check('un valor que no es número impide aplicar', await page.getByRole('button', { name: /Aplicar a 5 imágenes/ }).isDisabled());
  await page.fill('#cond-humidity', '');
  await page.getByRole('button', { name: /Aplicar a 5 imágenes/ }).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="factory-banner"]'), null, { timeout: 20000 });
  await page.waitForFunction((before) => {
    const row = [...document.querySelectorAll('.library-table tbody tr')].find((r) => r.textContent.includes('DJI_20240315104205_0001_T.JPG'));
    return row && row.querySelector('td.num').textContent.trim() !== before;
  }, maxBefore, { timeout: 20000 });
  const maxAfter = await tableMax();
  check('al aplicar, desaparece el aviso y las temperaturas del lote se recalculan', num(maxAfter) > num(maxBefore) && (await page.locator('.library-table .pill', { hasText: 'de fábrica' }).count()) === 0, `${maxBefore} → ${maxAfter}`);
  const distances = await page.locator('.library-table tbody tr td.num:nth-of-type(6)').allInnerTexts();
  check('la distancia quedó en 12 m en las 5 imágenes', (await page.locator('.library-table tbody').innerText()).split('12,0 m').length - 1 === 5, distances.join(' '));
  // de vuelta a lo que guardó la cámara, para que el resto de la prueba use los valores originales
  await page.getByRole('button', { name: 'Condiciones', exact: true }).click();
  await page.getByRole('button', { name: 'volver a los que guardó la cámara' }).click();
  await page.waitForSelector('[data-testid="factory-banner"]', { timeout: 20000 });
  await page.waitForFunction((before) => {
    const row = [...document.querySelectorAll('.library-table tbody tr')].find((r) => r.textContent.includes('DJI_20240315104205_0001_T.JPG'));
    return row && row.querySelector('td.num').textContent.trim() === before;
  }, maxBefore, { timeout: 20000 });
  check('«volver a los que guardó la cámara» restituye los valores y el aviso', (await tableMax()) === maxBefore && (await banner().innerText()).includes('Las 5 imágenes siguen'));
  await page.fill('#lib-min', '50');
  await page.waitForFunction(() => document.querySelectorAll('.library-table tbody tr').length < 5);
  check('el filtro «máxima desde 50» deja solo las imágenes que la superan', (await page.locator('.library-table tbody tr').count()) === 2, String(await page.locator('.library-table tbody tr').count()));
  await page.fill('#lib-min', '');
  await page.getByRole('button', { name: /^Máxima/ }).click();
  const firstMax = num(await page.locator('.library-table tbody tr').first().locator('td.num').first().innerText());
  check('ordena por temperatura máxima, la mayor primero', near(firstMax, 53.9, 0.6), String(firstMax));
  await page.getByRole('button', { name: /^Exceso/ }).click();
  const topExcess = await page.locator('.library-table tbody tr').first().locator('th').innerText();
  check('ordena por exceso sobre la temperatura típica', topExcess.includes('DJI_0003_R.JPG'), topExcess);
  await page.getByRole('button', { name: /Detectar en todas/ }).click();
  await page.waitForFunction(() => document.querySelector('.toast')?.textContent.includes('Zonas calientes marcadas en 4'), null, { timeout: 20000 }).catch(() => {});
  check('«Detectar en todas» marca las 4 imágenes que no tenían mediciones', (await page.locator('.toast').innerText()).includes('en 4'), await page.locator('.toast').innerText());
  await page.screenshot({ path: join(OUT, '06-lote.png') });
  await page.getByRole('tab', { name: 'Análisis' }).click();

  // ------------------------------------------------------------------ 12. Guardado automático y proyecto
  console.log('\n12. Guardado automático y proyecto');
  const expectedRows = saved.measurements.length;
  const openT = async () => {
    await page.setInputFiles(fileInput, [thermalPaired, ...m3t]);
    await page.waitForFunction(() => document.querySelectorAll('.film').length === 5, null, { timeout: 20000 });
    await page.locator('.film[title="DJI_20240315104205_0001_T.JPG"]').click();
    await page.waitForFunction(() => document.querySelector('.status-name')?.textContent === 'DJI_20240315104205_0001_T.JPG');
    await page.waitForTimeout(300);
  };
  await page.waitForTimeout(900); // deja pasar el guardado automático
  await page.reload();
  await page.waitForSelector(viewer);
  await openT();
  check('al reabrir las mismas imágenes, el análisis vuelve solo', (await rows().count()) === expectedRows && (await page.locator('.ref-chip').count()) === 1, String(await rows().count()));
  await page.getByRole('button', { name: 'Ajustes' }).click();
  await page.getByRole('button', { name: 'Borrar los análisis guardados' }).click();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector(viewer);
  await openT();
  check('tras borrar lo guardado, las imágenes abren sin mediciones', (await rows().count()) === 0);
  await page.setInputFiles(fileInput, [projectPath]);
  await page.waitForFunction((n) => document.querySelectorAll('.mtable tbody tr').length === n, expectedRows, { timeout: 8000 }).catch(() => {});
  check('abrir el proyecto recupera las mediciones y la referencia', (await rows().count()) === expectedRows && (await page.locator('.ref-chip').count()) === 1);

  console.log('\n12b. Criterio propio');
  await page.getByRole('button', { name: 'Ajustes' }).click();
  await page.getByRole('button', { name: 'Crear un criterio propio' }).click();
  await page.fill('#crit-name', 'Estándar interno');
  await page.keyboard.press('Tab');
  await page.selectOption('#set-crit-similar', 'custom');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.criterion-name')?.textContent === 'Estándar interno', null, { timeout: 5000 }).catch(() => {});
  check('el criterio propio se aplica a la clasificación', (await page.locator('.criterion-name').innerText()) === 'Estándar interno');
  await page.getByRole('button', { name: 'Ajustes' }).click();
  await page.getByRole('button', { name: 'Eliminar el criterio propio' }).click();
  await page.keyboard.press('Escape');
  check('al eliminarlo vuelve el criterio incluido', (await page.locator('.criterion-name').innerText()).includes('NETA'));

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

  console.log('\n13b. Recorte bajo −20 °C');
  const tiffMin = async () => {
    const t = fs.readFileSync(await exportItem('Imagen radiométrica'));
    const dir = t.readUInt32LE(4);
    let off = 0;
    for (let i = 0; i < t.readUInt16LE(dir); i++) if (t.readUInt16LE(dir + 2 + i * 12) === 273) off = t.readUInt32LE(dir + 2 + i * 12 + 8);
    let min = Infinity;
    for (let i = 0; i < 640 * 512; i++) min = Math.min(min, t.readFloatLE(off + i * 4));
    return min;
  };
  check('sin recorte, el cielo del ejemplo marca bajo −30 °C', (await tiffMin()) < -30);
  await page.getByRole('button', { name: 'Ajustes' }).click();
  await page.locator('label[for="set-clamp"]').click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('con el recorte activado, la mínima es exactamente −20 °C', (await tiffMin()) === -20);
  await page.getByRole('button', { name: 'Ajustes' }).click();
  await page.locator('label[for="set-clamp"]').click();
  await page.keyboard.press('Escape');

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
