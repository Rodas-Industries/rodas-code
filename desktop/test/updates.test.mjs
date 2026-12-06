import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
