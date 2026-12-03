/**
 * Texto listo para ir dentro de un documento XML (Excel, KML, Word).
 * Además de escapar los caracteres reservados, quita los que XML 1.0 no admite: los de control
 * (un salto de línea manual pegado desde Word, por ejemplo) y las mitades sueltas de pares sustitutos.
 * Un solo carácter inválido basta para que el programa que abre el archivo lo rechace completo.
 */
export function xmlText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x26) out += '&amp;';
    else if (c === 0x3c) out += '&lt;';
    else if (c === 0x3e) out += '&gt;';
    else if (c === 0x22) out += '&quot;';
    else if (c < 0x20) {
      if (c === 0x09 || c === 0x0a || c === 0x0d) out += text[i];
    } else if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
      }
    } else if ((c >= 0xdc00 && c <= 0xdfff) || c === 0xfffe || c === 0xffff) {
      // mitad baja suelta o no-carácter: se descarta
    } else out += text[i];
  }
  return out;
}
