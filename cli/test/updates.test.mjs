import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { stableVersion, newerVersion, updateChannel, RELEASE_REPOSITORY, RELEASES_URL, latestRelease, validatePackage, installRelease, manageUpdates, startupUpdates } from '../src/updates.mjs';
import { parseArgs } from '../src/cli.mjs';
import { commandCompletions, RUNNING_COMMANDS } from '../src/commands.mjs';
import { VERSION } from '../src/config.mjs';

const version = VERSION.split('-')[0].split('+')[0].split('.').slice(0, 3).map((part, index) => index === 2 ? Number(part) + 1 : part).join('.');
const name = 'rodas-cli-' + version + '.tgz';
const url = 'https://github.com/Rodas-Industries/rodas-code/releases/download/v' + version + '/' + name;
function archive(overrides = {}, entry = 'package/package.json', type = 48) {
  const content = Buffer.from(JSON.stringify({ name: 'rodas-cli', version, bin: { rodas: 'bin/rodas.mjs', 'rodas-cli': 'bin/rodas.mjs', 'rodas-code': 'bin/rodas.mjs' }, ...overrides }));
  const header = Buffer.alloc(512); header.write(entry); header.write(content.length.toString(8).padStart(11, '0') + '\0', 124); header[156] = type;
  return gzipSync(Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512), Buffer.alloc(1024)]));
}
const bytes = archive();
const digest = createHash('sha256').update(bytes).digest('hex');
const release = { version, name, url, digest };
const metadata = (extra = {}) => ({ tag_name: 'v' + version, assets: [{ name, browser_download_url: url, digest: 'sha256:' + digest }], ...extra });
const response = data => new Response(JSON.stringify(Array.isArray(data) ? data : [data]));
function releaseFor(version, extra = {}) {
  const name = 'rodas-cli-' + version + '.tgz';
  return { tag_name: 'v' + version, assets: [{ name, browser_download_url: RELEASES_URL.replace('api.github.com/repos/', 'github.com/') + '/download/v' + version + '/' + name, digest: 'sha256:' + digest }], ...extra };
}
async function home(t) { const path = await mkdtemp(join(tmpdir(), 'rodas-updates-test-')); t.after(() => rm(path, { recursive: true, force: true })); return path; }
function ui(answer = 'yes') { return { lines: [], async select() { return answer; }, info(text) { this.lines.push(text); } }; }
test('renamed GitHub repository serves unchanged npm package names and validates the new asset location', async () => {
  assert.equal(RELEASE_REPOSITORY, 'Rodas-Industries/rodas-code');
  assert.equal(RELEASES_URL, 'https://api.github.com/repos/Rodas-Industries/rodas-code/releases');
  const calls = [];
  assert.deepEqual(await latestRelease({ fetcher: async input => { calls.push(input); return response(metadata()); } }), release);
  assert.deepEqual(calls, [RELEASES_URL + '?per_page=100&page=1']);
  assert.equal(release.name, 'rodas-cli-' + version + '.tgz');
  const oldLocation = metadata(); oldLocation.assets[0].browser_download_url = url.replace('/rodas-code/', '/rodas-cli/');
  await assert.rejects(latestRelease({ fetcher: async () => response(oldLocation) }), /Unexpected release asset URL/);
});

test('package validation supports the new command alias and preserves legacy package compatibility', () => {
  assert.equal(validatePackage(bytes, version).bin['rodas-code'], 'bin/rodas.mjs');
  assert.equal(validatePackage(archive({ bin: { rodas: 'bin/rodas.mjs', 'rodas-cli': 'bin/rodas.mjs' } }), version).name, 'rodas-cli');
  assert.throws(() => validatePackage(archive({ bin: { rodas: 'bin/rodas.mjs', 'rodas-cli': 'bin/rodas.mjs', 'rodas-code': 'bin/unexpected.mjs' } }), version), /identity/);
});

test('four-part release versions discover and validate the matching npm revision package', async () => {
  const candidate = releaseFor('0.9.9.1');
  candidate.assets[0].name = 'rodas-cli-0.9.9-1.tgz';
  candidate.assets[0].browser_download_url = candidate.assets[0].browser_download_url.replace('rodas-cli-0.9.9.1.tgz', 'rodas-cli-0.9.9-1.tgz');
  const result = await latestRelease({ current: '0.9.9', fetcher: async () => response(candidate) });
  assert.equal(result.name, 'rodas-cli-0.9.9-1.tgz');
  assert.equal(validatePackage(archive({ version: '0.9.9-1' }), result.version).version, '0.9.9-1');
});

test('stable version parser stays strict while update comparison accepts semantic prereleases', () => {
  assert.equal(newerVersion('0.9.9.1', '0.9.9'), true);
  assert.equal(newerVersion('0.9.9-1', '0.9.9.1'), false);
  assert.equal(newerVersion('0.9.10', '0.9.9.1'), true);
  assert.deepEqual(stableVersion('v1.20.3'), [1, 20, 3]);
  for (const value of ['1.0.0-beta.1', '01.2.3', 'latest', '1.2', 'v1.2.3/evil']) assert.equal(stableVersion(value), null);
  assert.equal(newerVersion('0.10.0', '0.9.9'), true);
  for (const value of [VERSION, '0.8.9', '01.2.3', '1.0.0-beta.01', '1.0.0/evil', '1.0.0-', '1.0.0+', '1.0.0-beta..1', '1.0.0\n', '9007199254740992.0.0', null, {}]) assert.equal(newerVersion(value), false);
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 1; i < ordered.length; i++) {
    assert.equal(newerVersion(ordered[i], ordered[i - 1]), true);
    assert.equal(newerVersion(ordered[i - 1], ordered[i]), false);
  }
  assert.equal(newerVersion('v1.0.0+build.2', '1.0.0+build.1'), false);
  assert.equal(newerVersion('1.0.0-beta.100000000000000000000', '1.0.0-beta.99999999999999999999'), true);
  assert.equal(newerVersion('1.1.0-beta.1', '1.0.9'), true);
});

test('zero-major and explicit prerelease versions use preview; stable versions use stable', () => {
  for (const current of ['0.0.1', 'v0.9.1', '0.10.0', '1.0.0-beta.1', '2.0.0-rc.2+build']) assert.equal(updateChannel(current), 'preview');
  for (const current of ['1.0.0', 'v1.2.3', '2.0.0+build', 'invalid']) assert.equal(updateChannel(current), 'stable');
});
test('update CLI and slash completions are registered; updates unavailable while running', () => {
  assert.equal(parseArgs(['update', 'off']).command, 'update');
  assert.equal(commandCompletions('/update o').length, 2);
  assert.equal(RUNNING_COMMANDS.has('/update'), false);
});
test('missing repo or releases, same version and drafts do not update', async () => {
  assert.equal(await latestRelease({ fetcher: async () => new Response('', { status: 404 }) }), null);
  assert.equal(await latestRelease({ fetcher: async () => response([]) }), null);
  for (const extra of [{ draft: true }, { tag_name: 'v' + VERSION }]) assert.equal(await latestRelease({ fetcher: async () => response(metadata(extra)) }), null);
});

test('preview builds discover GitHub prereleases through the release list endpoint', async () => {
  assert.deepEqual(await latestRelease({ current: '0.9.1', fetcher: async input => {
    assert.equal(input, RELEASES_URL + '?per_page=100&page=1');
    return response(releaseFor('0.9.2', { prerelease: true }));
  } }), { version: '0.9.2', name: 'rodas-cli-0.9.2.tgz', url: releaseFor('0.9.2').assets[0].browser_download_url, digest });
});

test('preview selection uses version precedence across stable and preview releases', async () => {
  const releases = [releaseFor('0.9.3', { prerelease: true }), releaseFor('0.8.0'), releaseFor('0.9.2'), releaseFor('1.0.0-beta.2', { prerelease: true }), releaseFor('9.0.0', { draft: true }), releaseFor('invalid'), null];
  assert.equal((await latestRelease({ current: '0.9.1', fetcher: async () => response(releases) })).version, '1.0.0-beta.2');
});

test('stable builds skip both GitHub prereleases and semantic prerelease tags', async () => {
  const releases = [releaseFor('2.0.0', { prerelease: true }), releaseFor('2.1.0-beta.1'), releaseFor('1.1.0'), releaseFor('1.0.1'), releaseFor('1.2.0', { draft: true })];
  assert.equal((await latestRelease({ current: '1.0.0', fetcher: async () => response(releases) })).version, '1.1.0');
  assert.equal(await latestRelease({ current: '1.1.0', fetcher: async () => response(releases) }), null);
});

test('preview builds can graduate to stable without accepting same-version or older releases', async () => {
  const releases = [releaseFor('1.0.0-beta.1', { prerelease: true }), releaseFor('1.0.0'), releaseFor('0.9.9')];
  assert.equal((await latestRelease({ current: '1.0.0-beta.2', fetcher: async () => response(releases) })).version, '1.0.0');
  assert.equal(await latestRelease({ current: '1.0.0', fetcher: async () => response(releases) }), null);
});

test('release discovery scans further pages instead of trusting publication order', async () => {
  const calls = [];
  const result = await latestRelease({ current: '0.9.1', fetcher: async input => {
    calls.push(input);
    return response(calls.length === 1 ? Array.from({ length: 100 }, () => releaseFor('0.9.2')) : [releaseFor('0.9.3', { prerelease: true })]);
  } });
  assert.equal(result.version, '0.9.3');
  assert.deepEqual(calls, [RELEASES_URL + '?per_page=100&page=1', RELEASES_URL + '?per_page=100&page=2']);
});

test('malformed, incomplete and excessive release lists fail without selecting a partial result', async () => {
  for (const body of ['{}', 'null', JSON.stringify(Array(101).fill(null))]) await assert.rejects(latestRelease({ fetcher: async () => new Response(body) }), /Invalid GitHub release list/);
  let calls = 0;
  await assert.rejects(latestRelease({ fetcher: async () => { calls++; return response(Array(100).fill(metadata())); } }), /check limit/);
  assert.equal(calls, 10);
  calls = 0;
  await assert.rejects(latestRelease({ fetcher: async () => ++calls === 1 ? response(Array(100).fill(metadata())) : new Response('', { status: 404 }) }), /became unavailable/);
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
  await assert.rejects(latestRelease({ fetcher: async () => new Response('{}', { headers: { 'content-length': '5000000' } }) }), /size limit/);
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
test('each CLI startup reuses a one-hour cache and remembers notices without installing', async t => {
  const directory = await home(t); const output = ui('no');
  let requests = 0;
  const options = { home: directory, now: 100000000, fetcher: async () => { requests++; return response(metadata()); }, installer: () => assert.fail('Manual updates must not install') };
  await startupUpdates(output, options);
  assert.equal(JSON.parse(await readFile(join(directory, 'updates.json'))).enabled, false);
  assert.ok(output.lines.some(line => line.includes('Rodas ' + version + ' is available')));
  await startupUpdates({ ...output, select() { assert.fail('Already answered'); } }, options);
  assert.equal(requests, 1);
  assert.match(output.lines.at(-1), /Run rodas update to install/);
  await startupUpdates(output, { ...options, now: options.now + 30 * 60 * 1000 });
  await startupUpdates(output, { ...options, now: options.now + 60 * 60 * 1000 - 1 });
  assert.equal(requests, 1);
  assert.match(output.lines.at(-1), /Run rodas update to install/);
  await startupUpdates(output, { ...options, now: options.now + 60 * 60 * 1000 });
  assert.equal(requests, 2);
  await startupUpdates(output, { ...options, now: options.now + 60 * 60 * 1000 + 1 });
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

test('preview startup installs a verified GitHub prerelease when consent is enabled', async t => {
  const directory = await home(t); let installs = 0;
  assert.deepEqual(await startupUpdates(ui(), { home: directory, fetcher: async input => input === url ? new Response(bytes) : response(metadata({ prerelease: true })), installer: async path => {
    assert.deepEqual(await readFile(path), bytes); installs++; return 'preview-bin';
  } }), { restart: 'preview-bin' });
  assert.equal(installs, 1);
});

test('semantic prerelease tags retain their exact package identity through verified installation', async t => {
  const candidate = '1.0.0-beta.2', data = releaseFor(candidate, { prerelease: true });
  const packageBytes = archive({ version: candidate });
  data.assets[0].digest = 'sha256:' + createHash('sha256').update(packageBytes).digest('hex');
  const selected = await latestRelease({ current: '1.0.0-beta.1', fetcher: async () => response(data) });
  assert.equal(selected.version, candidate);
  assert.equal(await installRelease(selected, { home: await home(t), fetcher: async () => new Response(packageBytes), installer: async path => {
    assert.equal(validatePackage(await readFile(path), candidate).version, candidate); return 'beta-bin';
  } }), 'beta-bin');
});

test('manual preview check announces prereleases without installing; stable install skips them', async t => {
  const output = ui(), directory = await home(t);
  const options = { home: directory, fetcher: async () => response(metadata({ prerelease: true })), installer: () => assert.fail('No eligible install') };
  assert.deepEqual(await manageUpdates('check', output, options), { availableVersion: version });
  assert.match(output.lines.at(-1), /Run rodas update/);
  await manageUpdates('install', output, { ...options, current: '1.0.0', fetcher: async () => response(releaseFor('1.1.0', { prerelease: true })) });
  assert.match(output.lines.at(-1), /No newer published release.*stable update channel/);
});

test('preview notices are cached for an hour and stable graduation invalidates that cache', async t => {
  const directory = await home(t), output = ui('no'); let calls = 0;
  const options = { home: directory, now: 100000000, current: '0.9.1', fetcher: async () => { calls++; return response(releaseFor('2.0.0-beta.1', { prerelease: true })); }, installer: () => assert.fail('Manual only') };
  await startupUpdates(output, options);
  await startupUpdates(output, options);
  assert.equal(calls, 1); assert.match(output.lines.at(-1), /2.0.0-beta.1 is available/);
  await startupUpdates(output, { ...options, current: '1.0.0' });
  assert.equal(calls, 2); assert.match(output.lines.at(-1), /No newer published release.*stable update channel/);
  const state = JSON.parse(await readFile(join(directory, 'updates.json')));
  assert.equal(state.checkedVersion, '1.0.0'); assert.equal(state.checkedChannel, 'stable'); assert.equal(state.availableVersion, undefined);
  await startupUpdates(output, { ...options, current: '1.0.0' });
  assert.equal(calls, 2);
});

test('legacy stable-only cache is rechecked immediately after upgrading the checker', async t => {
  const directory = await home(t), output = ui('no'); let calls = 0;
  await writeFile(join(directory, 'updates.json'), JSON.stringify({ enabled: false, checkedAt: 100000000 }));
  await startupUpdates(output, { home: directory, now: 100000001, fetcher: async () => { calls++; return response(metadata({ prerelease: true })); } });
  assert.equal(calls, 1);
  assert.ok(output.lines.some(line => line.includes('Rodas ' + version + ' is available')));
});

test('update status and startup consent describe the installed version channel', async t => {
  for (const [current, channel] of [['0.9.1', 'preview'], ['1.0.0-beta.1', 'preview'], ['1.0.0', 'stable']]) {
    const output = ui('no'), directory = await home(t);
    output.select = async (title, choices) => { assert.equal(title, 'Enable automatic updates from Rodas-Industries/rodas-code on GitHub?'); assert.match(choices[0].description, new RegExp(channel + '-channel')); return 'no'; };
    await startupUpdates(output, { home: directory, current, fetcher: async () => response([]) });
    await manageUpdates('status', output, { home: directory, current });
    assert.ok(output.lines.at(-1).includes('Update channel: ' + channel));
  }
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
test('numeric revisions sort after their base release without changing named prerelease ordering', () => {
  assert.equal(newerVersion('0.9.7-1', '0.9.7'), true);
  assert.equal(newerVersion('0.9.7', '0.9.7-1'), false);
  assert.equal(newerVersion('0.9.7-10', '0.9.7-2'), true);
  assert.equal(newerVersion('0.9.8', '0.9.7-10'), true);
  assert.equal(newerVersion('0.9.7-beta.1', '0.9.7'), false);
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
