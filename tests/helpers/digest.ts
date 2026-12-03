import { createHash, type Hash } from 'node:crypto';

/**
 * Reproduce el formato de huella que usa el proyecto dji-thermal-cli en tests/test_oracle_digest.py:
 * cada paso (operación, código de retorno, valor) se agrega a un SHA-256 con un prefijo por tipo.
 * Así podemos comparar nuestros resultados con los que ese proyecto registró contra el SDK de DJI.
 */
export type DigestValue =
  | null
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'tuple'; items: DigestValue[] }
  | { kind: 'dataclass'; name: string; fields: DigestValue[] }
  | { kind: 'f32array'; data: Float32Array; shape: [number, number] };

export const int = (value: number): DigestValue => ({ kind: 'int', value });
export const float = (value: number): DigestValue => ({ kind: 'float', value });
export const str = (value: string): DigestValue => ({ kind: 'str', value });
export const tuple = (...items: DigestValue[]): DigestValue => ({ kind: 'tuple', items });

function feed(hash: Hash, v: DigestValue): void {
  if (v === null) {
    hash.update('N');
    return;
  }
  switch (v.kind) {
    case 'int':
      hash.update(`I${v.value}`);
      break;
    case 'float': {
      const buf = Buffer.alloc(8);
      buf.writeDoubleLE(v.value);
      hash.update('F');
      hash.update(buf);
      break;
    }
    case 'str':
      hash.update(`S${v.value}`);
      break;
    case 'tuple':
      hash.update(`T${v.items.length}`);
      for (const item of v.items) feed(hash, item);
      break;
    case 'dataclass':
      hash.update(`D${v.name}`);
      for (const field of v.fields) feed(hash, field);
      break;
    case 'f32array':
      hash.update(`A<f4(${v.shape[0]}, ${v.shape[1]})`);
      hash.update(Buffer.from(v.data.buffer, v.data.byteOffset, v.data.byteLength));
      break;
  }
}

export class Digest {
  private readonly hash = createHash('sha256');

  /** Agrega un paso (operación, código, valor), igual que `_feed(h, (op, code, value))`. */
  step(op: string, code: number, value: DigestValue): this {
    feed(this.hash, tuple(str(op), int(code), value));
    return this;
  }

  hex(): string {
    return this.hash.digest('hex');
  }
}
