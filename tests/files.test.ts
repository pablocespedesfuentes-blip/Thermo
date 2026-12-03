import { describe, expect, it } from 'vitest';
import { parseDjiName, pairKey } from '../src/core/files';

describe('nombres de archivo DJI', () => {
  it('reconoce la térmica, la visible y el zoom de una misma captura', () => {
    expect(parseDjiName('DJI_20240315104205_0001_T.JPG')).toEqual({ key: 'DJI_20240315104205_0001', kind: 'thermal' });
    expect(parseDjiName('DJI_20240315104205_0001_V.JPG')).toEqual({ key: 'DJI_20240315104205_0001', kind: 'wide' });
    expect(parseDjiName('DJI_20240315104205_0001_Z.jpeg')).toEqual({ key: 'DJI_20240315104205_0001', kind: 'zoom' });
    expect(parseDjiName('DJI_20240315104205_0001_W.JPG')).toEqual({ key: 'DJI_20240315104205_0001', kind: 'wide' });
  });

  it('acepta un sufijo de misión entre la secuencia y el tipo', () => {
    expect(parseDjiName('DJI_20240315104205_0007_T_Torre12.JPG')).toEqual({ key: 'DJI_20240315104205_0007', kind: 'thermal' });
  });

  it('el formato antiguo (DJI_0001_R) no permite emparejar: cada número es una foto distinta', () => {
    expect(parseDjiName('DJI_0001_R.JPG')).toEqual({ key: null, kind: 'thermal' });
    expect(parseDjiName('DJI_0002_W.JPG')).toEqual({ key: null, kind: 'wide' });
  });

  it('un nombre cualquiera no tiene tipo ni clave', () => {
    expect(parseDjiName('foto de la torre.jpg')).toEqual({ key: null, kind: 'unknown' });
  });

  it('pairKey entrega la clave común para emparejar, o null', () => {
    expect(pairKey('DJI_20240315104205_0001_T.JPG')).toBe('DJI_20240315104205_0001');
    expect(pairKey('IMG_1234.JPG')).toBeNull();
  });
});
