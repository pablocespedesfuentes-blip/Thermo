import { describe, expect, it } from 'vitest';
import { compareNames, fusionPlacement, parseDjiName, pairKey, pickVisible } from '../src/core/files';

describe('nombres de archivo DJI', () => {
  it('reconoce la térmica, la visible y el zoom de una misma captura', () => {
    expect(parseDjiName('DJI_20240315104205_0001_T.JPG')).toMatchObject({ key: 'DJI_20240315104205_0001', kind: 'thermal' });
    expect(parseDjiName('DJI_20240315104205_0001_V.JPG')).toMatchObject({ key: 'DJI_20240315104205_0001', kind: 'wide' });
    expect(parseDjiName('DJI_20240315104205_0001_Z.jpeg')).toMatchObject({ key: 'DJI_20240315104205_0001', kind: 'zoom' });
    expect(parseDjiName('DJI_20240315104205_0001_W.JPG')).toMatchObject({ key: 'DJI_20240315104205_0001', kind: 'wide' });
  });

  it('acepta un sufijo de misión entre la secuencia y el tipo', () => {
    expect(parseDjiName('DJI_20240315104205_0007_T_Torre12.JPG')).toMatchObject({ key: 'DJI_20240315104205_0007', kind: 'thermal' });
  });

  it('el formato antiguo (DJI_0001_R) no permite emparejar: cada número es una foto distinta', () => {
    expect(parseDjiName('DJI_0001_R.JPG')).toMatchObject({ key: null, kind: 'thermal' });
    expect(parseDjiName('DJI_0002_W.JPG')).toMatchObject({ key: null, kind: 'wide' });
  });

  it('un nombre cualquiera no tiene tipo ni clave', () => {
    expect(parseDjiName('foto de la torre.jpg')).toMatchObject({ key: null, kind: 'unknown' });
  });

  it('pairKey entrega la clave común para emparejar, o null', () => {
    expect(pairKey('DJI_20240315104205_0001_T.JPG')).toBe('DJI_20240315104205_0001');
    expect(pairKey('IMG_1234.JPG')).toBeNull();
  });
});

describe('emparejar una termografía con su foto visible', () => {
  it('el dron graba las dos con hasta un segundo de diferencia en el nombre: igual se emparejan', () => {
    expect(pickVisible('DJI_20240315104203_0002_T.JPG', ['DJI_20240315104204_0002_V.JPG'])).toBe(0);
    expect(pickVisible('DJI_20240315104204_0002_T.JPG', ['DJI_20240315104203_0002_V.JPG'])).toBe(0);
  });

  it('con otro número de secuencia no es la misma captura, aunque la hora coincida', () => {
    expect(pickVisible('DJI_20240315104203_0002_T.JPG', ['DJI_20240315104203_0003_V.JPG'])).toBe(-1);
  });

  it('el mismo número en otro vuelo (minutos u horas después) no se empareja', () => {
    expect(pickVisible('DJI_20240315104203_0002_T.JPG', ['DJI_20240315104903_0002_V.JPG', 'DJI_20240316104203_0002_V.JPG'])).toBe(-1);
  });

  it('funciona al cambiar de minuto, de hora y de día', () => {
    expect(pickVisible('DJI_20240315105959_0007_T.JPG', ['DJI_20240315110000_0007_V.JPG'])).toBe(0);
    expect(pickVisible('DJI_20240315235959_0007_T.JPG', ['DJI_20240316000000_0007_V.JPG'])).toBe(0);
  });

  it('entre varias candidatas elige la más cercana en el tiempo y, a igual distancia, el gran angular', () => {
    const names = ['DJI_20240315104205_0002_Z.JPG', 'DJI_20240315104204_0002_V.JPG', 'DJI_20240315104203_0002_Z.JPG', 'DJI_20240315104203_0002_W.JPG'];
    expect(pickVisible('DJI_20240315104203_0002_T.JPG', names)).toBe(3);
    expect(pickVisible('DJI_20240315104203_0002_T.JPG', names.slice(0, 2))).toBe(1);
  });

  it('los nombres antiguos o ajenos no se emparejan', () => {
    expect(pickVisible('DJI_0001_R.JPG', ['DJI_0001_W.JPG'])).toBe(-1);
    expect(pickVisible('DJI_20240315104203_0002_T.JPG', ['foto.jpg'])).toBe(-1);
  });

  it('parseDjiName entrega la secuencia y la hora de la captura', () => {
    const n = parseDjiName('DJI_20240315104203_0002_T.JPG');
    expect(n.sequence).toBe(2);
    expect(n.time).toBe(Date.UTC(2024, 2, 15, 10, 42, 3));
    expect(parseDjiName('DJI_0001_R.JPG').time).toBeNull();
  });
});

describe('ubicación inicial de la foto visible en el Mavic 3T (calibración medida con pares reales)', () => {
  const thermal = { width: 640, height: 512, focal35: 40, model: 'M3T' };
  const byFocal = (width: number, height: number) => (40 * Math.hypot(640, 512)) / (24 * Math.hypot(width, height));

  it('con la foto de 48 MP: 5 % más chica que lo que dicen las focales y corrida 9,5 px a la derecha y 4 px arriba', () => {
    const p = fusionPlacement(thermal, { width: 8000, height: 6000, focal35: 24 });
    expect(p.scale).toBeCloseTo(byFocal(8000, 6000) * 0.95, 9);
    expect(p.dx).toBeCloseTo((640 - 8000 * p.scale) / 2 + 9.5, 6);
    expect(p.dy).toBeCloseTo((512 - 6000 * p.scale) / 2 - 4, 6);
  });

  it('con la foto de 12 MP el encuadre es otro: tiene su propia corrección', () => {
    const p = fusionPlacement(thermal, { width: 4000, height: 3000, focal35: 24 });
    expect(p.scale).toBeCloseTo(byFocal(4000, 3000) * 0.87, 9);
    expect(p.dx).toBeCloseTo((640 - 4000 * p.scale) / 2 - 9.3, 6);
    expect(p.dy).toBeCloseTo((512 - 3000 * p.scale) / 2 - 1.5, 6);
  });

  it('en otra cámara, o con otra focal, solo se usan las focales', () => {
    const other = fusionPlacement({ ...thermal, model: 'M30T' }, { width: 8000, height: 6000, focal35: 24 });
    expect(other.scale).toBeCloseTo(byFocal(8000, 6000), 9);
    expect(other.dx).toBeCloseTo((640 - 8000 * other.scale) / 2, 6);
    const zoom = fusionPlacement(thermal, { width: 8000, height: 6000, focal35: 162 });
    expect(zoom.dx).toBeCloseTo((640 - 8000 * zoom.scale) / 2, 6);
  });
});


describe('orden de los archivos por nombre', () => {
  it('los números se ordenan por su valor: «(7)» va antes que «(12)»', () => {
    expect(['Empalme (12).JPG', 'Empalme (7).JPG', 'Empalme (1).JPG'].sort(compareNames)).toEqual(['Empalme (1).JPG', 'Empalme (7).JPG', 'Empalme (12).JPG']);
  });

  it('los nombres de la cámara quedan en orden de toma', () => {
    const names = ['DJI_20260909161827_0004_T.JPG', 'DJI_20260909161816_0003_T.JPG', 'DJI_20260909161816_0003_V.JPG'];
    expect([...names].sort(compareNames)).toEqual(['DJI_20260909161816_0003_T.JPG', 'DJI_20260909161816_0003_V.JPG', 'DJI_20260909161827_0004_T.JPG']);
  });
});
