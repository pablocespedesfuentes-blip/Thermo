// Hook PostToolUse: después de editar un archivo .ts o .tsx del proyecto, revisa los tipos.
// Si hay errores, se los devuelve a Claude (código de salida 2) para que los corrija de inmediato.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const file = input.tool_response?.filePath ?? input.tool_input?.file_path ?? '';
const inside = relative(root, resolve(root, file));
if (!/\.tsx?$/.test(file) || inside.startsWith('..') || isAbsolute(inside)) process.exit(0);

const run = spawnSync('npx', ['tsc', '--noEmit'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
if (run.status === 0) process.exit(0);
const output = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim() || String(run.error ?? 'tsc no se pudo ejecutar');
process.stderr.write(`Errores de tipos después de editar ${inside}:\n${output.slice(0, 4000)}\n`);
process.exit(2);
