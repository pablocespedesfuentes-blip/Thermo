import { describe, expect, it } from 'vitest';
import { parseSegments } from '../src/core/jpeg';
import { ThermoError } from '../src/core/errors';
import { buildJpeg, concat, ascii } from './helpers/synth';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof ThermoError ? err.code : `otro: ${String(err)}`;
  }
  return undefined;
}

describe('parseSegments', () => {
  it('rechaza datos que no empiezan con el marcador SOI de JPEG', () => {
    expect(codeOf(() => parseSegments(ascii('no soy un jpeg')))).toBe('not-jpeg');
  });

  it('devuelve los segmentos en orden, con su marcador y su carga útil', () => {
    const bytes = buildJpeg([
      { marker: 0xe1, payload: ascii('uno') },
      { marker: 0xe3, payload: Uint8Array.of(1, 2, 3, 4) },
    ]);
    const segs = parseSegments(bytes);
    expect(segs.map((s) => s.marker)).toEqual([0xe1, 0xe3]);
    expect(Array.from(segs[0].data)).toEqual(Array.from(ascii('uno')));
    expect(Array.from(segs[1].data)).toEqual([1, 2, 3, 4]);
  });

  it('se detiene en el inicio de los datos de imagen (SOS)', () => {
    const bytes = concat(
      buildJpeg([{ marker: 0xe1, payload: ascii('a') }]),
      // basura posterior que parece un segmento: no debe leerse
      Uint8Array.of(0xff, 0xe2, 0x00, 0x03, 0x41),
    );
    expect(parseSegments(bytes).map((s) => s.marker)).toEqual([0xe1]);
  });

  it('informa archivo dañado si un segmento declara más bytes de los que existen', () => {
    const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0x00, 0x50, 0x01, 0x02);
    expect(codeOf(() => parseSegments(bytes))).toBe('corrupt');
  });

  it('tolera bytes de relleno 0xFF antes de un marcador', () => {
    const bytes = concat(
      Uint8Array.of(0xff, 0xd8, 0xff, 0xff, 0xff, 0xe1, 0x00, 0x03, 0x41),
      Uint8Array.of(0xff, 0xda, 0x00, 0x02, 0xff, 0xd9),
    );
    const segs = parseSegments(bytes);
    expect(segs).toHaveLength(1);
    expect(segs[0].marker).toBe(0xe1);
    expect(Array.from(segs[0].data)).toEqual([0x41]);
  });
});
