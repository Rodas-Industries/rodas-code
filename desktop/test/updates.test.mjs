import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DesktopUpdates, DESKTOP_UPDATE_INTERVAL_MS } from '../electron/updates.mjs';
const bytes = Buffer.from('MZfixture-installer');
const release = (digest = createHash('sha256').update(bytes).digest('hex')) => ({ tag_name: 'v0.9.10', prerelease: true, assets: [{ name: 'Rodas-Desktop-0.9.10-Setup.exe', browser_download_url: 'https://github.com/Rodas-Industries/rodas-code/releases/download/v0.9.10/Rodas-Desktop-0.9.10-Setup.exe', digest: 'sha256:' + digest }] });
async function home(t) { const path = await mkdtemp(join(tmpdir(), 'rodas-desktop-update-')); t.after(() => rm(path, { recursive: true, force: true })); return path; }
test('Desktop update discovery notifies, uses a 15-minute cache and manual checks bypass it', async t => {
  let now = 100000000, calls = 0; const notifications = [];
  const updater = new DesktopUpdates({ home: await home(t), current: '0.9.9', now: () => now, fetcher: async () => { calls++; return Response.json([release()]); }, onChange: state => notifications.push(state) });
  assert.equal((await updater.check()).available.version, '0.9.10');
  now += DESKTOP_UPDATE_INTERVAL_MS - 1; await updater.check(); assert.equal(calls, 1);
  now++; await updater.check(); assert.equal(calls, 2);
  await updater.check({ force: true }); assert.equal(calls, 3);
  assert.ok(notifications.some(state => state.status === 'available'));
});
test('Desktop installer verifies checksums before opening, and corrupt or untrusted downloads never launch', async t => {
  let opened = 0;
  const updater = new DesktopUpdates({ home: await home(t), current: '0.9.9', fetcher: async url => url.includes('api.github') ? Response.json([release()]) : new Response(bytes), openInstaller: async path => { opened++; assert.ok(path.endsWith('.exe')); } });
  await updater.install(); assert.equal(opened, 1); assert.equal(updater.state.status, 'installing');
  updater.fetcher = async url => url.includes('api.github') ? Response.json([release('0'.repeat(64))]) : new Response(bytes);
  await assert.rejects(updater.install(), /checksum/); assert.equal(opened, 1);
  updater.fetcher = async url => url.includes('api.github') ? Response.json([release()]) : new Response('', { status: 302, headers: { location: 'https://evil.invalid/file' } });
  await assert.rejects(updater.install(), /Untrusted/); assert.equal(opened, 1);
});
test('Desktop offline checks report errors and do not launch installers', async t => {
  const updater = new DesktopUpdates({ home: await home(t), fetcher: async () => { throw new Error('offline'); }, openInstaller: () => assert.fail('No installer') });
  await updater.check(); assert.equal(updater.state.status, 'error'); assert.match(updater.state.error, /offline/);
});
test('Desktop update cache follows the configured interval and manual checks still bypass it', async t => {
  let now = 100000000, calls = 0;
  const updater = new DesktopUpdates({ home: await home(t), current: '0.9.9', now: () => now, fetcher: async () => { calls++; return Response.json([release()]); } });
  updater.intervalMs = 5 * 60000;
  await updater.check();
  now += updater.intervalMs - 1; await updater.check(); assert.equal(calls, 1);
  now++; await updater.check(); assert.equal(calls, 2);
  updater.intervalMs = 60 * 60000;
  now += 15 * 60000; await updater.check(); assert.equal(calls, 2);
  await updater.check({ force: true }); assert.equal(calls, 3);
});
test('a corrupt cache and a stale available version recover on check', async t => {
  const directory = await home(t);
  await writeFile(join(directory, 'desktop-updates.json'), '{bad');
  let calls = 0;
  const updater = new DesktopUpdates({ home: directory, current: '0.9.9.3', fetcher: async () => { calls++; return Response.json([release()]); } });
  assert.equal((await updater.check()).status, 'available');
  assert.equal(calls, 1);
  const newer = new DesktopUpdates({ home: directory, current: '0.9.10', fetcher: async () => { calls++; return Response.json([]); } });
  assert.equal((await newer.check()).status, 'current');
  assert.equal(newer.state.available, null);
  assert.equal(calls, 2);
});

test('failed installer launch stays retryable and never reports an installed version', async t => {
  let opens = 0;
  const updater = new DesktopUpdates({ home: await home(t), current: '0.9.9.3', fetcher: async url => url.includes('api.github') ? Response.json([release()]) : new Response(bytes), openInstaller: async () => { opens++; if (opens === 1) throw new Error('Launch failed'); } });
  await assert.rejects(updater.install(), /Launch failed/);
  assert.equal(updater.state.status, 'error');
  assert.equal(updater.current, '0.9.9.3');
  await updater.install();
  assert.equal(updater.state.status, 'installing');
  assert.equal(opens, 2);
});
