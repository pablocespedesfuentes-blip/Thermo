import { describe, expect, it } from 'vitest';
import { readMetadata } from '../src/core/metadata';
import { parseSegments } from '../src/core/jpeg';
import { buildExif, buildJpeg, buildXmp } from './helpers/synth';
import { readSample, samplesDir } from './helpers/samples';

function meta(segments: Array<{ marker: number; payload: Uint8Array }>) {
  return readMetadata(parseSegments(buildJpeg(segments)));
}

describe('readMetadata: EXIF', () => {
  const exif = buildExif({
    0x010e: { type: 'ascii', value: 'WhiteHot' },
    0x010f: { type: 'ascii', value: 'DJI' },
    0x0110: { type: 'ascii', value: 'M3T' },
    0x0131: { type: 'ascii', value: '10.00.03.09' },
    0x0132: { type: 'ascii', value: '2024:03:15 10:42:07' },
    0x8769: {
      type: 'ifd',
      entries: {
        0x9003: { type: 'ascii', value: '2024:03:15 10:42:05' },
        0x920a: { type: 'rational', value: [[9100, 1000]] },
        0xa405: { type: 'short', value: [40] },
        0xa431: { type: 'ascii', value: '1581F5FKD232500B1234' },
      },
    },
    0x8825: {
      type: 'ifd',
      entries: {
        0x0001: { type: 'ascii', value: 'S' },
        0x0002: { type: 'rational', value: [[34, 1], [10, 1], [1234, 100]] },
        0x0003: { type: 'ascii', value: 'W' },
        0x0004: { type: 'rational', value: [[70, 1], [44, 1], [3000, 100]] },
        0x0005: { type: 'short', value: [0] },
        0x0006: { type: 'rational', value: [[512345, 1000]] },
      },
    },
  });

  it('lee fabricante, modelo y firmware', () => {
    const m = meta([{ marker: 0xe1, payload: exif }]);
    expect(m.make).toBe('DJI');
    expect(m.model).toBe('M3T');
    expect(m.software).toBe('10.00.03.09');
  });

  it('un segundo bloque EXIF sin esos datos (lo agrega DJI Thermal Analysis Tool al guardar) no borra los del primero', () => {
    const added = buildExif({
      0x011a: { type: 'rational', value: [[72, 1]] },
      0x011b: { type: 'rational', value: [[72, 1]] },
      0x0128: { type: 'short', value: [2] },
      0x8769: { type: 'ifd', entries: { 0xa001: { type: 'short', value: [1] } } },
    });
    const m = meta([
      { marker: 0xe1, payload: exif },
      { marker: 0xe1, payload: added },
    ]);
    expect(m.model).toBe('M3T');
    expect(m.software).toBe('10.00.03.09');
    expect(m.dateTime).toBe('2024-03-15T10:42:05');
    expect(m.focalLength35).toBe(40);
    expect(m.serial).toBe('1581F5FKD232500B1234');
    expect(m.gps!.latitude).toBeLessThan(0);
  });

  it('prefiere la fecha de captura original y la entrega en formato ISO', () => {
    const m = meta([{ marker: 0xe1, payload: exif }]);
    expect(m.dateTime).toBe('2024-03-15T10:42:05');
  });

  it('lee la distancia focal, su equivalente en 35 mm y el número de serie', () => {
    const m = meta([{ marker: 0xe1, payload: exif }]);
    expect(m.focalLength).toBeCloseTo(9.1, 6);
    expect(m.focalLength35).toBe(40);
    expect(m.serial).toBe('1581F5FKD232500B1234');
  });

  it('convierte la posición GPS a grados decimales con signo (sur y oeste negativos)', () => {
    const m = meta([{ marker: 0xe1, payload: exif }]);
    expect(m.gps!.latitude).toBeCloseTo(-(34 + 10 / 60 + 12.34 / 3600), 8);
    expect(m.gps!.longitude).toBeCloseTo(-(70 + 44 / 60 + 30 / 3600), 8);
    expect(m.gps!.altitude).toBeCloseTo(512.345, 6);
  });

  it('lee la paleta con que el dron guardó la imagen', () => {
    expect(meta([{ marker: 0xe1, payload: exif }]).description).toBe('WhiteHot');
  });

  it('sin EXIF devuelve metadatos vacíos en vez de fallar', () => {
    expect(meta([])).toEqual({ dji: {} });
  });

  it('un EXIF truncado no hace fallar la lectura', () => {
    const m = meta([{ marker: 0xe1, payload: exif.subarray(0, 40) }]);
    expect(m.dji).toEqual({});
  });
});

describe('readMetadata: XMP de DJI', () => {
  const xmp = buildXmp({
    'drone-dji:GpsLatitude': '-34.170094',
    'drone-dji:GpsLongitude': '-70.741667',
    'drone-dji:AbsoluteAltitude': '+612.45',
    'drone-dji:RelativeAltitude': '+24.90',
    'drone-dji:GimbalYawDegree': '-12.30',
    'drone-dji:GimbalPitchDegree': '+28.50',
    'drone-dji:GimbalRollDegree': '+0.00',
    'drone-dji:FlightYawDegree': '-10.90',
    'drone-dji:LRFStatus': 'Normal',
    'drone-dji:LRFTargetDistance': '18.320',
    'drone-dji:ImageSource': 'InfraredCamera',
  });

  it('lee la altura relativa y absoluta de vuelo', () => {
    const m = meta([{ marker: 0xe1, payload: xmp }]);
    expect(m.relativeAltitude).toBeCloseTo(24.9, 6);
    expect(m.absoluteAltitude).toBeCloseTo(612.45, 6);
  });

  it('lee la orientación del gimbal', () => {
    const m = meta([{ marker: 0xe1, payload: xmp }]);
    expect(m.gimbal).toEqual({ yaw: -12.3, pitch: 28.5, roll: 0 });
  });

  it('lee la distancia del telémetro láser cuando la medición es válida', () => {
    expect(meta([{ marker: 0xe1, payload: xmp }]).lrfDistance).toBeCloseTo(18.32, 6);
  });

  it('descarta la distancia del telémetro si el estado no es normal', () => {
    const bad = buildXmp({ 'drone-dji:LRFStatus': 'OutOfRange', 'drone-dji:LRFTargetDistance': '0.000' });
    expect(meta([{ marker: 0xe1, payload: bad }]).lrfDistance).toBeUndefined();
  });

  it('usa la posición del XMP si el EXIF no trae GPS', () => {
    const m = meta([{ marker: 0xe1, payload: xmp }]);
    expect(m.gps!.latitude).toBeCloseTo(-34.170094, 6);
    expect(m.gps!.longitude).toBeCloseTo(-70.741667, 6);
  });

  it('conserva todos los campos drone-dji para mostrarlos', () => {
    const m = meta([{ marker: 0xe1, payload: xmp }]);
    expect(m.dji.ImageSource).toBe('InfraredCamera');
    expect(m.dji.LRFStatus).toBe('Normal');
  });
});

describe.skipIf(samplesDir() === null)('readMetadata: muestra real del Mavic 3T', () => {
  it('lee modelo, fecha y distancia focal', () => {
    const m = readMetadata(parseSegments(readSample('M3T/DJI_0003_R.JPG')));
    expect(m.make).toBe('DJI');
    expect(m.model).toBe('M3T');
    expect(m.dateTime).toBe('2022-07-23T15:20:21');
    expect(m.focalLength).toBeCloseTo(9.1, 6);
  });
});
