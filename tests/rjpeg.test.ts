import { describe, expect, it } from 'vitest';
import { decodeRjpeg, detectFamily, temperaturesFor } from '../src/core/rjpeg';
import { parseSegments } from '../src/core/jpeg';
import { ThermoError } from '../src/core/errors';
import {
  LEGACY_COLS,
  LEGACY_ROWS,
  ascii,
  buildIirpRjpeg,
  buildJpeg,
  celsiusToRaw,
  concat,
  f32le,
  u16le,
} from './helpers/synth';

function errorOf(fn: () => unknown): ThermoError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ThermoError) return err;
    throw err;
  }
  throw new Error('se esperaba un ThermoError');
}

describe('decodeRjpeg: familia IIRP (Mavic 3T)', () => {
  const raw = [20, 25, 30, 35, 40, 45, 50, 55].map(celsiusToRaw);

  it('lee el tamaño de la imagen desde la cabecera térmica', () => {
    const frame = decodeRjpeg(buildIirpRjpeg({ width: 4, height: 2, raw }));
    expect(frame.width).toBe(4);
    expect(frame.height).toBe(2);
    expect(frame.family).toBe('iirp');
  });

  it('entrega los datos crudos de todos los píxeles, en orden', () => {
    const frame = decodeRjpeg(buildIirpRjpeg({ width: 4, height: 2, raw }));
    expect(Array.from(frame.raw)).toEqual(raw);
  });

  it('une los datos crudos repartidos en varios segmentos APP3', () => {
    const width = 256;
    const height = 200; // 102 400 bytes: dos segmentos
    const big = Array.from({ length: width * height }, (_, i) => celsiusToRaw(10 + (i % 50)));
    const frame = decodeRjpeg(buildIirpRjpeg({ width, height, raw: big }));
    expect(frame.raw.length).toBe(width * height);
    expect(frame.raw[40000]).toBe(big[40000]);
    expect(frame.raw[width * height - 1]).toBe(big[width * height - 1]);
  });

  it('lee los parámetros guardados por la cámara, con la humedad en porcentaje', () => {
    const frame = decodeRjpeg(buildIirpRjpeg({ raw, params: [25, 5, 0.95, 0.5, 25] }));
    expect(frame.stored.distance).toBe(5);
    expect(frame.stored.emissivity).toBeCloseTo(0.95, 6);
    expect(frame.stored.humidity).toBeCloseTo(50, 4);
    expect(frame.stored.reflected).toBe(25);
  });

  it('en cámaras sin ambiente separado, la temperatura reflejada es la que el SDK usa como entorno', () => {
    // campo 0 (el que usa el cálculo) = 18 °C; campo 4 = 30 °C
    const frame = decodeRjpeg(buildIirpRjpeg({ raw, params: [18, 5, 0.95, 0.5, 30] }));
    expect(frame.model.ambientParam).toBe(false);
    expect(frame.stored.reflected).toBe(18);
  });

  it('con emisividad 1 y transmisión 1 la temperatura es la aparente guardada', () => {
    // a 1 m la corrección por humedad no actúa, así que la transmisión queda en 1
    const frame = decodeRjpeg(buildIirpRjpeg({ raw, params: [25, 1, 1, 0.5, 25] }));
    const temps = temperaturesFor(frame, frame.stored);
    expect(temps[0]).toBeCloseTo(20, 1);
    expect(temps[7]).toBeCloseTo(55, 1);
  });

  it('a 5 m la humedad reduce la transmisión y un objeto caliente se corrige hacia arriba', () => {
    const frame = decodeRjpeg(buildIirpRjpeg({ raw, params: [25, 5, 1, 0.5, 25] }));
    const temps = temperaturesFor(frame, frame.stored);
    expect(temps[7]).toBeGreaterThan(55.05);
    expect(temps[7]).toBeLessThan(55.3);
  });

  it('arma la tabla de transmisión con los ejes de la versión de calibración', () => {
    const table = new Uint16Array(LEGACY_ROWS * LEGACY_COLS).fill(16384);
    table[3 * LEGACY_COLS + 5] = 12345;
    const frame = decodeRjpeg(buildIirpRjpeg({ raw, table }));
    const grid = frame.model.grid!;
    expect(grid.temperatures.length).toBe(56);
    expect(grid.distances.length).toBe(64);
    expect(grid.temperatures[0]).toBe(248.15);
    expect(grid.temperatures[55]).toBe(1623.15);
    expect(grid.distances[0]).toBe(0.25);
    expect(grid.distances[63]).toBe(50);
    expect(grid.values[3 * 64 + 5]).toBe(12345);
  });

  it('activa la corrección por humedad versión 1 en calibraciones antiguas', () => {
    const frame = decodeRjpeg(buildIirpRjpeg({ raw, calibrationVersion: 0x14 }));
    expect(frame.model.humidityVersion).toBe(1);
    expect(frame.approximate).toBe(false);
  });

  it('informa los límites de parámetros que acepta la cámara', () => {
    const frame = decodeRjpeg(buildIirpRjpeg({ raw }));
    expect(frame.limits.distance).toEqual([1, 25]);
    expect(frame.limits.emissivity[0]).toBeCloseTo(0.1, 6);
    expect(frame.limits.emissivity[1]).toBe(1);
    expect(frame.limits.humidity).toEqual([1, 100]);
    expect(frame.limits.reflected).toEqual([-40, 100]);
  });
});

describe('decodeRjpeg: archivos que no se pueden medir', () => {
  it('un JPEG sin datos térmicos se informa como no radiométrico', () => {
    const plain = buildJpeg([{ marker: 0xe0, payload: ascii('JFIF\0') }]);
    expect(errorOf(() => decodeRjpeg(plain)).code).toBe('not-radiometric');
  });

  it('una imagen térmica recomprimida (640×512, sin APP3) también es no radiométrica', () => {
    const recompressed = buildJpeg([
      { marker: 0xe0, payload: ascii('JFIF\0') },
      { marker: 0xe2, payload: ascii('ICC_PROFILE\0') },
    ]);
    expect(errorOf(() => decodeRjpeg(recompressed)).code).toBe('not-radiometric');
  });

  it.each([
    ['hirp', 'M3TD/M4T'],
    ['girp', 'M30T'],
  ])('la familia %s se informa como no soportada, nombrándola', (tag) => {
    const header = concat(Uint8Array.of(0xff, 0xd2, 0xd1, 0xff), ascii(tag), new Uint8Array(200));
    const bytes = buildJpeg([
      { marker: 0xe3, payload: u16le([1, 2, 3, 4]) },
      { marker: 0xe4, payload: header },
    ]);
    const err = errorOf(() => decodeRjpeg(bytes));
    expect(err.code).toBe('unsupported');
    expect(err.detail).toContain(tag);
  });

  it('el formato del Zenmuse H20T (dirp) se informa como no soportado', () => {
    const header = concat(Uint8Array.of(0xaa, 0x55, 0x12, 0x06), new Uint8Array(200));
    const bytes = buildJpeg([
      { marker: 0xe3, payload: u16le([1, 2, 3, 4]) },
      { marker: 0xe4, payload: header },
    ]);
    expect(errorOf(() => decodeRjpeg(bytes)).code).toBe('unsupported');
  });

  it('el formato del Zenmuse XT S se informa como no soportado', () => {
    const bytes = buildJpeg([
      { marker: 0xe2, payload: concat(ascii('Plug'), new Uint8Array(60)) },
      { marker: 0xe4, payload: u16le([1, 2, 3, 4]) },
    ]);
    expect(errorOf(() => decodeRjpeg(bytes)).code).toBe('unsupported');
  });

  it('si los datos crudos no calzan con el tamaño declarado, el archivo está dañado', () => {
    const good = buildIirpRjpeg({ width: 4, height: 2, raw: new Array(8).fill(celsiusToRaw(20)) });
    const segs = parseSegments(good);
    // reconstruye el archivo quitando la mitad de los datos crudos
    const rebuilt = buildJpeg(
      segs.map((s) => ({ marker: s.marker, payload: s.marker === 0xe3 ? s.data.subarray(0, 8) : s.data })),
    );
    expect(errorOf(() => decodeRjpeg(rebuilt)).code).toBe('corrupt');
  });
});

describe('decodeRjpeg: variantes de la familia IIRP', () => {
  const raw = [20, 25, 30, 35, 40, 45, 50, 55].map(celsiusToRaw);

  it('lee el formato antiguo del Mavic 2 Enterprise Advanced (cabecera de 224 bytes sin etiqueta)', () => {
    const header = new Uint8Array(224);
    header.set(f32le([25, 5, 0.95, 0.5, 25]), 0);
    header.set(ascii('Mini_640'), 101);
    const pixels = new Array(640 * 512).fill(celsiusToRaw(30));
    const rawBytes = u16le(pixels);
    const chunks = [];
    for (let off = 0; off < rawBytes.length; off += 65532) {
      chunks.push({ marker: 0xe3, payload: rawBytes.subarray(off, Math.min(off + 65532, rawBytes.length)) });
    }
    // tabla sin cabecera: empieza directamente con las transmisiones
    const calib = u16le(new Uint16Array(LEGACY_ROWS * LEGACY_COLS).fill(16384));
    const frame = decodeRjpeg(buildJpeg([...chunks, { marker: 0xe4, payload: header }, { marker: 0xe5, payload: calib }]));
    expect(frame.family).toBe('iirp-legacy');
    expect(frame.width).toBe(640);
    expect(frame.height).toBe(512);
    expect(frame.model.grid!.values.length).toBe(LEGACY_ROWS * LEGACY_COLS);
    expect(frame.model.humidityVersion).toBe(1);
  });

  it('si la cámara no guardó su tabla de calibración, mide con transmisión 1 y lo advierte', () => {
    const bytes = buildIirpRjpeg({ raw });
    const segs = parseSegments(bytes);
    const erased = new Uint8Array(256 + LEGACY_ROWS * LEGACY_COLS * 2).fill(0xff);
    const rebuilt = buildJpeg(segs.map((s) => ({ marker: s.marker, payload: s.marker === 0xe5 ? erased : s.data })));
    const frame = decodeRjpeg(rebuilt);
    expect(frame.model.grid).toBeNull();
    expect(frame.approximate).toBe(true);
    expect(frame.warnings).toContain('no-calibration');
  });
});

describe('detectFamily', () => {
  it('reconoce un R-JPEG IIRP por la etiqueta de su cabecera', () => {
    const bytes = buildIirpRjpeg({ raw: new Array(8).fill(celsiusToRaw(20)) });
    expect(detectFamily(parseSegments(bytes))).toBe('iirp');
  });

  it('devuelve null para un JPEG común', () => {
    expect(detectFamily(parseSegments(buildJpeg([{ marker: 0xe0, payload: ascii('JFIF\0') }])))).toBeNull();
  });
});
