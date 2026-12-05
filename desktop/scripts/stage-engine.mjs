import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = resolve(root, '../cli');
const target = join(root, 'engine');
await mkdir(target, { recursive: true });
for (const name of ['src', 'skills', 'bin']) {
  await rm(join(target, name), { recursive: true, force: true });
  await cp(join(source, name), join(target, name), { recursive: true });
}
for (const name of ['package.json', 'LICENSE']) await cp(join(source, name), join(target, name));
console.log('Staged the shared Rodas engine from cli/.');
