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

