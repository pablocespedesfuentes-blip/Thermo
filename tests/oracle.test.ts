import { describe, expect, it } from 'vitest';
import oracle from './fixtures/oracle.json';
import { decodeRjpeg, temperaturesFor, type ThermalFrame } from '../src/core/rjpeg';
import type { MeasureParams } from '../src/core/radiometry';
import { Digest, float, int, tuple, type DigestValue } from './helpers/digest';
import { readSample, samplesDir } from './helpers/samples';

/**
 * Verificación contra el Thermal SDK de DJI.
 *
 * El proyecto abierto dji-thermal-cli registró huellas SHA-256 de los resultados de su implementación
 * justo después de comprobar, bit a bit, que coincidían con el SDK v1.8 de DJI sobre las imágenes de
 * muestra del propio SDK. Aquí calculamos las mismas huellas con el lector de Thermo: si coinciden,
 * cada temperatura de cada píxel es idéntica (en sus 32 bits) a la que entrega el SDK.
 *
 * Cubre dos situaciones por imagen: los parámetros guardados en el archivo, y tres juegos de
 * parámetros pseudoaleatorios (emisividad 0,1–1; distancia; humedad; temperatura reflejada −40…100 °C).
 *
 * Necesita las muestras de DJI (`npm run samples`); sin ellas estas pruebas se omiten.
 */
const available = samplesDir() !== null;
const f32 = Math.fround;

interface OracleFile {
  embedded: string;
  randomParams: string;
  distanceMax: number;
  sets: Array<{ distance: number; humidity: number; emissivity: number; reflection: number; ambient_temp: number }>;
}

/** Los parámetros tal como los devuelve el SDK (dirp_get_measurement_params) para el estado dado. */
function paramsValue(p: MeasureParams, air: number): DigestValue {
  return {
    kind: 'dataclass',
    name: 'MeasurementParams',
    fields: [
      float(f32(p.distance)),
      float(f32(f32(f32(p.humidity) / 100) * 100)),
      float(f32(p.emissivity)),
      float(f32(p.reflected)),
      float(f32(air)),
    ],
  };
}

/**
 * Paso dirp_measure_ex. Cuando los parámetros son físicamente imposibles (por ejemplo emisividad muy
 * baja con una temperatura reflejada muy alta) todos los píxeles quedan en 0 K y el SDK, en vez de
 * entregar la imagen, devuelve el error −65.
 */
function measureStep(d: Digest, frame: ThermalFrame, params: MeasureParams): void {
  const data = temperaturesFor(frame, params);
  let anyAboveZero = false;
  for (let i = 0; i < data.length && !anyAboveZero; i++) {
    anyAboveZero = (Math.trunc((data[i] + 273.15) * 16) & 0xffff) !== 0;
  }
  if (!anyAboveZero) d.step('measure_ex', -65, null);
  else d.step('measure_ex', 0, { kind: 'f32array', data, shape: [frame.height, frame.width] });
}

function embeddedDigest(frame: ThermalFrame, fileFields: { reflected: number }): string {
  const d = new Digest();
  d.step('info', 0, tuple(tuple(int(frame.headerVersion), int(1), int(1)), tuple(int(frame.width), int(frame.height))));
  // El SDK informa el campo "reflexión" del archivo y, aparte, el campo de aire.
  d.step('params', 0, paramsValue({ ...frame.stored, reflected: fileFields.reflected }, frame.stored.ambient));
  measureStep(d, frame, frame.stored);
  return d.hex();
}

function randomParamsDigest(frame: ThermalFrame, sets: OracleFile['sets']): string {
  const d = new Digest();
  for (const s of sets) {
    const params: MeasureParams = {
      distance: s.distance,
      humidity: s.humidity,
      emissivity: s.emissivity,
      reflected: s.reflection,
      ambient: s.ambient_temp,
    };
    d.step('set_params', 0, null);
    measureStep(d, frame, params);
    // En estas cámaras el SDK usa la temperatura reflejada también como temperatura del aire.
    d.step('params', 0, paramsValue(params, frame.model.ambientParam ? params.ambient : params.reflected));
  }
  return d.hex();
}

const files = oracle.files as Record<string, OracleFile>;

/**
 * Muestras del Mavic 2 Enterprise Advanced cuyo bloque de calibración viene borrado. El SDK las mide
 * con una tabla interna propia que Thermo no incluye, así que aquí el resultado es aproximado.
 */
const ERASED_CALIBRATION = new Set(['M2EA/DJI_0002_R.JPG', 'M2EA/DJI_0003_R.JPG', 'M2EA/DJI_0004_R.JPG', 'M2EA/DJI_0005_R.JPG']);

describe.skipIf(!available)('archivos sin tabla de calibración propia', () => {
  it.each([...ERASED_CALIBRATION])('%s se abre, pero marcado como aproximado', (key) => {
    const frame = decodeRjpeg(readSample(key));
    expect(frame.warnings).toContain('no-calibration');
    expect(frame.approximate).toBe(true);
  });
});

describe.skipIf(!available)('coincidencia bit a bit con el Thermal SDK de DJI (muestras oficiales)', () => {
  for (const [key, expected] of Object.entries(files)) {
    if (ERASED_CALIBRATION.has(key)) continue;
    describe(key, () => {
      it('mide igual que el SDK con los parámetros guardados en el archivo', () => {
        const bytes = readSample(key);
        const frame = decodeRjpeg(bytes);
        // campo "reflexión" original del archivo (el quinto valor de la cabecera)
        const reflected = fileReflected(bytes, frame);
        expect(embeddedDigest(frame, { reflected })).toBe(expected.embedded);
      });

      it('mide igual que el SDK con tres juegos de parámetros distintos', () => {
        const frame = decodeRjpeg(readSample(key));
        expect(frame.limits.distance[1]).toBe(expected.distanceMax);
        expect(randomParamsDigest(frame, expected.sets)).toBe(expected.randomParams);
      });
    });
  }
});

describe.skipIf(available)('muestras oficiales de DJI', () => {
  it.skip('no disponibles: ejecuta `npm run samples` para habilitar la verificación contra el SDK', () => {});
});

/** Lee el quinto campo de temperatura de la cabecera térmica (reflexión), tal como está en el archivo. */
function fileReflected(bytes: Uint8Array, frame: ThermalFrame): number {
  // Busca el segmento APP4 y lee el float en base + 16.
  let pos = 2;
  while (pos < bytes.length && bytes[pos] === 0xff) {
    const marker = bytes[pos + 1];
    const len = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (marker === 0xe4) {
      const base = pos + 4 + (frame.family === 'iirp' ? 0x20 : 0);
      return new DataView(bytes.buffer, bytes.byteOffset + base + 16, 4).getFloat32(0, true);
    }
    if (marker === 0xda) break;
    pos += 2 + len;
  }
  throw new Error('APP4 no encontrado');
}
