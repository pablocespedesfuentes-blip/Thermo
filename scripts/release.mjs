// Copia la aplicación compilada a release/Thermo.html: un solo archivo que se abre con doble clic.
import { copyFileSync, mkdirSync, statSync } from 'node:fs';

mkdirSync('release', { recursive: true });
copyFileSync('dist/index.html', 'release/Thermo.html');
console.log(`release/Thermo.html (${(statSync('release/Thermo.html').size / 1024 / 1024).toFixed(2)} MB)`);
