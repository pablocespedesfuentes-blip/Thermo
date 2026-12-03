# Créditos y licencias de terceros

THERMO DJI V2 es un programa independiente. No está afiliado a DJI ni respaldado por DJI. «DJI», «Mavic»,
«Matrice» y «Zenmuse» son marcas de sus dueños; el nombre del programa las menciona solo para indicar con
qué cámaras trabaja.

## Modelo de temperatura

El cálculo de temperatura reproduce el comportamiento del Thermal SDK de DJI para la familia de cámaras
«iirp», tal como lo documentan dos proyectos abiertos:

- [dji-thermal-cli](https://github.com/WinuxNomacs/dji-thermal-cli) (AGPL-3.0)
- [dji-thermal-measurement](https://pypi.org/project/dji-thermal-measurement/)

El programa no incluye código de esos proyectos ni del SDK de DJI: la implementación de `src/core/` es propia.
De dji-thermal-cli se usan, solo en las pruebas, las huellas SHA-256 de resultados que ese proyecto
registró contra el SDK (`tests/fixtures/oracle.json`).

Tampoco incluye las tablas de calibración internas del SDK. Por eso las cámaras que dependen de
ellas aparecen como «medición aproximada» o «todavía no».

## Imágenes de muestra

Las pruebas usan las imágenes de muestra que DJI distribuye con su Thermal SDK. No están en este
repositorio: `npm run samples` las descarga desde el sitio de DJI.

## Componentes incluidos en `release/THERMO-DJI-V2.html`

| Componente | Licencia |
| --- | --- |
| [Preact](https://preactjs.com) y @preact/signals | MIT |
| [jsPDF](https://github.com/parallax/jsPDF) | MIT |
| [fflate](https://github.com/101arrowz/fflate) | MIT |
| Tipografías Barlow y Barlow Semi Condensed (Jeremy Tribby) | SIL Open Font License 1.1 |
| Tipografía IBM Plex Mono (IBM) | SIL Open Font License 1.1 |

Las paletas Inferno, Magma y Viridis se aproximan a las de matplotlib (dominio público, CC0).

## Criterios de severidad

Los umbrales de ΔT por defecto siguen los valores habituales de la tabla 100.18 de ANSI/NETA MTS. Son una
referencia y no reemplazan el estándar de cada empresa, que se puede ingresar como criterio propio en
Ajustes.

La corrección por carga (ΔT × (100 / carga)^n) es la aproximación de uso habitual en termografía
eléctrica; el exponente, 2 por defecto, es ajustable. Con cargas bajas la estimación pierde validez.
