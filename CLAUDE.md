# THERMO DJI V2

Analizador de termografías R-JPEG de drones DJI (Mavic 3T y familia). Aplicación web que se entrega como
un solo archivo HTML: corre en el navegador, sin servidor y sin red. La usan termógrafos que inspeccionan
líneas eléctricas; una temperatura o una severidad equivocada es el error que más cuesta.

## Comandos

```bash
npm install
npm run samples     # baja las imágenes de muestra de DJI (unos 70 MB) a .cache/
npm run typecheck   # tsc --noEmit
npm test            # pruebas unitarias (Vitest) y verificación contra el SDK de DJI
npm run build       # compila dist/index.html
npm run e2e         # maneja dist/index.html en un navegador real; requiere build y samples
npm run release     # build + copia a release/THERMO-DJI-V2.html
```

Antes de dar un cambio por terminado: `npm run typecheck`, `npm test`, `npm run build` y `npm run e2e`,
todos sin fallas. Sin `npm run samples`, las pruebas contra el SDK se omiten: no cuentan como aprobadas.

## Estructura

- `src/core/`: lectura del R-JPEG, modelo radiométrico, paletas, mediciones, análisis. Sin DOM y sin
  importar nada de `src/ui/`.
- `src/export/`: CSV, TIFF, Excel, KML, PDF, Word, HTML, proyecto. `html.ts` es la entrada del formato
  Flash Report: su estructura la fija un extractor externo que la lee con expresiones regulares, y
  `tests/html.test.ts` repite esas expresiones. Un cambio de etiquetas ahí puede romper el Flash Report.
- `src/ui/`: interfaz en Preact con signals. `compute.ts` tiene los cálculos que comparten la pantalla,
  las exportaciones y el informe; un número que aparece en dos lugares sale de ahí.
- `tests/`: Vitest. `tests/fixtures/oracle.json` son huellas de resultados del Thermal SDK de DJI.
- `scripts/e2e.cjs`: prueba de punta a punta con Playwright.
- `docs/superpowers/specs/`: documentos de diseño.

## Reglas

- **Pruebas primero.** Cada cambio de comportamiento parte por una prueba que falla.
- **`tests/fixtures/oracle.json` no se edita.** Si una huella no coincide, el error está en el código.
  En `src/core/radiometry.ts` el orden de las operaciones y los `Math.fround` son parte del resultado:
  cualquier cambio ahí se valida con `tests/oracle.test.ts` y las muestras bajadas.
- **`release/*.html` no se edita a mano.** Se genera con `npm run release`.
- **Nada de imágenes en el repositorio**: ni las muestras de DJI ni las de inspecciones reales, que
  traen la posición GPS de las instalaciones. Las pruebas usan escenas sintéticas.
- **Sin código de terceros copiado.** El cálculo sigue lo que documentan dji-thermal-cli (AGPL) y
  dji-thermal-measurement, pero la implementación es propia. No se incluyen ni se ejecutan binarios del
  SDK de DJI.
- **La aplicación no hace solicitudes de red** y debe seguir siendo un solo archivo: las tipografías y
  las bibliotecas van incluidas. Para guardar archivos se usa `saveFile` (`src/export/save.ts`), que
  también funciona cuando la página está publicada como artefacto.
- **Textos en español de Chile**, para alguien que conoce termografía y no programación. Los números se
  muestran con `formatNumber`, `formatTemp` y `formatDelta` (`src/core/units.ts`): coma decimal y signo
  menos tipográfico. Las temperaturas se guardan y calculan en °C; la unidad solo cambia al mostrar.
- **Cámaras**: una cámara nueva se declara «exacta» solo si pasa la comparación con las huellas del SDK;
  si no, «aproximada» con su advertencia.
- Los mensajes de commit van en español.

## Qué se ha comprobado con imágenes reales

La separación entre cielo y objeto, el emparejamiento térmica + visible y la calibración de la fusión
del Mavic 3T se ajustaron con 24 pares reales de líneas eléctricas. Esas imágenes no están en el
repositorio; lo aprendido quedó en pruebas con escenas sintéticas (`tests/v2.test.ts`,
`tests/files.test.ts`) y en `docs/superpowers/specs/`.
