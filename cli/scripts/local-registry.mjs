import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, open, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const home = resolve(process.env.RODAS_REGISTRY_HOME || join(root, '..', '.artifacts', 'registry'));
const port = Number(process.env.RODAS_REGISTRY_PORT || 4873);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('RODAS_REGISTRY_PORT must be an integer from 1024 to 65535.');
const registry = `http://127.0.0.1:${port}/`;
const stateFile = join(home, 'state.json');
const configFile = join(home, 'config.yaml');
const logFile = join(home, 'registry.log');
const binary = join(home, 'tool', 'node_modules', 'verdaccio', 'bin', 'verdaccio');
const command = process.argv[2] || 'setup';
const npmCli = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
let state = {};

async function save() {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}
async function npm(args, { capture = false, env = {} } = {}) {
  await access(npmCli);
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [npmCli, ...args], { cwd: root, windowsHide: true,
      env: { ...process.env, ...env }, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let output = '', errors = '';
    child.stdout?.on('data', data => { output += data; });
    child.stderr?.on('data', data => { errors += data; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolveResult(output.trim()) : reject(new Error(`npm ${args[0]} failed (${code}).${capture ? '\n' + errors : ''}`)));
  });
}
async function running() {
  try {
    const response = await fetch(`${registry}-/ping`, { signal: AbortSignal.timeout(1500) });
    return response.ok && !!state.identity && response.headers.get('x-powered-by') === state.identity;
  } catch { return false; }
}
async function start() {
  if (await running()) {
    if (!state.pid || state.registry !== registry) throw new Error(`Another registry is already using ${registry}. Choose a different RODAS_REGISTRY_PORT.`);
    console.log(`Local registry is running at ${registry}`);
    return;
  }
  try { await access(binary); } catch {
    console.log('Installing the local registry tool (Verdaccio 6, Node 22+)...');
    await npm(['install', '--prefix', join(home, 'tool'), '--no-save', '--package-lock=false', '--no-audit', '--no-fund',
      '--registry', 'https://registry.npmjs.org/', '--cache', join(home, 'npm-cache'), 'verdaccio@6.11.4']);
  }
  await mkdir(home, { recursive: true, mode: 0o700 });
  state.identity ||= `rodas-local-registry/${randomBytes(16).toString('hex')}`;
  await save();

  await writeFile(configFile, JSON.stringify({
    storage: join(home, 'storage'),
    user_agent: state.identity,
    auth: { htpasswd: { file: join(home, 'htpasswd'), max_users: 1 } },
    uplinks: { npmjs: { url: 'https://registry.npmjs.org/' } },
    packages: {
      'rodas-cli': { access: '$all', publish: '$authenticated', unpublish: '$authenticated' },
      '@*/*': { access: '$all', publish: '$authenticated', proxy: 'npmjs' },
      '**': { access: '$all', publish: '$authenticated', proxy: 'npmjs' },
    },
    web: { enable: false },
    log: { type: 'stdout', format: 'pretty', level: 'warn' },
  }, null, 2));
  const log = await open(logFile, 'a');
  const child = spawn(process.execPath, [binary, '--config', configFile, '--listen', registry], {
    cwd: home, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd],
  });
  let startupError;
  child.on('error', error => { startupError = error; });
  child.unref();
  await log.close();
  if (child.pid) { state.pid = child.pid; state.registry = registry; await save(); }
  for (let attempt = 0; attempt < 60; attempt++) {
    if (startupError) throw startupError;
    if (child.exitCode !== null) throw new Error(`Registry exited during startup. See ${logFile}`);
    if (await running()) { state.pid = child.pid; state.registry = registry; await save(); console.log(`Local registry started at ${registry} (PID ${child.pid}).`); return; }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
  }
  try { child.kill(); } catch {                      }
  throw new Error(`Registry did not start. Port ${port} may be occupied. See ${logFile}`);
}
async function publish() {
  await start();
  if (!state.token) {
    state.password ||= randomBytes(24).toString('hex');
    await save();
    const response = await fetch(`${registry}-/user/org.couchdb.user:rodas-local`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'rodas-local', password: state.password }), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Cannot create/sign into local publisher (HTTP ${response.status}). See ${logFile}`);
    const data = await response.json();
    if (!data.token) throw new Error('Local registry did not return a publisher token.');
    state.token = data.token; await save();
  }

  const publisherConfig = join(home, 'publisher.npmrc');
  await writeFile(publisherConfig, `//127.0.0.1:${port}/:_authToken=\${RODAS_LOCAL_NPM_TOKEN}\n`, { mode: 0o600 });
  await npm(['pack', '--pack-destination', home, '--cache', join(home, 'npm-cache')]);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (pkg.name !== 'rodas-cli') throw new Error('This helper serves the rodas-cli package only.');
  const tarball = join(home, `rodas-cli-${pkg.version}.tgz`);
  const metadata = await fetch(`${registry}rodas-cli/${pkg.version}`, { signal: AbortSignal.timeout(10000) });
  if (metadata.ok) {
    const existing = await metadata.json();
    const digest = createHash('sha1').update(await readFile(tarball)).digest('hex');
    if (existing.dist?.shasum !== digest) throw new Error(`Version ${pkg.version} already exists with different content. Bump the version before publishing again.`);
    console.log(`rodas-cli@${pkg.version} is already published locally.`);
  } else {
    if (metadata.status !== 404) throw new Error(`Local package lookup failed (HTTP ${metadata.status}).`);
    await npm(['publish', tarball, '--registry', registry, '--userconfig', publisherConfig, '--access', 'public',
      '--cache', join(home, 'npm-cache'), '--ignore-scripts', '--provenance=false'], { env: { RODAS_LOCAL_NPM_TOKEN: state.token } });
  }
}
async function main() {
  try { state = JSON.parse(await readFile(stateFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!['setup', 'start', 'publish', 'status', 'reset'].includes(command)) throw new Error('Use setup, start, publish, status, or reset.');
  if (state.registry && state.registry !== registry) throw new Error(`This registry uses ${state.registry}. Use its original port or choose a different RODAS_REGISTRY_HOME.`);
  if (command === 'status') {
    console.log(`Local registry: ${await running() ? 'running' : 'stopped'} (${registry})`);
    console.log(`npm registry: ${await npm(['config', 'get', 'registry'], { capture: true })}`);
    console.log(`Log: ${logFile}`); return;
  }
  if (command === 'reset') {
    const current = await npm(['config', 'get', 'registry'], { capture: true });
    if (current.replace(/\/+$/, '') !== registry.replace(/\/+$/, '')) { console.log('npm already uses a different registry; no settings changed.'); return; }
    if (!state.previousRegistry) throw new Error('No saved previous npm registry. Set one using npm config set registry <url> --location=user.');
    await npm(['config', 'set', 'registry', state.previousRegistry, '--location=user']);
    console.log(`Restored npm registry: ${state.previousRegistry}`); return;
  }
  if (command === 'start') { await start(); return; }
  await publish();
  if (command === 'setup') {
    const previous = await npm(['config', 'get', 'registry'], { capture: true });
    if (previous.replace(/\/+$/, '') !== registry.replace(/\/+$/, '')) { state.previousRegistry = previous; await save(); }
    await npm(['config', 'set', 'registry', registry, '--location=user']);
    const effective = await npm(['config', 'get', 'registry'], { capture: true });
    if (effective.replace(/\/+$/, '') !== registry.replace(/\/+$/, '')) throw new Error('A project .npmrc or environment variable overrides your npm registry. Remove that override to use the local registry.');
    console.log('\nReady. From any directory, run:\n  npm install -g rodas-cli\n  rodas\n\nAfter reboot, run npm run registry from this checkout.\nUndo npm configuration with npm run registry:reset.');
  }
}
main().catch(error => { console.error(`Local registry: ${error.message}`); process.exitCode = 1; });
