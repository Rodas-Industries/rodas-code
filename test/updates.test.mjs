import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { stableVersion, newerVersion, latestRelease, validatePackage, installRelease, manageUpdates, startupUpdates } from '../src/updates.mjs';
import { parseArgs } from '../src/cli.mjs';
import { commandCompletions, RUNNING_COMMANDS } from '../src/commands.mjs';
import { VERSION } from '../src/config.mjs';

const version = VERSION.split('.').map((part, index) => index === 2 ? Number(part) + 1 : part).join('.');
const name = 'rodas-cli-' + version + '.tgz';
const url = 'https://github.com/Rodas-Industries/rodas-cli/releases/download/v' + version + '/' + name;
function archive(overrides = {}, entry = 'package/package.json', type = 48) {
  const content = Buffer.from(JSON.stringify({ name: 'rodas-cli', version, bin: { rodas: 'bin/rodas.mjs', 'rodas-cli': 'bin/rodas.mjs' }, ...overrides }));
  const header = Buffer.alloc(512); header.write(entry); header.write(content.length.toString(8).padStart(11, '0') + '\0', 124); header[156] = type;
  return gzipSync(Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512), Buffer.alloc(1024)]));
}
const bytes = archive();
const digest = createHash('sha256').update(bytes).digest('hex');
const release = { version, name, url, digest };
const metadata = (extra = {}) => ({ tag_name: 'v' + version, assets: [{ name, browser_download_url: url, digest: 'sha256:' + digest }], ...extra });
const response = data => new Response(JSON.stringify(data));
async function home(t) { const path = await mkdtemp(join(tmpdir(), 'rodas-updates-test-')); t.after(() => rm(path, { recursive: true, force: true })); return path; }
function ui(answer = 'yes') { return { lines: [], async select() { return answer; }, info(text) { this.lines.push(text); } }; }
test('stable update versions compare numerically and reject prereleases and malformed versions', () => {
  assert.deepEqual(stableVersion('v1.20.3'), [1, 20, 3]);
  for (const value of ['1.0.0-beta.1', '01.2.3', 'latest', '1.2', 'v1.2.3/evil']) assert.equal(stableVersion(value), null);
  assert.equal(newerVersion('0.10.0', '0.9.9'), true);
  for (const value of [VERSION, '0.8.9', version + '-beta']) assert.equal(newerVersion(value), false);
});
test('update CLI and slash completions are registered; updates unavailable while running', () => {
  assert.equal(parseArgs(['update', 'off']).command, 'update');
  assert.equal(commandCompletions('/update o').length, 2);
  assert.equal(RUNNING_COMMANDS.has('/update'), false);
});
test('missing repo or release, same version, drafts and prereleases do not update', async () => {
  assert.equal(await latestRelease({ fetcher: async () => new Response('', { status: 404 }) }), null);
  for (const extra of [{ draft: true }, { prerelease: true }, { tag_name: 'v' + VERSION }]) assert.equal(await latestRelease({ fetcher: async () => response(metadata(extra)) }), null);
});
test('latest release selects exact package with a verified checksum source', async () => {
  assert.deepEqual(await latestRelease({ fetcher: async () => response(metadata()) }), release);
  const data = metadata(); delete data.assets[0].digest; data.assets.push({ name: 'SHA256SUMS', browser_download_url: url.replace(name, 'SHA256SUMS') });
  assert.deepEqual(await latestRelease({ fetcher: async input => input.endsWith('SHA256SUMS') ? new Response(digest + '  ' + name + '\n') : response(data) }), release);
});
test('malformed release assets and failed requests cannot trigger installation', async () => {
  for (const data of [metadata({ assets: [] }), metadata({ assets: [{ name, browser_download_url: 'https://evil.test/pkg', digest: 'sha256:' + digest }] }), metadata({ assets: [{ name, browser_download_url: url }] })]) await assert.rejects(latestRelease({ fetcher: async () => response(data) }));
  await assert.rejects(latestRelease({ fetcher: async () => new Response('', { status: 403 }) }), /HTTP 403/);
});
test('update downloads refuse unsafe redirect hosts and oversized responses', async () => {
  let calls = 0;
  await assert.rejects(latestRelease({ fetcher: async () => { calls++; return new Response('', { status: 302, headers: { location: 'http://localhost/private' } }); } }), /Untrusted/);
  assert.equal(calls, 1);
  await assert.rejects(latestRelease({ fetcher: async () => new Response('{}', { headers: { 'content-length': '2000000' } }) }), /size limit/);
});
test('package validation rejects mismatched names, versions, bins and unsafe entries', () => {
  assert.equal(validatePackage(bytes, version).name, 'rodas-cli');
  for (const value of [{ name: 'evil' }, { version: '9.0.0' }, { bin: {} }]) assert.throws(() => validatePackage(archive(value), version), /identity/);
  for (const [entry, type] of [['package/../bad', 48], ['package/package.json', 50], ['outside/file', 48]]) assert.throws(() => validatePackage(archive({}, entry, type), version), /Unsafe/);
});
test('installer receives verified package and cleans temporary files and lock', async t => {
  const directory = await home(t); let downloaded;
  const target = await installRelease(release, { home: directory, fetcher: async () => new Response(bytes), installer: async path => { downloaded = path; assert.deepEqual(await readFile(path), bytes); return 'installed/bin/rodas.mjs'; } });
  assert.equal(target, 'installed/bin/rodas.mjs');
  await assert.rejects(access(downloaded)); await assert.rejects(access(join(directory, 'update.lock')));
});
test('checksum failure, install failure and concurrent lock never report success', async t => {
  const directory = await home(t); let invoked = false;
  await assert.rejects(installRelease({ ...release, digest: '0'.repeat(64) }, { home: directory, fetcher: async () => new Response(bytes), installer: async () => { invoked = true; } }), /checksum/);
  assert.equal(invoked, false);
  await assert.rejects(installRelease(release, { home: directory, fetcher: async () => new Response(bytes), installer: async () => { throw new Error('fixture failure'); } }), /fixture failure/);
  await assert.rejects(access(join(directory, 'update.lock')));
  await writeFile(join(directory, 'update.lock'), 'busy');
  await assert.rejects(installRelease(release, { home: directory }), /Another update/);
});
test('manual startup still checks daily and remembers update notices without installing', async t => {
  const directory = await home(t); const output = ui('no');
  let requests = 0;
  const options = { home: directory, now: 100000000, fetcher: async () => { requests++; return response(metadata()); }, installer: () => assert.fail('Manual updates must not install') };
  await startupUpdates(output, options);
  assert.equal(JSON.parse(await readFile(join(directory, 'updates.json'))).enabled, false);
  assert.ok(output.lines.some(line => line.includes('Rodas ' + version + ' is available')));
  await startupUpdates({ ...output, select() { assert.fail('Already answered'); } }, options);
  assert.equal(requests, 1);
  assert.match(output.lines.at(-1), /Run rodas update to install/);
  await startupUpdates(output, { ...options, now: options.now + 86400000 });
  assert.equal(requests, 2);
});
test('cancelled consent prompt still checks but never authorizes installation', async t => {
  const directory = await home(t); let requests = 0;
  await startupUpdates(ui(null), { home: directory, fetcher: async () => { requests++; return response(metadata()); }, installer: () => assert.fail('No consent') });
  assert.equal(requests, 1);
  const state = JSON.parse(await readFile(join(directory, 'updates.json')));
  assert.equal(state.enabled, undefined); assert.equal(state.availableVersion, version);
});
test('enabled startup automatically installs and throttles further checks', async t => {
  const directory = await home(t); const output = ui(); let installs = 0, calls = 0;
  const options = { home: directory, now: 100000000, fetcher: async input => { calls++; return input === url ? new Response(bytes) : response(metadata()); }, installer: async () => { installs++; return 'new-bin'; } };
  assert.deepEqual(await startupUpdates(output, options), { restart: 'new-bin' });
  await startupUpdates(output, options); assert.equal(installs, 1); assert.equal(calls, 2);
});
test('startup failures continue the CLI and manual controls persist', async t => {
  const directory = await home(t); const output = ui();
  await startupUpdates(output, { home: directory, fetcher: async () => { throw new Error('offline'); } });
  assert.match(output.lines.at(-1), /Continuing with Rodas/);
  await manageUpdates('off', output, { home: directory });
  await manageUpdates('status', output, { home: directory }); assert.match(output.lines.at(-1), /disabled/);
  await manageUpdates('on', output, { home: directory });
  assert.equal(JSON.parse(await readFile(join(directory, 'updates.json'))).enabled, true);
  await assert.rejects(manageUpdates('invalid', output, { home: directory }), /Use update/);
});
test('manual check never installs even when an update exists', async t => {
  await manageUpdates('check', ui(), { home: await home(t), fetcher: async () => response(metadata()), installer: () => assert.fail('Check only') });
});
test('manual startup clears cached notices when the newer release is no longer available', async t => {
  const directory = await home(t); const output = ui('no');
  await writeFile(join(directory, 'updates.json'), JSON.stringify({ enabled: false, availableVersion: version, checkedAt: 1 }));
  await startupUpdates(output, { home: directory, now: 100000000, fetcher: async () => new Response('', { status: 404 }), installer: () => assert.fail('No update') });
  assert.equal(JSON.parse(await readFile(join(directory, 'updates.json'))).availableVersion, undefined);
});
