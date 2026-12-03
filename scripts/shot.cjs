// Captura rápida de la aplicación compilada, para revisar el diseño a ojo.
// Uso: node scripts/shot.cjs [salida.png] [ancho] [alto] [archivo1,archivo2...]
const { chromium } = require('playwright');
const { resolve } = require('node:path');

(async () => {
  const [, , out = 'e2e-out/shot.png', width = '1440', height = '900', sample] = process.argv;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('file://' + resolve('dist/index.html'));
  await page.waitForSelector('[data-testid="viewer"]', { timeout: 15000 });
  await page.waitForTimeout(800);
  if (sample) {
    await page.setInputFiles('input[type=file][multiple][accept]', sample.split(','));
    await page.waitForTimeout(1500);
  }
  await page.screenshot({ path: out });
  console.log('errors:', errors.length ? errors : 'none');
  await browser.close();
})();
