import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
for (const dir of ['electron', 'scripts', 'test']) {
  for (const name of await readdir(new URL('../' + dir + '/', import.meta.url))) {
    if (!/\.(mjs|cjs)$/.test(name)) continue;
    const result = spawnSync(process.execPath, ['--check', dir + '/' + name], { encoding: 'utf8' });
    if (result.status) { process.stderr.write(result.stderr); process.exit(1); }
  }
}
console.log('Desktop JavaScript syntax checks passed.');
