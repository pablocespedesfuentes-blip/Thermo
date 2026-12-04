// Hook PreToolUse: impide editar a mano archivos que no se deben tocar.
import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

const PROTECTED = [
  {
    test: /^release\/[^/]+\.html$/,
    why: 'release/*.html es un archivo generado. Edita el código en src/ y vuelve a compilarlo con `npm run release`.',
  },
  {
    test: /^tests\/fixtures\/oracle\.json$/,
    why: 'tests/fixtures/oracle.json guarda las huellas de referencia del Thermal SDK de DJI. No se edita para hacer pasar una prueba: si una huella no coincide, el error está en el código.',
  },
];

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const file = input.tool_input?.file_path ?? '';
const path = relative(root, resolve(root, file)).split(sep).join('/');
const hit = PROTECTED.find((rule) => rule.test.test(path));
if (hit) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: hit.why } }));
}
