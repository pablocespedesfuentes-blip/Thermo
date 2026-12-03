// Copia la aplicación compilada a release/THERMO-DJI-V2.html: un solo archivo que se abre con doble clic.
import { copyFileSync, mkdirSync, statSync } from 'node:fs';

mkdirSync('release', { recursive: true });
copyFileSync('dist/index.html', 'release/THERMO-DJI-V2.html');
console.log(`release/THERMO-DJI-V2.html (${(statSync('release/THERMO-DJI-V2.html').size / 1024 / 1024).toFixed(2)} MB)`);
