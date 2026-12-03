import { describe, expect, it } from 'vitest';
import {
  buildTemperatureLut,
  humidityTau,
  objectKelvin,
  transmissionQ14,
  type MeasureParams,
  type RadiometricModel,
  type TransmissionGrid,
} from '../src/core/radiometry';

const Q14 = 16384;

function flatGrid(q14: number): TransmissionGrid {
  return {
    temperatures: Float64Array.of(250, 300, 350),
    distances: Float64Array.of(1, 5, 10),
    values: new Uint16Array(9).fill(q14),
  };
}

function model(overrides: Partial<RadiometricModel> = {}): RadiometricModel {
  return {
    grid: flatGrid(Q14),
    humidityVersion: 0,
    reflectionTerm: false,
    ambientParam: false,
    emissivityTable: false,
    ...overrides,
  };
}

const base: MeasureParams = { emissivity: 1, distance: 5, humidity: 50, reflected: 25, ambient: 25 };

describe('objectKelvin (ecuación radiométrica)', () => {
  it('con emisividad 1 y transmisión 1 la temperatura del objeto es la aparente', () => {
    expect(objectKelvin(300, 1, 1, 280, 280)).toBeCloseTo(300, 9);
  });

  it('con emisividad baja y objeto más caliente que el entorno, corrige hacia arriba', () => {
    // (350⁴ − 0,5·300⁴) / 0,5 → 384,745 K
    expect(objectKelvin(350, 0.5, 1, 300, 300)).toBeCloseTo(384.7449979, 6);
  });

  it('descuenta por separado la radiación reflejada y la de la atmósfera', () => {
    expect(objectKelvin(330, 0.8, 0.9, 290, 280)).toBeCloseTo(343.0492193, 6);
  });

  it('un objeto a la misma temperatura que su entorno no cambia, sea cual sea la emisividad', () => {
    expect(objectKelvin(295, 0.3, 0.8, 295, 295)).toBeCloseTo(295, 9);
  });

  it('si la radiación corregida resulta negativa devuelve 0 K en vez de NaN', () => {
    expect(objectKelvin(250, 0.2, 1, 320, 320)).toBe(0);
  });
});

describe('transmissionQ14 (tabla de calibración atmosférica)', () => {
  const grid: TransmissionGrid = {
    temperatures: Float64Array.of(250, 300, 350),
    distances: Float64Array.of(1, 5, 10),
    //            d=1    d=5    d=10
    values: Uint16Array.of(
      16000, 15000, 14000, // 250 K
      16200, 15200, 14200, // 300 K
      16300, 15300, 14300, // 350 K
    ),
  };

  it('en un nodo de la tabla devuelve el valor del nodo', () => {
    expect(transmissionQ14(grid, 300, 5)).toBe(15200);
  });

  it('interpola de forma bilineal entre nodos', () => {
    // centro de la celda (250–300 K, 1–5 m): promedio de 16000, 15000, 16200, 15200
    expect(transmissionQ14(grid, 275, 3)).toBe(15600);
  });

  it('en la última fila de temperatura usa esa fila sin extrapolar', () => {
    expect(transmissionQ14(grid, 900, 1)).toBe(16300);
  });

  it('más allá de la última distancia usa la última columna', () => {
    expect(transmissionQ14(grid, 300, 50)).toBe(14200);
  });

  it('sin tabla de calibración la transmisión es 1', () => {
    expect(transmissionQ14(null, 300, 5)).toBe(Q14);
  });
});

describe('humidityTau (transmisión corregida por humedad)', () => {
  // Valores esperados calculados aparte, con aritmética de precisión simple como la del SDK.
  it('versión 1: 25 °C, 50 % HR, 5 m, objeto a 300 K', () => {
    expect(humidityTau(1, 26.85, 16000, 5, 0.5, 25)).toBe(15941);
  });

  it('versión 1: más distancia y más humedad atenúan más', () => {
    expect(humidityTau(1, 26.85, 16000, 25, 0.9, 25)).toBe(15242);
  });

  it('versión 1: rama de objetos calientes (sobre 410,15 K)', () => {
    expect(humidityTau(1, 226.85, 16000, 5, 0.5, 25)).toBe(15830);
  });

  it('versiones 2 y 3 limitan la distancia a 10 m y escalan el coeficiente', () => {
    expect(humidityTau(2, 26.85, 16000, 25, 0.9, 35)).toBe(15511);
    expect(humidityTau(3, 26.85, 16000, 25, 0.9, 35)).toBe(15754);
  });

  it('bajo 0 °C no aplica corrección', () => {
    expect(humidityTau(1, -13.15, 16000, 5, 0.5, 25)).toBe(16000);
  });

  it('a 1 m o menos no aplica corrección', () => {
    expect(humidityTau(1, 26.85, 16000, 1, 0.9, 25)).toBe(16000);
  });

  it('versión 0 (desactivada) devuelve la transmisión sin cambios', () => {
    expect(humidityTau(0, 26.85, 16000, 25, 0.9, 25)).toBe(16000);
  });
});

describe('buildTemperatureLut', () => {
  it('con emisividad 1 y transmisión 1 cada código vale K = código / 16', () => {
    const lut = buildTemperatureLut(model(), base);
    expect(lut).toHaveLength(16384);
    const code25 = Math.round((25 + 273.15) * 16);
    expect(lut[code25]).toBeCloseTo(code25 / 16 - 273.15, 3);
    const code150 = Math.round((150 + 273.15) * 16);
    expect(lut[code150]).toBeCloseTo(code150 / 16 - 273.15, 3);
  });

  it('si la radiación corregida es negativa entrega el cero absoluto, como el SDK de DJI', () => {
    // aparente 250 K con emisividad 0,2 y entorno a 47 °C: no queda radiación atribuible al objeto
    const lut = buildTemperatureLut(model(), { ...base, emissivity: 0.2, reflected: 46.85 });
    expect(lut[250 * 16]).toBeCloseTo(-273.15, 3);
  });

  it('no recorta las temperaturas bajas: −73 °C aparente sigue siendo −73 °C', () => {
    const lut = buildTemperatureLut(model(), base);
    expect(lut[200 * 16]).toBeCloseTo(200 - 273.15, 3);
  });

  it('devuelve NaN cuando la tabla de calibración da transmisión cero', () => {
    const lut = buildTemperatureLut(model({ grid: flatGrid(0) }), base);
    expect(Number.isNaN(lut[300 * 16])).toBe(true);
  });

  it('es no decreciente con el código crudo', () => {
    const lut = buildTemperatureLut(model({ grid: flatGrid(15000), humidityVersion: 1 }), {
      ...base,
      emissivity: 0.6,
      distance: 12,
      humidity: 80,
    });
    for (let c = 1; c < lut.length; c++) expect(lut[c]).toBeGreaterThanOrEqual(lut[c - 1]);
  });

  it('aplica emisividad y transmisión con la temperatura reflejada como entorno', () => {
    // aparente 320 K, ε 0,95, τ 15000/16384, entorno 25 °C → 322,912 K
    const lut = buildTemperatureLut(model({ grid: flatGrid(15000) }), { ...base, emissivity: 0.95 });
    expect(lut[320 * 16]).toBeCloseTo(322.912000148 - 273.15, 3);
  });

  it('en cámaras sin ambiente separado ignora el parámetro ambiente', () => {
    const m = model({ grid: flatGrid(15000) });
    const a = buildTemperatureLut(m, { ...base, emissivity: 0.9, ambient: -30 });
    const b = buildTemperatureLut(m, { ...base, emissivity: 0.9, ambient: 60 });
    expect(a[330 * 16]).toBe(b[330 * 16]);
  });

  it('en cámaras con ambiente separado sí lo usa', () => {
    const m = model({ grid: flatGrid(14745), reflectionTerm: true, ambientParam: true }); // τ ≈ 0,9
    const lut = buildTemperatureLut(m, { ...base, emissivity: 0.8, reflected: 16.85, ambient: 6.85 });
    // mismos números que la prueba de objectKelvin con τ = 14745/16384
    const tau = 14745 / 16384;
    const expected = ((330 ** 4 - 0.2 * tau * 290 ** 4 - (1 - tau) * 280 ** 4) / (0.8 * tau)) ** 0.25 - 273.15;
    expect(lut[330 * 16]).toBeCloseTo(expected, 3);
  });

  it('reduce la transmisión con la corrección por humedad cuando está activa', () => {
    const dry = buildTemperatureLut(model({ grid: flatGrid(16000) }), { ...base, emissivity: 0.95, distance: 25, humidity: 90 });
    const wet = buildTemperatureLut(model({ grid: flatGrid(16000), humidityVersion: 1 }), {
      ...base,
      emissivity: 0.95,
      distance: 25,
      humidity: 90,
    });
    // objeto más caliente que el entorno: menos transmisión → corrige más hacia arriba
    expect(wet[340 * 16]).toBeGreaterThan(dry[340 * 16]);
  });
});
