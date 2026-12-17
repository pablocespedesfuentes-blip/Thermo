# THERMO DJI V2: diseño

## Para qué

La versión 1 lee y mide igual que el SDK de DJI. La versión 2 apunta a lo que DTAT 3 no hace y que una
inspección de líneas eléctricas necesita: medir sin que el cielo contamine las áreas, revisar muchas
imágenes rápido, llevar la diferencia de temperatura a plena carga, usar el criterio de severidad de la
empresa y entregar resultados en Excel y en el mapa.

El alcance lo definió Claude: el pedido fue «una versión mejorada» sin más detalle.

## Qué entra

1. **Nombre**: la aplicación pasa a llamarse THERMO DJI V2 (`release/THERMO-DJI-V2.html`).
2. **Áreas sin cielo**: las estadísticas de línea, rectángulo, elipse y polígono pueden excluir el fondo
   frío. Activado por defecto cuando la imagen tiene un fondo separado.
3. **Cribado del lote**: columna «exceso» (máxima menos temperatura típica del objeto) con orden y filtro,
   y detección de zonas calientes en todas las imágenes de una vez.
4. **Criterio propio**: umbrales, etiquetas y acciones de severidad editables.
5. **Corrección por carga**: ΔT estimado a plena carga, ΔT × (100 / carga %)^n, con n configurable.
6. **Emisividad por temperatura conocida**: calcula la emisividad que hace que una medición marque una
   temperatura de referencia (método de la cinta).
7. **Recorte bajo −20 °C** opcional, para igualar el comportamiento del SDK reciente.
8. **Fusión con la foto visible**: la termografía sobre la foto, con opacidad, modo «solo lo caliente» y
   alineación manual.
9. **Guardado automático**: el análisis de cada imagen se recuerda en el navegador y vuelve al reabrirla.
10. **Excel y KML**: libro .xlsx con resumen y mediciones; posiciones de las imágenes para Google Earth.
11. **Informe**: conteo de hallazgos por severidad, acción recomendada y ΔT a plena carga.

## Qué no entra

- Cámaras que dependen de tablas internas del SDK de DJI (H20T, XT S, modos hirp y girp).
- Alineación automática entre térmica y visible por contenido de la imagen.
- Comparación de la misma estructura entre fechas.

## Restricciones

- Sigue siendo un solo archivo HTML, sin servidor y sin dependencias de red.
- La verificación bit a bit contra el SDK (`tests/oracle.test.ts`) debe seguir pasando sin cambios.
- Cada función nueva del núcleo se escribe con su prueba primero.

## Enfoques considerados

- **Seguir en el navegador (elegido)**: mantiene la instalación cero y todo lo verificado en V1.
- **Aplicación de escritorio con el SDK de DJI**: daría las cámaras que faltan, pero exige instalar,
  solo corre en Windows y el SDK no se pudo ejecutar en el entorno de desarrollo.

## Ajustes tras la revisión de código

Una revisión independiente del cambio encontró defectos que modificaron el diseño:

- **Qué es cielo.** Separar dos poblaciones del histograma no basta: una escena de suelo frío y equipo
  tibio también es bimodal. El fondo se excluye por defecto solo cuando al menos el 5 % del cuadro marca
  −20 °C o menos, que es el límite de medición de estas cámaras. Con eso también se reconoce un conductor
  delgado contra el cielo, que ocupa menos del 1 % de la imagen. En escenas bimodales sin cielo la
  exclusión queda disponible, desactivada. Una forma puesta entera sobre el fondo lo mide.
- **Proyectos de la versión 1.** Se leen con la exclusión desactivada, para que sus números no cambien.
  El formato del proyecto pasa a la versión 2.
- **Corrección por carga.** Solo entre 40 % y 100 % de carga. Bajo 40 % la extrapolación no es confiable
  y sobre 100 % rebajaría lo medido.
- **Resúmenes.** «Mayor diferencia» es siempre la diferencia medida; la estimada a plena carga va aparte.
- **Emisividad desde una temperatura conocida.** Se ajusta el valor que la medición muestra: en un punto
  de 3×3 o 5×5, el promedio del bloque.
- **Criterio propio.** Los umbrales deben ser crecientes; si no lo son, el criterio no se usa y se avisa.
- **Guardado automático.** Lo guardado se valida al leerlo; al faltar espacio se descarta primero lo de
  imágenes que no están abiertas, y si aun así no alcanza se avisa.
- **Archivos exportados.** El texto que va dentro de XML (Excel, KML, Word) se limpia de caracteres que
  XML no admite. Una exportación que falla lo dice.

## Ajustes tras probar con inspecciones reales

Con 24 pares térmica + visible de un Mavic 3T (torres, postes y cadenas de aisladores contra el cielo):

- **El cielo no termina en −20 °C.** Satura cerca de −41 °C arriba y sube hasta −10 o −5 °C hacia el
  horizonte; además, los bordes de las estructuras delgadas son píxeles mezclados que caen en cualquier
  valor intermedio. Con el corte fijo en −20 °C la «temperatura típica» salía negativa. Ahora el corte se
  busca en el valle del histograma entre esa cola fría y el objeto (Otsu sobre lo que queda sobre −20 °C,
  llevado al mínimo entre las dos poblaciones), solo si están separadas por al menos 10 °C, y nunca sobre
  0 °C. En las 24 imágenes quedó entre −7,5 y 0 °C, y la típica entre 2,7 y 16,5 °C.
- **Umbral editable.** Hacia el horizonte el cielo se acerca a la temperatura del aire y no se distingue
  del suelo por temperatura: ninguna regla automática acierta siempre, así que el umbral se muestra y se
  puede cambiar por imagen.
- **Temperatura típica** = mediana del interior del objeto (píxeles que no tocan al fondo).
- **Emparejamiento.** El nombre de la visible trae a veces un segundo más que el de la térmica: se
  empareja por número de secuencia y hora a no más de 3 s.
- **Fusión.** El desfase entre las dos cámaras, medido por correlación de bordes, es constante: con la
  foto de 48 MP, escala ×0,95 y la térmica centrada 9,5 px a la izquierda y 4 px abajo del centro de la
  foto; con la de 12 MP, ×0,87, 9,3 px a la derecha y 1,5 px abajo.
- **Archivos regrabados por DJI Thermal Analysis Tool.** Traen un segundo bloque EXIF y pierden el XMP
  (altura de vuelo, gimbal). El modelo, la fecha, la focal y el GPS se leen del primer bloque.

## Condiciones de la inspección e incertidumbre

Las 24 imágenes reales traían los parámetros de fábrica (emisividad 0,95, 5 m, 50 %, 25 °C) con vuelos a
entre 8 y 23 m. En una de ellas, cambiar la temperatura reflejada/aire de 25 a 0 °C sube la máxima de
16,6 a 23,4 °C, mientras la diferencia entre componentes pasa de 8,3 a 7,5 °C. De ahí salen tres piezas:

- **Aviso de parámetros de fábrica.** Una imagen avisa mientras sus parámetros sean exactamente los de
  fábrica y nadie los haya fijado ni confirmado (`conditionsSet`). Aparece en el panel, en cada fila del
  lote, en un aviso general del lote, en el informe y en el Excel.
- **Diálogo de condiciones.** Fija temperatura reflejada/aire, distancia, humedad y emisividad en las
  imágenes de fábrica, las marcadas o todas; lo que queda en blanco no cambia. Muestra el efecto sobre la
  imagen abierta antes de aplicar. También permite dar por buenos los valores actuales o volver a los que
  guardó la cámara.
- **Sensibilidad de la lectura** (`readingSensitivity`). Variaciones: emisividad ±0,05, temperatura
  reflejada y ambiente ±5 °C, distancia ±25 %, humedad ±20 puntos, respetando los límites de la cámara.
  El rango combina las 16 esquinas, porque la lectura no es lineal en los parámetros.
- **Objeto no resuelto** (`pixelIssue`). Mira el entorno del píxel medido: el fondo local es lo más frío
  en 11×11 y el objeto, lo más caliente en 5×5. Con menos de 8 °C de contraste no se evalúa. Un píxel bajo
  el 25 % del contraste es fondo; entre 25 % y 80 %, borde; sobre 80 %, se mide el ancho a media altura
  en horizontal y vertical, y con menos de 4 píxeles se advierte. No usa la máscara de cielo: sirve
  también para un conector caliente sobre un equipo. En las 24 imágenes reales advierte 2 de 68 zonas
  calientes detectadas automáticamente, y los píxeles mezclados de una torre de celosía.

## Comparación entre fases y alineación automática

- **Referencia «la más fría de cada grupo»** (`{ type: 'coolest' }`). Cada medición pertenece a un grupo
  de componentes similares (A si no se indica; B, C; o fuera). En cada grupo con al menos dos mediciones,
  la más fría hace de referencia y las demás se clasifican contra ella con el criterio de componentes
  similares. Una medición sin grupo elegido que marca −20 °C o menos está sobre el cielo y queda fuera,
  porque si no sería siempre la más fría. `referenceIds` entrega las que hacen de referencia, para la
  tabla, la imagen, el informe y las exportaciones.
- **Alineación automática** (`src/core/register.ts`, `src/ui/align.ts`). Se comparan mapas de bordes
  (magnitud del gradiente, recortada en su percentil 99,5): las dos cámaras ven brillos distintos, pero los
  contornos están en el mismo lugar. Tres pasos: a un cuarto de resolución, 19 escalas de 0,80 a 1,16 y
  desplazamientos de hasta 64 px; a media resolución, ±2 % de escala y ±8 px; a resolución completa,
  ±0,5 % y ±2 px. Siempre parte de la estimación de las cámaras, no de un ajuste manual: partiendo de una
  posición movida a mano no llegaba al calce y aceptaba uno malo.
- **Umbral.** Con los 24 pares reales, el calce correcto da entre 35 % y 70 % de coincidencia; una foto
  que no corresponde, entre 7 % y 19 %. Se acepta desde 25 %.
- **Validación.** Los resultados coinciden con el registro hecho fuera del programa (mediana: escala
  ×0,945 contra ×0,95; 9,4 px contra 9,5 px). En la prueba de punta a punta la foto es la misma escena en
  gris, al doble de tamaño y corrida; el margen se rellena con la escena reflejada porque un marco liso
  mete un borde falso justo en el límite de la termografía y sesga la escala.

## Informe HTML para el Flash Report

El hallazgo de una inspección se comunica con el formato Flash Report de Confiabilidad: una lámina con
qué, dónde, cuándo, área afectada y acciones. Ese formato tiene un extractor (`extract_dji_html.py`) que
lee un informe termográfico en HTML y saca de cada vista la termografía, la foto, los marcadores, las
temperaturas, la hora y las coordenadas. El informe HTML de Thermo (`src/export/html.ts`) se escribe con
la estructura que ese extractor busca, sin tocar el extractor.

- **Lo que el extractor exige.** La termografía como PNG en su tamaño nativo y sin anotaciones, antes del
  `<svg viewBox="0 0 ancho alto">` de sus marcadores; cada marcador como `<rect>` seguido de `<text>` con
  la etiqueta, centrado en el píxel medido; `<h1>archivo</h1><time>fecha</time><h2>Measurements</h2><table>`
  con filas etiqueta, tipo y valor en °C con punto decimal; y una segunda tabla con la fila `Coordinates`.
  Las palabras en inglés y los números con punto quedan en el archivo, pero la hoja de estilos muestra el
  texto en español y los valores con coma. El archivo no lleva programas ni enlaces.
- **El marcador va en el píxel que da el valor**: el centro de un punto, o el píxel más caliente de una
  línea o un área (`readingPixel`). Así la etiqueta que el Flash Report dibuja queda sobre el componente.
- **Numeración de las vistas.** El extractor numera cada vista con el «(N)» del nombre del archivo y, si
  no lo trae, con su posición. `viewIds` sigue la misma regla para que el «IR 07» del informe sea el de
  las imágenes extraídas. Si dos vistas quedaran con el mismo número, el extractor escribiría una imagen
  sobre la otra: en ese caso todas se numeran por posición y los paréntesis del nombre se escriben como
  entidades, que se ven igual pero el extractor no reconoce. Los archivos se ordenan con los números por
  su valor (`compareNames`), para que «(7)» vaya antes que «(12)».
- **Fotos visibles.** El extractor toma por foto de una vista todo JPEG de más de 1000 px de ancho y las
  reparte por orden. Eso solo sirve si todas las vistas traen foto. Si a alguna le falta, las demás se
  reducen a 1000 px (`photosForFlashReport`): se ven en el informe, el extractor no las toma y ninguna
  termina en la vista equivocada. El diálogo lo avisa antes de generar.
- **Fecha de detección.** En un hallazgo de inspección, el «cuándo» del Flash Report es el momento del
  análisis, no el de la toma. El informe lo lleva como «Análisis realizado», con la hora actual por
  defecto y editable en el diálogo; las horas de las tomas van aparte.
- **Validación.** `tests/html.test.ts` y la prueba de punta a punta leen el informe con las mismas
  expresiones regulares del extractor. Además, el extractor real se corrió sobre informes generados con
  inspecciones reales (pares completos, fotos solo en algunas vistas, archivos «(N)» y números repetidos)
  y sus marcadores se usaron con el anotador del formato para comprobar que caen sobre los componentes.

