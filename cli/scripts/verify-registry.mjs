import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = join(root, '.artifacts', 'registry-check');
await mkdir(home, { recursive: true });
const userconfig = join(home, 'user.npmrc');
await writeFile(userconfig, 'registry=https://registry.npmjs.org/\n');
const env = { ...process.env, RODAS_REGISTRY_HOME: home, RODAS_REGISTRY_PORT: '14873',
  NPM_CONFIG_USERCONFIG: userconfig, NPM_CONFIG_CACHE: join(home, 'npm-cache'),
  NPM_CONFIG_PREFIX: join(home, 'install') };
for (const key of Object.keys(env)) if (/^npm_config_(registry|userconfig|cache|prefix)$/i.test(key) && !Object.hasOwn({ NPM_CONFIG_USERCONFIG: 1, NPM_CONFIG_CACHE: 1, NPM_CONFIG_PREFIX: 1 }, key)) delete env[key];
const npmCli = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
function run(executable, args) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(executable, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => { output += data; process.stdout.write(data); });
    child.stderr.on('data', data => process.stderr.write(data));
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolveResult(output.trim()) : reject(new Error(`${args.join(' ')} exited ${code}`)));
  });
}
try {
  await run(process.execPath, ['scripts/local-registry.mjs', 'setup']);
  assert.match(await readFile(userconfig, 'utf8'), /registry=http:\/\/127\.0\.0\.1:14873\//);
  await run(process.execPath, [npmCli, 'install', '-g', 'rodas-cli', '--no-audit', '--no-fund']);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  for (const alias of ['rodas', 'rodas-cli', 'rodas-code']) {
    const path = process.platform === 'win32' ? join(home, 'install', `${alias}.cmd`) : join(home, 'install', 'bin', alias);
    const version = process.platform === 'win32' ? await run('cmd.exe', ['/d', '/c', path, '--version']) : await run(path, ['--version']);
    assert.equal(version, `rodas-cli ${pkg.version}`);
  }
  await run(process.execPath, ['scripts/local-registry.mjs', 'reset']);
  assert.match(await readFile(userconfig, 'utf8'), /registry=https:\/\/registry\.npmjs\.org\//);
  console.log('Local registry setup, name-only global install, all three aliases, and npm configuration restoration passed.');
} finally {
  try { const state = JSON.parse(await readFile(join(home, 'state.json'), 'utf8')); if (state.pid) process.kill(state.pid); } catch {                       }
}
