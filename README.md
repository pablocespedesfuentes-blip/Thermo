# THERMO DJI V2

Analizador de termografías para drones DJI. Abre los archivos R-JPEG originales (Mavic 3T y otras cámaras
de la misma familia), mide temperatura sobre ellos y genera informes. Corre en el navegador: es un solo
archivo HTML, no requiere instalación y las imágenes no salen del computador.

## Cómo usarlo

1. Descarga [`release/THERMO-DJI-V2.html`](release/THERMO-DJI-V2.html).
2. Ábrelo con doble clic (Chrome, Edge o Firefox).
3. Arrastra a la ventana las imágenes de la tarjeta del dron, o una carpeta completa.

Necesita los archivos **originales**: una termografía reenviada por mensajería o correo casi siempre
llega recomprimida y pierde los datos de temperatura, aunque se vea igual.

## Qué agrega la versión 2

- **Áreas sin cielo.** En una línea vista contra el cielo, un rectángulo sobre los aisladores contiene
  sobre todo cielo. El promedio, la mínima y la dispersión de cada área se calculan solo sobre el objeto,
  sin el fondo ni los píxeles de borde, que son mezcla de ambos. La máxima no cambia. Se activa sola
  únicamente cuando hay cielo (una parte del cuadro bajo −20 °C, el límite de medición de la cámara). El
  corte entre cielo y objeto se busca en cada imagen, porque el cielo sube varios grados hacia el
  horizonte; se muestra siempre y se puede cambiar a mano. En otras escenas con un fondo frío separado
  queda como opción, desactivada.
- **Condiciones de la inspección.** La cámara guarda en cada imagen los parámetros que tenía al volar; si
  nadie los cambió, son los de fábrica (emisividad 0,95, 5 m, 50 %, 25 °C). El programa avisa cuáles
  imágenes siguen así y permite fijar de una vez la temperatura del aire, la distancia, la humedad y la
  emisividad de todo el lote, mostrando antes cuánto cambia la imagen abierta.
- **Incertidumbre de cada lectura.** Cada medición muestra entre qué valores queda si la emisividad
  varía ±0,05, la temperatura reflejada ±5 °C, la distancia ±25 % y la humedad ±20 puntos, con el efecto de
  cada parámetro por separado. No incluye la exactitud propia de la cámara.
- **Aviso de objeto no resuelto.** Si el punto medido cae sobre algo de menos de 4 píxeles de ancho, o en
  un borde, el programa lo advierte: ese píxel mezcla temperaturas y la lectura queda corta.
- **Comparación entre fases.** Con «La más fría de las mediciones» como referencia, basta marcar la misma
  pieza en cada fase: cada medición se compara con la más fría de su grupo y se clasifica. Los grupos A, B
  y C sirven para comparar por separado piezas distintas (aisladores con aisladores, conectores con
  conectores). Una medición puesta sobre el cielo queda fuera sin tener que indicarlo.
- **Revisión rápida del lote.** Cada imagen muestra su «exceso»: cuánto supera el punto más caliente a
  la temperatura típica del objeto. Se ordena y filtra por ese valor, y un botón marca las zonas calientes
  de todas las imágenes.
- **Corrección por carga.** Con el porcentaje de carga de la línea, el ΔT se lleva a plena carga
  (ΔT × (100 / carga)^n, con n ajustable) y la severidad se evalúa con ese valor. Solo entre 40 % y
  100 % de carga: con menos no se extrapola (se avisa que la severidad puede estar subestimada) y con
  más no se rebaja lo medido.
- **Criterio de severidad propio.** Umbrales y acciones de la empresa, además de los incluidos.
- **Emisividad desde una temperatura conocida.** Si se conoce la temperatura real de un punto (medida
  con contacto, por ejemplo), calcula la emisividad con que la medición marca ese valor.
- **Fusión con la foto visible.** La termografía se superpone a la foto, completa o solo en lo caliente.
  En el Mavic 3T parte alineada con una calibración medida entre sus dos cámaras (fotos de 48 MP y de
  12 MP). «Alinear automáticamente» afina cada imagen buscando dónde calzan los contornos de la foto y
  los de la termografía, en posición y escala; el ajuste a mano sigue disponible.
- **Guardado automático.** El análisis queda guardado en el navegador y vuelve al abrir las mismas
  imágenes. Si el navegador no deja guardar o se queda sin espacio, lo avisa; el proyecto (JSON) sigue
  siendo la forma de llevar el análisis a otro computador.
- **Excel y Google Earth.** Libro .xlsx con el resumen y las mediciones del lote, y archivo KML con la
  posición y la máxima de cada imagen que tenga GPS.
- **Recorte a −20 °C opcional**, para comparar lecturas del cielo con DJI Thermal Analysis Tool 3.
- **Informe** con columna de evaluación y acción recomendada por medición, y hallazgos por imagen.
- **Informe HTML, listo para el Flash Report.** Un solo archivo que se abre en cualquier navegador. Cada
  imagen va como una vista «IR 01, IR 02…» con su termografía sin anotaciones, un marcador en el píxel de
  cada medición, los valores, la hora de la toma, las coordenadas y la fecha y hora de detección (la del
  análisis, que se puede corregir al generar el informe). Tiene la estructura que lee el extractor del
  formato Flash Report de Confiabilidad, de modo que el hallazgo pasa a la lámina sin copiar datos a mano.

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
  con clasificación de severidad (umbrales tipo NETA MTS, tabla 100.18, o un criterio propio) y
  corrección por carga.
- Detección automática de las zonas más calientes.
- Histograma de la imagen o de una región.
- Escala automática que ignora el cielo de fondo, o por percentiles, completa o manual.
- 14 paletas, isotermas (sobre, bajo o entre umbrales) y unidades °C, °F y K.

**Lote**

- Abre carpetas completas; empareja cada térmica con su foto visible por número de secuencia y hora del
  nombre (el dron las graba con hasta un segundo de diferencia).
- Tabla con máxima, temperatura típica, exceso, parámetros y mediciones de cada imagen; filtro y orden.
- Aplica los parámetros de una imagen a las demás y detecta zonas calientes en todas a la vez.

**Exportación**

- Imagen con mediciones y escala (PNG).
- Temperatura de cada píxel (CSV) e imagen radiométrica (TIFF de 32 bits).
- Mediciones y resumen del lote (CSV con coma decimal, o libro Excel .xlsx).
- Posiciones para Google Earth (KML).
- Informe en PDF o Word, con logo, resumen y una página por imagen.
- Informe en HTML: el mismo contenido en un archivo que se abre en el navegador y que sirve de entrada
  al formato Flash Report.
- Proyecto (JSON): guarda el análisis sin modificar nunca las imágenes originales.

## Cámaras y exactitud

| Estado | Cámaras |
| --- | --- |
| Medición exacta | Mavic 3T · Matrice 30T (modo normal) · Matrice 3TD (modo normal) · Zenmuse H20N · Mavic 2 Enterprise Advanced |
| Medición aproximada | Zenmuse H30T · Matrice 4T (modo normal) · Mavic 2 Enterprise Advanced sin tabla de calibración en el archivo |
| Todavía no | Zenmuse H20T · Zenmuse XT S · Matrice 5T · modos de alta resolución o doble ganancia de Matrice 30T, 3TD y 4T |

«Exacta» significa que el programa calcula la temperatura con el mismo procedimiento que el Thermal SDK de DJI
(el motor de DJI Thermal Analysis Tool 3). La prueba `tests/oracle.test.ts` lo comprueba sobre las 18
imágenes de muestra oficiales de esas cámaras: el resultado coincide bit a bit con los valores del SDK v1.8
registrados por el proyecto abierto [dji-thermal-cli](https://github.com/WinuxNomacs/dji-thermal-cli), con
los parámetros guardados en el archivo y con tres juegos de parámetros modificados por imagen.

Límites de esa verificación:

- La comparación es contra huellas (SHA-256) publicadas por un tercero, no contra una ejecución propia del
  SDK de DJI.
- Las huellas corresponden al SDK v1.8. El proyecto dji-thermal-measurement, que declara equivalencia con
  el SDK v1.9, recorta las temperaturas bajo −20 °C. Ese recorte viene desactivado y se activa en
  Ajustes; sin él, en zonas muy frías (el cielo) se muestran valores más bajos que en DTAT 3.
- Las muestras de DJI no traen cielo frío de fondo ni posición GPS. La exclusión del cielo, el
  emparejamiento, la fusión y la exportación a Google Earth se ajustaron y revisaron con 24 pares reales
  de un Mavic 3T (líneas eléctricas contra el cielo), que no están en el repositorio; las pruebas
  automáticas usan escenas sintéticas modeladas en ellos.
- La calibración de la fusión viene de un solo dron: entre pares varía ±2 px y puede cambiar algo de una
  unidad a otra. No corrige la distorsión de los lentes.
- La alineación automática se probó con esos 24 pares: los alineó todos (coincidencia de contornos entre
  35 % y 70 %) y rechazó 8 combinaciones de foto y termografía que no correspondían (entre 7 % y 19 %).
  El umbral de aceptación, 25 %, sale de esos números. Busca hasta 64 px y ±20 % de escala alrededor de la
  posición estimada; en una escena con pocos contornos puede no encontrar calce.
- Dos de esas 24 imágenes están en modo de baja ganancia. Ninguna muestra del SDK cubre ese modo: se
  calcula con el mismo procedimiento, pero sin una huella contra la cual compararlo.
- Las lecturas no se han comparado directamente con DJI Thermal Analysis Tool 3 sobre las mismas
  imágenes. Conviene hacerlo con algunas.
- El aviso de objeto no resuelto mira el entorno inmediato del píxel medido. Reconoce conductores,
  bordes y puntos calientes pequeños; en una celosía densa, donde todos los píxeles vecinos también son
  mezcla, puede no advertir.

## Desarrollo

```bash
npm install
npm run samples   # baja las imágenes de muestra desde el sitio de DJI (unos 70 MB)
npm test          # pruebas unitarias y verificación contra el SDK
npm run release   # compila release/THERMO-DJI-V2.html
npm run e2e       # maneja la aplicación compilada en un navegador real
```

Sin `npm run samples`, las pruebas que usan imágenes reales se omiten.

Cada subida a GitHub corre los tipos, las pruebas y la compilación (`.github/workflows/pruebas.yml`).

Para trabajar con Claude Code, el repositorio trae su guía (`CLAUDE.md`), dos hooks
(`.claude/settings.json`: revisión de tipos después de cada edición y bloqueo de ediciones a
`release/*.html` y a `tests/fixtures/oracle.json`) y dos servidores MCP (`.mcp.json`: Playwright, para
manejar la aplicación en un navegador, y context7, para consultar documentación de las bibliotecas).

```
src/core/     lectura del R-JPEG, modelo radiométrico, paletas, mediciones, análisis
src/export/   CSV, TIFF, Excel, KML, PDF, Word, HTML, proyecto
src/ui/       interfaz (Preact)
tests/        pruebas (Vitest)
scripts/      descarga de muestras, prueba de punta a punta
```

Créditos y licencias de terceros en [NOTICE.md](NOTICE.md).
