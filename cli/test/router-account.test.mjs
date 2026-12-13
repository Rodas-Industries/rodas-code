import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { RouterAccount, isRouterProfile, parseRouterAccount, routerAccountHud, routerAccountDetails } from '../src/router-account.mjs';
import { withRuntimeCredentials, validateProfile } from '../src/config.mjs';
import { width } from '../src/terminal.mjs';
import { server } from './helpers.mjs';

const bucket = (limit, used = 0, retryAfter = 0) => ({ limit, used, remaining: limit ? Math.max(0, limit - used) : null, retryAfter });
const payload = (overrides = {}) => ({ object: 'account', creditsEnabled: true, balance: 2.25, reservedCredits: 0.7, availableBalance: 1.55, key: { id: 'fixture-key', label: 'Fixture', creditLimit: 1.25, creditsUsed: 0.25, reservedCredits: 0.3, creditsRemaining: 0.7 }, quota: { account: { rpm: bucket(100, 12), rph: bucket(1000, 80) }, group: null, profile: null }, ...overrides });
const profile = (overrides = {}) => withRuntimeCredentials({ name: 'router', protocol: 'responses', baseUrl: 'https://rodasrouter.xyz/v1', model: 'fixture', ...overrides }, [{ name: 'primary', key: 'fixture-primary-secret' }, { name: 'backup', key: 'fixture-backup-secret' }]);
function service(t, options = {}) { const account = new RouterAccount(options); t.after(() => account.close()); return account; }

test('router account discovery respects hosted URLs, preset labels and explicit overrides', () => {
  assert.equal(isRouterProfile(profile()), true);
  assert.equal(isRouterProfile(profile({ baseUrl: 'https://www.rodasrouter.xyz' })), true);
  assert.equal(isRouterProfile(profile({ baseUrl: 'http://127.0.0.1:8787/v1', label: 'Rodas Router' })), true);
  assert.equal(isRouterProfile(profile({ baseUrl: 'https://other.invalid/v1' })), false);
  assert.equal(isRouterProfile(profile({ baseUrl: 'https://rodasrouter.xyz.evil.invalid/v1' })), false);
  assert.equal(isRouterProfile(profile({ baseUrl: 'https://other.invalid/v1', routerAccount: true })), true);
  assert.equal(isRouterProfile(profile({ routerAccount: false })), false);
  assert.throws(() => validateProfile(profile({ routerAccount: 'true' })), /routerAccount/);
});

test('account snapshots retain six-decimal credits and personal quotas without unknown fields', () => {
  const data = parseRouterAccount(payload({ balance: 0.000001, unexpectedSecret: 'never-cache-this', quota: { account: { rpm: bucket(2, 3, 40), rph: bucket(0, 3) }, global: { rpm: bucket(10) } } }));
  assert.equal(data.balance, 0.000001);
  assert.equal(data.quota.account.rpm.remaining, 0);
  assert.equal(data.quota.account.rph.remaining, null);
  assert.equal(data.quota.global, undefined);
  assert.ok(!JSON.stringify(data).includes('never-cache-this'));
  const session = parseRouterAccount(payload({ key: null }));
  assert.equal(session.key, undefined);
  for (const input of [null, {}, payload({ balance: NaN }), payload({ balance: -1 }), payload({ creditsEnabled: 'true' })]) assert.throws(() => parseRouterAccount(input), /Invalid account/);
  assert.deepEqual(parseRouterAccount(payload({ quota: { account: { rpm: { limit: 2, used: 1, remaining: 90 } } } })).quota.account, {});
});

test('HUD chooses the tightest personal quota and renders reservation-aware credit balances', () => {
  const data = parseRouterAccount(payload({ quota: { account: { rpm: bucket(100, 99), rph: bucket(1000, 80) }, profile: { rpm: bucket(5, 3), rph: bucket(10, 8) } } }));
  const state = { status: 'ready', data, keyName: 'primary', updatedAt: 1800000000000 };
  const hud = routerAccountHud(state, 200).join(' ');
  assert.match(hud, /Balance 1.55 cr available/);
  assert.match(hud, /Key 0.7 cr left/);
  assert.match(hud, /RPM 1[/]100 left/);
  assert.match(hud, /RPH 2[/]10 left/);
  const details = routerAccountDetails(state);
  assert.match(details, /balance 2.25 cr/);
  assert.match(details, /reserved 0.7 cr/);
  assert.match(details, /account RPM: 99 used/);
  assert.match(details, /profile RPH: 8 used/);
  assert.match(details, /site-wide and model-specific limits are not included/);
  for (const columns of [1, 16, 30, 42, 60, 80, 120]) {
    const lines = routerAccountHud(state, columns);
    assert.ok(lines.length <= 2);
    assert.ok(lines.every(line => width(line) <= columns));
  }
  assert.match(routerAccountHud(state, 42).join(' '), /RPM.*RPH/);
  assert.match(routerAccountHud({ ...state, status: 'error', message: 'timed out' }, 42).join(' '), /stale/);
});

test('HUD distinguishes disabled credits, unlimited quotas, unknown quotas and genuine zero', () => {
  const state = data => ({ status: 'ready', data: parseRouterAccount(payload(data)) });
  assert.match(routerAccountHud(state({ creditsEnabled: false }), 200).join(' '), /^Credits off/);
  assert.match(routerAccountHud(state({ balance: 0, availableBalance: 0, reservedCredits: 0 }), 200).join(' '), /Balance 0 cr/);
  assert.match(routerAccountHud(state({ balance: 0.000001, availableBalance: 0.000001 }), 200).join(' '), /0.000001 cr/);
  assert.match(routerAccountHud(state({ quota: { account: { rpm: bucket(0), rph: bucket(0) } } }), 200).join(' '), /RPM ∞ · RPH ∞/);
  assert.match(routerAccountHud(state({ quota: {} }), 200).join(' '), /RPM [?] · RPH [?]/);
  assert.deepEqual(routerAccountHud({ status: 'disabled' }), []);
  assert.equal(routerAccountDetails({ status: 'disabled' }), '');
});

for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test('account fetch uses Bearer auth independently of the inference protocol: ' + protocol, async t => {
    const requests = [];
    const account = service(t, { fetcher: async (url, options) => { requests.push({ url, options }); return Response.json(payload()); } });
    account.setProfile(profile({ protocol, baseUrl: 'https://rodasrouter.xyz/v1/' + (protocol === 'responses' ? 'responses' : 'models') }));
    await account.refresh();
    assert.equal(account.state.status, 'ready');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://rodasrouter.xyz/v1/account');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer fixture-primary-secret');
    assert.equal(requests[0].options.headers['x-goog-api-key'], undefined);
    assert.equal(requests[0].options.headers['x-api-key'], undefined);
    assert.equal(requests[0].options.redirect, 'error');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.ok(!JSON.stringify(account.state).includes('fixture-primary-secret'));
    await account.refresh();
    assert.equal(requests.length, 1);
  });
}

test('switching providers and keys invalidates data, tracks fallback and ignores stale responses', async t => {
  const pending = []; let changes = 0;
  const account = service(t, { onChange: () => changes++, fetcher: (url, options) => new Promise(resolve => pending.push({ url, options, resolve })) });
  const selected = profile();
  account.setProfile(selected); const primary = account.refresh();
  account.setProfile(selected, { keyName: 'backup' }); const backup = account.refresh();
  assert.equal(pending[0].options.signal.aborted, true);
  assert.equal(account.state.data, undefined);
  assert.equal(account.state.keyName, 'backup');
  assert.equal(pending[1].options.headers.Authorization, 'Bearer fixture-backup-secret');
  pending[1].resolve(Response.json(payload({ balance: 8 }))); await backup;
  pending[0].resolve(Response.json(payload({ balance: 1 }))); await primary;
  assert.equal(account.state.data.balance, 8);
  account.setProfile(profile({ baseUrl: 'https://other.invalid/v1' }));
  assert.equal(account.state.status, 'disabled');
  assert.equal(account.state.data, undefined);
  assert.equal(pending.length, 2);
  assert.ok(changes >= 4);
});

test('rapidly switching away and back cannot apply an earlier request for the same account', async t => {
  const pending = [];
  const account = service(t, { fetcher: () => new Promise(resolve => pending.push(resolve)) });
  const selected = profile(); account.setProfile(selected); const first = account.refresh();
  account.setProfile(selected, { keyName: 'backup' }); const second = account.refresh();
  account.setProfile(selected); const third = account.refresh();
  pending[0](Response.json(payload({ balance: 1 }))); await first;
  assert.equal(account.state.status, 'loading'); assert.equal(account.pending, third);
  pending[2](Response.json(payload({ balance: 3 }))); await third;
  pending[1](Response.json(payload({ balance: 2 }))); await second;
  assert.equal(account.state.status, 'ready'); assert.equal(account.state.data.balance, 3);
});

test('account permission errors do not rotate keys or expose response secrets and back off', async t => {
  let now = 1800000000000, requests = 0;
  const account = service(t, { now: () => now, fetcher: async () => { requests++; return Response.json({ error: { code: 'scope_forbidden', message: 'fixture-primary-secret' } }, { status: 403 }); } });
  account.setProfile(profile()); await account.refresh();
  assert.match(account.state.message, /account_read/);
  assert.ok(!JSON.stringify(account.state).includes('fixture-primary-secret'));
  await account.refresh({ force: true }); assert.equal(requests, 1);
  now += 300001; await account.refresh(); assert.equal(requests, 2);
  account.setProfile(profile(), { keyName: 'backup' }); await account.refresh();
  assert.equal(requests, 3);
});

test('shared router keys, old endpoints and rejected keys get honest unavailable states', async t => {
  for (const [status, code, expected] of [[403, 'account_key_required', /account API key required/], [401, null, /key rejected/], [404, null, /endpoint unavailable/], [405, null, /endpoint unavailable/]]) {
    let requests = 0;
    const account = service(t, { fetcher: async () => { requests++; return Response.json({ error: { code } }, { status }); } });
    account.setProfile(profile()); await account.refresh();
    assert.equal(account.state.status, 'error'); assert.match(account.state.message, expected);
    assert.ok(!routerAccountHud(account.state).join(' ').includes('Balance 0'));
    await account.refresh({ force: true }); assert.equal(requests, 1);
  }
});

test('network failures mark previous balances stale and recover on a later refresh', async t => {
  let requests = 0;
  const account = service(t, { fetcher: async () => { if (++requests === 2) throw new Error('private transport details'); return Response.json(payload({ balance: requests })); } });
  account.setProfile(profile()); await account.refresh();
  await account.refresh({ force: true });
  assert.equal(account.state.status, 'error'); assert.equal(account.state.data.balance, 1);
  assert.match(routerAccountHud(account.state).join(' '), /stale/);
  assert.ok(!JSON.stringify(account.state).includes('private transport'));
  await account.refresh({ force: true });
  assert.equal(account.state.status, 'ready'); assert.equal(account.state.data.balance, 3);
});

test('429 respects retry timing including HTTP dates even for forced refreshes', async t => {
  for (const retryAfter of ['90', new Date(1800000090000).toUTCString()]) {
    let now = 1800000000000, requests = 0;
    const account = service(t, { now: () => now, fetcher: async () => { requests++; return Response.json({}, { status: 429, headers: { 'retry-after': retryAfter } }); } });
    account.setProfile(profile()); await account.refresh();
    now += 89999; await account.refresh({ force: true }); assert.equal(requests, 1);
    now += 2; await account.refresh(); assert.equal(requests, 2);
  }
});

test('background polling coalesces refreshes and stops cleanly on close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1800000000000 });
  let requests = 0, changed = 0;
  const account = service(t, { intervalMs: 20, onChange: () => changed++, fetcher: async () => { requests++; return Response.json(payload()); } });
  account.setProfile(profile());
  await Promise.all([account.refresh(), account.refresh(), account.refresh()]);
  assert.equal(requests, 1);
  t.mock.timers.tick(19);
  assert.equal(requests, 1);
  t.mock.timers.tick(1);
  await account.pending;
  assert.equal(requests, 2);
  account.close(); const count = requests, events = changed;
  t.mock.timers.tick(60); await account.refresh({ force: true }); account.setProfile(profile());
  assert.equal(requests, count); assert.equal(changed, events); assert.equal(account.auth, undefined);
});

test('an early polling timer rearms instead of stopping balance updates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 1800000000000, requests = 0;
  const account = service(t, { now: () => now, intervalMs: 20, fetcher: async () => { requests++; return Response.json(payload()); } });
  account.setProfile(profile()); await account.refresh();
  now += 19;
  t.mock.timers.tick(20);
  assert.equal(requests, 1);
  now++;
  t.mock.timers.tick(1);
  await account.pending;
  assert.equal(requests, 2);
  now += 20;
  t.mock.timers.tick(20);
  await account.pending;
  assert.equal(requests, 3);
});

test('slow account checks time out without blocking inference and abort when disposed', async t => {
  const baseUrl = await server(t, () => {});
  const account = service(t, { timeoutMs: 40 });
  account.setProfile(profile({ routerAccount: true, baseUrl })); await account.refresh();
  assert.equal(account.state.status, 'error'); assert.match(account.state.message, /timed out/);
  assert.equal(account.controller.signal.aborted, true);
});

test('non-router and unauthenticated profiles never make account requests', async t => {
  let requests = 0; const account = service(t, { fetcher: async () => { requests++; throw new Error('Unexpected account fetch'); } });
  account.setProfile(profile({ baseUrl: 'https://api.openai.com/v1' })); await account.refresh();
  account.setProfile(withRuntimeCredentials(profile(), [{ name: 'no key', key: '' }])); await account.refresh();
  assert.equal(account.state.message, 'API key required'); assert.equal(requests, 0);
});
