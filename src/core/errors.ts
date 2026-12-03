/** Motivos por los que un archivo no se puede abrir como termografía. */
export type ThermoErrorCode =
  /** No es un archivo JPEG. */
  | 'not-jpeg'
  /** El archivo está truncado o dañado. */
  | 'corrupt'
  /** Es un JPEG normal: no trae datos térmicos (foto visible o imagen recomprimida). */
  | 'not-radiometric'
  /** Es un R-JPEG de DJI, pero de una familia de cámara que Thermo todavía no interpreta. */
  | 'unsupported';

export class ThermoError extends Error {
  readonly code: ThermoErrorCode;
  /** Detalle técnico adicional (familia detectada, versión, etc.). */
  readonly detail?: string;

  constructor(code: ThermoErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'ThermoError';
    this.code = code;
    this.detail = detail;
  }
}
