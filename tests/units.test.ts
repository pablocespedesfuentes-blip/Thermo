import { describe, expect, it } from 'vitest';
import { deltaToUnit, formatCount, formatDelta, formatTemp, fromUnit, toUnit } from '../src/core/units';

describe('unidades de temperatura', () => {
  it('convierte de Celsius a Fahrenheit y Kelvin', () => {
    expect(toUnit(100, 'F')).toBeCloseTo(212, 9);
    expect(toUnit(0, 'K')).toBeCloseTo(273.15, 9);
    expect(toUnit(37, 'C')).toBe(37);
  });

  it('convierte de vuelta a Celsius', () => {
    expect(fromUnit(212, 'F')).toBeCloseTo(100, 9);
    expect(fromUnit(273.15, 'K')).toBeCloseTo(0, 9);
  });

  it('una diferencia de temperatura no lleva desplazamiento', () => {
    expect(deltaToUnit(10, 'F')).toBeCloseTo(18, 9);
    expect(deltaToUnit(10, 'K')).toBe(10);
  });

  it('formatea con coma decimal y la unidad', () => {
    expect(formatTemp(23.456, 'C')).toBe('23,5 °C');
    expect(formatTemp(23.456, 'F')).toBe('74,2 °F');
    expect(formatTemp(23.456, 'K', 2)).toBe('296,61 K');
  });

  it('las diferencias llevan signo explícito', () => {
    expect(formatDelta(4.25, 'C')).toBe('+4,3 °C');
    expect(formatDelta(-2, 'C')).toBe('−2,0 °C');
  });

  it('sin dato muestra una raya', () => {
    expect(formatTemp(NaN, 'C')).toBe('—');
    expect(formatTemp(-273.15, 'C')).toBe('—');
  });

  it('usa el signo menos tipográfico en negativos', () => {
    expect(formatTemp(-12.34, 'C')).toBe('−12,3 °C');
  });

  it('los conteos llevan punto como separador de miles', () => {
    expect(formatCount(327680)).toBe('327.680');
    expect(formatCount(950)).toBe('950');
    expect(formatCount(1234567)).toBe('1.234.567');
  });
});
