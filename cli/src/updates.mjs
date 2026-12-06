import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { atomicJson, dataDir, readJson, VERSION } from './config.mjs';

export const RELEASE_REPOSITORY = 'Rodas-Industries/rodas-code';
export const RELEASES_URL = 'https://api.github.com/repos/' + RELEASE_REPOSITORY + '/releases';
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const LIMIT = 30 * 1024 * 1024;
const statePath = home => join(home, 'updates.json');
export function stableVersion(value) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value || '');
  const parts = match?.slice(1).map(Number);
  return parts?.every(Number.isSafeInteger) ? parts : null;
}
function parseVersion(value) {
  if (typeof value !== 'string') return null;
  value = value.replace(/^(v?\d+\.\d+\.\d+)\.(\d+)$/, '$1-$2');
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match || match[0] !== value) return null;
  const core = match.slice(1, 4).map(Number), pre = match[4]?.split('.') || [];
  if (!core.every(Number.isSafeInteger) || pre.some(part => /^0\d+$/.test(part))) return null;
  return { core, pre };
}
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) { if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1; }
  const revision = value => value.pre.length === 1 && /^\d+$/.test(value.pre[0]) ? value.pre[0] : value.pre.length === 0 ? '0' : null;
  const leftRevision = revision(a), rightRevision = revision(b);
  if (leftRevision !== null && rightRevision !== null) {
    if (leftRevision.length !== rightRevision.length) return leftRevision.length > rightRevision.length ? 1 : -1;
    return leftRevision === rightRevision ? 0 : leftRevision > rightRevision ? 1 : -1;
  }
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const left = a.pre[i], right = b.pre[i];
    if (left === right) continue;
    if (left === undefined || right === undefined) return left === undefined ? -1 : 1;
    const numericLeft = /^\d+$/.test(left), numericRight = /^\d+$/.test(right);
    if (numericLeft !== numericRight) return numericLeft ? -1 : 1;
    if (numericLeft && left.length !== right.length) return left.length > right.length ? 1 : -1;
    return left > right ? 1 : -1;
  }
  return 0;
}
export function updateChannel(current = VERSION) {
  const version = parseVersion(current);
  return version && (version.core[0] === 0 || version.pre.length) ? 'preview' : 'stable';
}
export function newerVersion(candidate, current = VERSION) {
  const a = parseVersion(candidate), b = parseVersion(current);
  if (!a || !b) return false;
  return compareVersions(a, b) > 0;
}
function trustedUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) throw new Error('Untrusted update download URL.');
  return url;
}
async function download(url, { fetcher = fetch, limit = LIMIT, missing = false } = {}) {
  for (let redirects = 0; redirects < 6; redirects++) {
    trustedUrl(url);
    const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'rodas-cli/' + VERSION, Accept: 'application/vnd.github+json' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Update redirect has no destination.');
      url = new URL(location, url).href; continue;
    }
    if (missing && response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok) { await response.body?.cancel(); throw new Error('GitHub update request failed (HTTP ' + response.status + ').'); }
    if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('Update download exceeds size limit.'); }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw new Error('Update download exceeds size limit.'); chunks.push(chunk); }
    return Buffer.concat(chunks);
  }
  throw new Error('Too many update redirects.');
}
export async function latestRelease({ fetcher = fetch, current = VERSION } = {}) {
  const channel = updateChannel(current);
  let release;
  for (let page = 1; page <= 10; page++) {
    const bytes = await download(RELEASES_URL + '?per_page=100&page=' + page, { fetcher, limit: 4 * 1024 * 1024, missing: true });
    if (!bytes) { if (page === 1) return null; throw new Error('GitHub release listing became unavailable.'); }
    const releases = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(releases) || releases.length > 100) throw new Error('Invalid GitHub release list.');
    for (const candidate of releases) {
      if (!candidate || typeof candidate !== 'object' || candidate.draft || !newerVersion(candidate.tag_name, current)) continue;
      if (channel === 'stable' && (candidate.prerelease || parseVersion(candidate.tag_name).pre.length)) continue;
      if (!release || newerVersion(candidate.tag_name, release.tag_name)) release = candidate;
    }
    if (releases.length < 100) break;
    if (page === 10) throw new Error('GitHub release listing exceeds the update check limit.');
  }
  if (!release) return null;
  const version = release.tag_name.replace(/^v/, '');
  const packageVersion = version.replace(/^(\d+\.\d+\.\d+)\.(\d+)$/, '$1-$2');
  const name = 'rodas-cli-' + packageVersion + '.tgz';
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find(item => item?.name === name);
  if (!asset) throw new Error('Release ' + version + ' has no installable CLI package.');
  const expected = 'https://github.com/' + RELEASE_REPOSITORY + '/releases/download/' + release.tag_name + '/';
  if (asset.browser_download_url !== expected + name) throw new Error('Unexpected release asset URL.');
  let digest = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest || '')?.[1];
  if (!digest) {
    const sums = assets.find(item => item?.name === 'SHA256SUMS');
    if (sums?.browser_download_url !== expected + 'SHA256SUMS') throw new Error('Release has no SHA256 checksum.');
    const content = await download(sums.browser_download_url, { fetcher, limit: 65536 });
    digest = content.toString('utf8').split(/\r?\n/).map(line => /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line)).find(match => match?.[2] === name)?.[1];
  }
  if (!digest) throw new Error('Release package checksum is missing.');
  return { version, name, url: asset.browser_download_url, digest: digest.toLowerCase() };
}
export function validatePackage(bytes, version) {
  const tar = gunzipSync(bytes, { maxOutputLength: 100 * 1024 * 1024 });
  let manifest;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start, end) => header.subarray(start, end).toString().replace(/\0.*$/s, '');
    const name = [field(345, 500), field(0, 100)].filter(Boolean).join('/');
    const sizeText = field(124, 136).trim();
    const size = /^[0-7]+$/.test(sizeText) ? parseInt(sizeText, 8) : NaN;
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('Invalid update archive.');
    if (!name.startsWith('package/') || name.includes('\\') || name.split('/').some(part => part === '..') || ![0, 48, 53].includes(header[156])) throw new Error('Unsafe update archive entry.');
    if (name === 'package/package.json') { if (manifest) throw new Error('Duplicate update manifest.'); manifest = JSON.parse(tar.subarray(offset + 512, offset + 512 + size).toString()); }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  const packageVersion = version.replace(/^(\d+\.\d+\.\d+)\.(\d+)$/, '$1-$2');
  if (manifest?.name !== 'rodas-cli' || manifest.version !== packageVersion || manifest.bin?.rodas !== 'bin/rodas.mjs' || manifest.bin?.['rodas-cli'] !== 'bin/rodas.mjs') throw new Error('Update package identity does not match release.');
  if (manifest.bin['rodas-code'] !== undefined && manifest.bin['rodas-code'] !== 'bin/rodas.mjs') throw new Error('Update package identity does not match release.');
  return manifest;
}
function runNpm(cli, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-65536); });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-65536); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error('npm update failed (' + code + '). ' + errors.slice(-1500))));
  });
}
export async function installWithNpm(path) {
  const nodeDir = dirname(await realpath(process.execPath));
  const candidates = [join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(nodeDir, '..', 'share', 'nodejs', 'npm', 'bin', 'npm-cli.js')];
  if (process.env.npm_execpath?.replaceAll('\\', '/').endsWith('/npm-cli.js')) candidates.unshift(process.env.npm_execpath);
  let cli;
  for (const candidate of candidates) { try { await access(candidate); cli = candidate; break; } catch {} }
  if (!cli) throw new Error('Cannot locate npm. Install Node.js with npm, then run rodas update.');
  const root = await runNpm(cli, ['root', '--global']);
  await runNpm(cli, ['install', '--global', path, '--ignore-scripts', '--registry=https://registry.npmjs.org', '--no-audit', '--no-fund']);
  const target = join(root, 'rodas-cli', 'bin', 'rodas.mjs');
  await access(target);
  return target;
}
export async function installRelease(release, { home = dataDir(), fetcher = fetch, installer = installWithNpm } = {}) {
  await mkdir(home, { recursive: true });
  const lockPath = join(home, 'update.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); } catch (error) { if (error.code === 'EEXIST') throw new Error('Another update holds ' + lockPath + '. If no update is running, remove this lock and retry.'); throw error; }
  let temporary;
  try {
    await lock.writeFile(String(process.pid));
    const bytes = await download(release.url, { fetcher });
    if (createHash('sha256').update(bytes).digest('hex') !== release.digest) throw new Error('Update checksum verification failed.');
    validatePackage(bytes, release.version);
    temporary = await mkdtemp(join(tmpdir(), 'rodas-update-'));
    const path = join(temporary, release.name);
    await writeFile(path, bytes, { mode: 0o600 });
    return await installer(path);
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true });
    await lock.close(); await rm(lockPath, { force: true });
  }
}
export async function manageUpdates(action = 'install', ui, options = {}) {
  const home = options.home || dataDir();
  const current = options.current ?? VERSION, channel = updateChannel(current);
  if (!['install', 'check', 'on', 'off', 'status'].includes(action)) throw new Error('Use update [check|on|off|status].');
  const state = await readJson(statePath(home), {});
  if (action === 'on' || action === 'off') {
    state.enabled = action === 'on'; delete state.checkedAt;
    await atomicJson(statePath(home), state);
    ui.info('Automatic GitHub updates ' + (state.enabled ? 'enabled. Updates install at startup.' : 'disabled. Startup checks with a one-hour cache and update notices remain enabled.')); return;
  }
  if (action === 'status') { ui.info('Automatic GitHub updates: ' + (state.enabled === true ? 'enabled' : state.enabled === false ? 'disabled' : 'not configured') + '. Update channel: ' + channel + '. Startup checks with a one-hour cache and update notices are enabled.'); return; }
  const release = await latestRelease(options);
  if (!release) { ui.info('No newer published release is available on the ' + channel + ' update channel. Current version: ' + current); return; }
  ui.info('Rodas ' + release.version + ' is available on GitHub.');
  if (action === 'check') { ui.info('Run rodas update to install it, or rodas update on to enable automatic installation.'); return { availableVersion: release.version }; }
  ui.info('Verifying and installing update...');
  const restart = await installRelease(release, options);
  ui.info('Installed Rodas ' + release.version + '.');
  return { restart };
}
export async function startupUpdates(ui, options = {}) {
  const home = options.home || dataDir();
  const current = options.current ?? VERSION, channel = updateChannel(current);
  try {
    const state = await readJson(statePath(home), {});
    if (typeof state.enabled !== 'boolean') {
      const answer = await ui.select('Enable automatic updates from ' + RELEASE_REPOSITORY + ' on GitHub?', [
        { value: 'yes', label: 'Enable automatic updates', description: 'Check at startup with a one-hour cache and install verified ' + channel + '-channel packages globally with npm' },
        { value: 'no', label: 'Keep updates manual', description: 'Check at startup with a one-hour cache and notify you; install only when you run rodas update' },
      ], { initial: 'no' });
      if (['yes', 'no'].includes(answer)) { state.enabled = answer === 'yes'; await atomicJson(statePath(home), state); }
    }
    const now = options.now ?? Date.now();
    if (state.checkedVersion === current && state.checkedChannel === channel && Number.isFinite(state.checkedAt) && now - state.checkedAt >= 0 && now - state.checkedAt < UPDATE_CHECK_INTERVAL_MS) {
      if (newerVersion(state.availableVersion, current)) ui.info('Rodas ' + state.availableVersion + ' is available on GitHub. Run rodas update to install it.');
      return;
    }
    state.checkedAt = now; state.checkedVersion = current; state.checkedChannel = channel; delete state.availableVersion; await atomicJson(statePath(home), state);
    const result = await manageUpdates(state.enabled === true ? 'install' : 'check', ui, { ...options, home });
    if (result?.availableVersion) state.availableVersion = result.availableVersion;
    else delete state.availableVersion;
    await atomicJson(statePath(home), state);
    return result?.restart ? result : undefined;
  } catch (error) { ui.info('Update skipped: ' + error.message + ' Continuing with Rodas ' + current + '.'); }
}
