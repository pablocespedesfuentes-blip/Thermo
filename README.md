# Thermo

Analizador de termografías para drones DJI. Abre los archivos R-JPEG originales (Mavic 3T y otras cámaras
de la misma familia), mide temperatura sobre ellos y genera informes. Corre en el navegador: es un solo
archivo HTML, no requiere instalación y las imágenes no salen del computador.

## Cómo usarlo

1. Descarga [`release/Thermo.html`](release/Thermo.html).
2. Ábrelo con doble clic (Chrome, Edge o Firefox).
3. Arrastra a la ventana las imágenes de la tarjeta del dron, o una carpeta completa.

Thermo necesita los archivos **originales**: una termografía reenviada por mensajería o correo casi
siempre llega recomprimida y pierde los datos de temperatura, aunque se vea igual.

## Qué hace

**Medición**

- Punto (1 píxel, 3×3 o 5×5), línea con perfil, rectángulo, elipse y polígono; se mueven y redimensionan.
- Máximo, promedio, mínimo, desviación estándar y cantidad de píxeles de cada área, con la posición del
  máximo y del mínimo marcada en la imagen.
- Emisividad, distancia, humedad y temperatura reflejada editables, con los límites de cada cámara.
- Emisividad propia por medición, para medir materiales distintos en la misma imagen.
- Tabla de emisividades de referencia para inspección eléctrica.
- Aviso del tamaño mínimo medible según la distancia (un cable angosto marca menos de lo real).

**Análisis**

- Diferencia de temperatura (ΔT) contra otra medición, contra el ambiente o contra un valor ingresado,
  con clasificación de severidad (umbrales tipo NETA MTS, tabla 100.18).
- Detección automática de las zonas más calientes.
- Histograma de la imagen o de una región.
- Escala automática que ignora el cielo de fondo, o por percentiles, completa o manual.
- 14 paletas, isotermas (sobre, bajo o entre umbrales) y unidades °C, °F y K.

**Lote**

- Abre carpetas completas; empareja cada térmica con su foto visible por nombre de archivo.
- Tabla con máxima, temperatura típica, parámetros y mediciones de cada imagen; filtro y orden.
- Aplica los parámetros de una imagen a las demás.

**Exportación**

- Imagen con mediciones y escala (PNG).
- Temperatura de cada píxel (CSV) e imagen radiométrica (TIFF de 32 bits).
- Mediciones y resumen del lote (CSV con coma decimal, para Excel).
- Informe en PDF o Word, con logo, resumen y una página por imagen.
- Proyecto (JSON): guarda el análisis sin modificar nunca las imágenes originales.

## Cámaras y exactitud

| Estado | Cámaras |
| --- | --- |
| Medición exacta | Mavic 3T · Matrice 30T (modo normal) · Matrice 3TD (modo normal) · Zenmuse H20N · Mavic 2 Enterprise Advanced |
| Medición aproximada | Zenmuse H30T · Matrice 4T (modo normal) · Mavic 2 Enterprise Advanced sin tabla de calibración en el archivo |
| Todavía no | Zenmuse H20T · Zenmuse XT S · Matrice 5T · modos de alta resolución o doble ganancia de Matrice 30T, 3TD y 4T |

«Exacta» significa que Thermo calcula la temperatura con el mismo procedimiento que el Thermal SDK de DJI
(el motor de DJI Thermal Analysis Tool 3). La prueba `tests/oracle.test.ts` lo comprueba sobre las 18
imágenes de muestra oficiales de esas cámaras: el resultado coincide bit a bit con los valores del SDK v1.8
registrados por el proyecto abierto [dji-thermal-cli](https://github.com/WinuxNomacs/dji-thermal-cli), con
los parámetros guardados en el archivo y con tres juegos de parámetros modificados por imagen.

Límites de esa verificación:

- La comparación es contra huellas (SHA-256) publicadas por un tercero, no contra una ejecución propia del
  SDK de DJI.
- Las huellas corresponden al SDK v1.8. El proyecto dji-thermal-measurement, que declara equivalencia con
  el SDK v1.9, recorta las temperaturas bajo −20 °C; Thermo no aplica ese recorte, por lo que en zonas muy
  frías (el cielo) puede mostrar valores más bajos que DTAT 3.
- No hay imágenes de muestra con cielo frío de fondo. Conviene comparar algunas lecturas de tus propias
  imágenes contra DTAT 3.

## Desarrollo

```bash
npm install
npm run samples   # baja las imágenes de muestra desde el sitio de DJI (unos 70 MB)
npm test          # pruebas unitarias y verificación contra el SDK
npm run release   # compila release/Thermo.html
npm run e2e       # maneja la aplicación compilada en un navegador real
```

Sin `npm run samples`, las pruebas que usan imágenes reales se omiten.

```
src/core/     lectura del R-JPEG, modelo radiométrico, paletas, mediciones, análisis
src/export/   CSV, TIFF, PDF, Word, proyecto
src/ui/       interfaz (Preact)
tests/        pruebas (Vitest)
scripts/      descarga de muestras, prueba de punta a punta
```

Créditos y licencias de terceros en [NOTICE.md](NOTICE.md).
