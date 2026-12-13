import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, stat, readdir, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { VERSION } from '../cli/src/config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = join(root, '.artifacts');
const args = new Set(process.argv.slice(2));
const read = async path => JSON.parse(await readFile(join(root, path), 'utf8'));

async function sourceDigest() {
  const hash = createHash('sha256');
  const walk = async relative => {
    const path = join(root, relative);
    const details = await stat(path);
    if (details.isDirectory()) {
      for (const name of (await readdir(path)).sort()) await walk(relative + '/' + name);
    } else {
      hash.update(relative + '\0');
      hash.update(await readFile(path));
    }
  };
  for (const path of ['package.json', 'scripts', '.github/workflows', 'cli/package.json', 'cli/package-lock.json', 'cli/bin', 'cli/src', 'cli/skills', 'cli/scripts', 'cli/test', 'desktop/package.json', 'desktop/package-lock.json', 'desktop/index.html', 'desktop/electron', 'desktop/src', 'desktop/scripts', 'desktop/test', 'desktop/installer', 'desktop/assets']) await walk(path);
  return hash.digest('hex');
}

export async function verifyReleaseMetadata() {
  const expected = VERSION.replace(/^(\d+\.\d+\.\d+)\.(\d+)$/, '$1-$2');
  const manifests = await Promise.all(['package.json', 'cli/package.json', 'desktop/package.json'].map(read));
  if (manifests.some(item => item.version !== expected || item.displayVersion !== VERSION)) throw new Error('Root, CLI, Desktop and display versions must match.');
  for (const directory of ['cli', 'desktop']) {
    const manifest = await read(directory + '/package.json');
    const lock = await read(directory + '/package-lock.json');
    if (lock.version !== expected || lock.packages?.['']?.version !== expected) throw new Error(directory + ' lockfile version mismatch.');
    for (const field of ['dependencies', 'devDependencies']) {
      const entries = value => JSON.stringify(Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b)));
      if (entries(manifest[field]) !== entries(lock.packages[''][field])) throw new Error(directory + ' lockfile dependencies are out of sync.');
    }
  }
  return { version: VERSION, packageVersion: expected };
}

function run(command, parameters, cwd = root) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, parameters, { cwd, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolveRun() : reject(new Error(parameters.join(' ') + ' failed (' + code + ').')));
  });
}
async function npm(directory, parameters) {
  if (!process.env.npm_execpath) throw new Error('Run this gate through npm run release:verify.');
  await run(process.execPath, [process.env.npm_execpath, ...parameters], join(root, directory));
}
async function clearInstallerIntermediates(packageVersion) {
  const directory = join(root, 'desktop/release');
  for (const suffix of ['.nsis.7z', '.nsis.7z.tmp']) {
    const path = join(directory, 'rodas-desktop-' + packageVersion + '-x64' + suffix);
    for (let attempt = 0; ; attempt++) {
      try { await rm(path, { force: true }); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 5) throw error;
        await new Promise(resolveWait => setTimeout(resolveWait, 200 * 2 ** attempt));
      }
    }
  }
}

async function main() {
  if ([...args].some(arg => !['--checks-only', '--metadata-only'].includes(arg))) throw new Error('Use release:verify [--checks-only|--metadata-only].');
  const report = { version: VERSION, startedAt: new Date().toISOString(), mode: args.has('--metadata-only') ? 'metadata' : args.has('--checks-only') ? 'checks' : 'full', steps: [], artifacts: [] };
  await mkdir(artifacts, { recursive: true });
  const step = async (name, action) => {
    console.log('Release gate: ' + name);
    const started = Date.now();
    await action();
    report.steps.push({ name, elapsedMs: Date.now() - started, passed: true });
  };
  try {
    report.sourceDigest = await sourceDigest();
    await step('shared versions and committed lockfiles', verifyReleaseMetadata);
    if (!args.has('--metadata-only')) {
      await step('JavaScript syntax', () => npm('', ['run', 'check']));
      await step('CLI and Desktop tests', () => npm('', ['test']));
      await step('whitespace in working tree', () => run('git', ['diff', '--check']));
      await step('whitespace in index', () => run('git', ['diff', '--cached', '--check']));
      await step('Desktop renderer smoke', () => npm('desktop', ['run', 'smoke']));
      if (!args.has('--checks-only')) {
        if (process.platform !== 'win32') throw new Error('Full installer verification requires Windows. Run --checks-only on other systems.');
        const destination = join(artifacts, 'packages');
        await mkdir(destination, { recursive: true });
        await step('CLI package', () => npm('cli', ['pack', '--ignore-scripts', '--pack-destination', destination]));
        await step('Windows installer build', async () => { await clearInstallerIntermediates((await read('desktop/package.json')).version); await npm('desktop', ['run', 'dist']); });
        await step('packaged Desktop smoke', () => npm('desktop', ['run', 'smoke:packaged']));
        await step('custom installer smoke', () => npm('desktop', ['run', 'smoke:installer']));
        const cliName = 'rodas-cli-' + (await read('cli/package.json')).version + '.tgz';
        const desktopName = 'Rodas-Desktop-' + VERSION + '-Setup.exe';
        for (const [directory, name, sums] of [[destination, cliName, 'SHA256SUMS'], [join(root, 'desktop/release'), desktopName, 'SHA256SUMS-desktop.txt']]) {
          const path = join(directory, name);
          const size = (await stat(path)).size;
          if (!size) throw new Error('Empty release artifact: ' + name);
          const sha256 = createHash('sha256').update(await readFile(path)).digest('hex');
          await writeFile(join(directory, sums), sha256 + '  ' + name + '\n');
          report.artifacts.push({ name, bytes: size, sha256 });
        }
      }
    }
    if (await sourceDigest() !== report.sourceDigest) throw new Error('Release source changed during verification. Rerun the gate to verify one consistent build.');
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.error = error.message;
    process.exitCode = 1;
    console.error(error.message);
  } finally {
    report.finishedAt = new Date().toISOString();
    await writeFile(join(artifacts, 'release-readiness.json'), JSON.stringify(report, null, 2) + '\n');
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
