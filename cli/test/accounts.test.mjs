import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readFile, stat } from 'node:fs/promises';
import { defaults, credentialStore, upsertKey, savedKeys, credentialCandidates, headers, withCredentials, resolveProfile, loadConfig, saveConfig, saveCredentials, configPath, credentialsPath, needsSetup } from '../src/config.mjs';
import { complete } from '../src/providers.mjs';
import { setup, manageKeys } from '../src/setup.mjs';
import { collectModels, modelTarget, showModels } from '../src/models.mjs';
import { UI } from '../src/ui.mjs';
import { main } from '../src/cli.mjs';
import { workspace, server, answer, wire } from './helpers.mjs';

async function isolated(t) {
  const home = await workspace(t);
  const names = ['RODAS_HOME', 'RODAS_API_KEY', 'RODAS_MODEL', 'RODAS_BASE_URL', 'ROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'AI_API_KEY'];
  const previous = names.map(name => [name, process.env[name]]);
  names.forEach(name => delete process.env[name]); process.env.RODAS_HOME = home;
  t.after(() => previous.forEach(([name, value]) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; }));
  return home;
}
function fixtureConfig() {
  const config = defaults(); config.profiles.rodas.model = 'test-model';
  upsertKey(config, 'rodas', 'primary', 'fixture-primary'); upsertKey(config, 'rodas', 'backup', 'fixture-backup');
  return config;
}
function fakeUI(answers = []) {
  const logs = [];
  return { logs, answers: [...answers], c: (_, value) => value, muted: value => value, info: value => logs.push(value), line: value => logs.push(value), error: value => logs.push(value), startSpinner() {}, stopSpinner() {}, banner() {}, prompt: async () => null,
    async question(prompt, options = {}) { assert.ok(this.answers.length, `Unexpected prompt: ${prompt}`); const answer = this.answers.shift(); if (!options.secret) logs.push(prompt); return answer; },
  };
}
test('named keys persist separately and never serialize with configuration or runtime profiles', async t => {
  await isolated(t); const config = fixtureConfig(); await saveCredentials(config); await saveConfig(config);
  assert.equal((await readFile(configPath(), 'utf8')).includes('fixture-primary'), false);
  assert.equal(JSON.stringify(resolveProfile(config)).includes('fixture-primary'), false);
  assert.match(await readFile(credentialsPath(), 'utf8'), /fixture-primary/);
  const reloaded = await loadConfig(); assert.equal(savedKeys(reloaded, 'rodas').length, 2);
  assert.deepEqual(credentialCandidates(resolveProfile(reloaded)).map(entry => entry.name), ['primary', 'backup']);
  if (process.platform !== 'win32') assert.equal((await stat(credentialsPath())).mode & 0o777, 0o600);
});
test('key selection, removal, per-profile isolation, and environment compatibility', async t => {
  await isolated(t); const config = fixtureConfig(), ui = fakeUI();
  config.profiles.other = { ...config.profiles.rodas, activeKey: undefined }; upsertKey(config, 'other', 'primary', 'other-secret');
  await manageKeys(config, 'rodas', ['use', 'backup'], ui);
  assert.equal(headers(resolveProfile(config)).Authorization, 'Bearer fixture-backup');
  await manageKeys(config, 'rodas', ['remove', 'backup'], ui); assert.equal(config.profiles.rodas.activeKey, 'primary');
  process.env.RODAS_API_KEY = 'environment-override';
  assert.equal(headers(resolveProfile(config)).Authorization, 'Bearer environment-override');
  assert.equal(headers(resolveProfile(config, { key: 'primary' })).Authorization, 'Bearer fixture-primary');
  assert.equal(headers(withCredentials(config, 'other')).Authorization, 'Bearer other-secret');
  await manageKeys(config, 'rodas', [], ui); assert.ok(!ui.logs.join(' ').includes('fixture-primary'));
  await assert.rejects(manageKeys(config, 'rodas', ['add', 'new', 'secret-on-command-line'], ui), /hidden prompt/);
});

test('selected keys replace custom authentication headers regardless of casing', () => {
  for (const protocol of ['responses', 'messages', 'chat-completions']) {
    const result = headers({ protocol, headers: { authorization: 'Bearer old', 'X-Api-Key': 'stale', 'x-custom': 'kept' } }, 'selected');
    assert.equal(result['x-custom'], 'kept');
    assert.deepEqual(Object.keys(result).filter(name => /^(authorization|x-api-key)$/i.test(name)), [protocol === 'messages' ? 'x-api-key' : 'Authorization']);
    assert.equal(protocol === 'messages' ? result['x-api-key'] : result.Authorization, protocol === 'messages' ? 'selected' : 'Bearer selected');
  }
});

test('malformed credential JSON does not expose the file contents in errors', async t => {
  await isolated(t);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(credentialsPath(), '{BROKEN-SECRET-must-not-appear');
  await assert.rejects(loadConfig(), error => error.message.includes('invalid JSON') && !error.message.includes('must-not-appear'));
});
test('masked input supports editing and cancellation without exposing keys or saving history', async () => {
  const input = new PassThrough(), output = new PassThrough(); input.isTTY = true; input.isRaw = false; input.setRawMode = raw => { input.isRaw = raw; };
  let rendered = ''; output.on('data', chunk => { rendered += chunk; });
  const ui = new UI({ input, output, color: false }); ui.history = ['previous'];
  const pending = ui.question('API key: ', { secret: true });
  for (const char of 'super-secretX') input.emit('keypress', char, { sequence: char });
  input.emit('keypress', undefined, { name: 'backspace' });
  input.emit('keypress', '[A', { name: 'up', sequence: '[A' });
  await new Promise(resolve => setImmediate(resolve));
  input.emit('keypress', '\r', { name: 'return' });
  assert.equal(await pending, 'super-secret'); assert.ok(!rendered.includes('super-secret')); assert.match(rendered, /[*]+/); assert.deepEqual(ui.history, ['previous']); assert.equal(input.isRaw, false);
  const cancelled = ui.question('API key: ', { secret: true }); input.emit('keypress', 'c', { ctrl: true, name: 'c' }); assert.equal(await cancelled, null); assert.equal(input.listenerCount('keypress'), 0);
});
for (const protocol of ['responses', 'messages', 'chat-completions']) {
  test(`${protocol}: native authentication falls back to a second saved key`, async t => {
    await isolated(t); const config = fixtureConfig(); config.profiles.rodas.protocol = protocol; const seen = [], diagnostics = [];
    const result = await complete({ profile: resolveProfile(config), history: [{ role: 'user', text: 'Hello' }], system: '', onDiagnostics: data => diagnostics.push(data), fetcher: async (_, init) => {
      const key = init.headers.Authorization || init.headers['x-api-key']; seen.push(key);
      if (seen.length === 1) return Response.json({ error: { message: 'Expired credential' } }, { status: 401 });
      return Response.json(answer(protocol));
    } });
    assert.equal(result.text, 'Done ✓'); assert.equal(seen.length, 2); assert.match(seen[1], /fixture-backup$/); assert.equal(diagnostics.find(item => item.keyFallback)?.keyFallback.to, 'backup'); assert.ok(!JSON.stringify(diagnostics).includes('fixture-primary'));
  });
}
test('rate-limited keys fail over promptly; an explicitly pinned key never falls back', async t => {
  await isolated(t); const config = fixtureConfig(); let calls = 0;
  const fetcher = async () => ++calls === 1 ? Response.json({ error: { message: 'quota' } }, { status: 429 }) : Response.json(answer('responses'));
  await complete({ profile: resolveProfile(config), history: [], system: '', fetcher }); assert.equal(calls, 2);
  calls = 0; await assert.rejects(complete({ profile: { maxRetries: 0, ...resolveProfile(config, { key: 'backup' }) }, history: [], system: '', fetcher: async () => { calls++; return new Response('denied', { status: 401 }); } }), /401/); assert.equal(calls, 1);
});
test('an accepted but interrupted stream never switches keys or replays the request', async t => {
  await isolated(t); let calls = 0;
  await assert.rejects(complete({ profile: { ...resolveProfile(fixtureConfig()), maxRetries: 0 }, history: [], system: '', fetcher: async () => { calls++; return new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n', { headers: { 'content-type': 'text/event-stream' } }); } }), /before completion/); assert.equal(calls, 1);
});
test('one setup run can add multiple providers, multiple keys, and choose discovered models', async t => {
  await isolated(t); const config = defaults();
  const ui = fakeUI(['custom', 'alpha', 'http://alpha.local/v1', 'responses', 'alpha-secret-1', 'primary', 'y', 'alpha-secret-2', 'backup', '', '1', 'y', 'anthropic', 'beta', 'https://beta.local/v1', '', 'beta-secret', 'primary', '', '1', '']);
  const selected = await setup(config, ui, { discover: async profile => [{ id: `${profile.name}-model` }] });
  assert.equal(selected, 'beta'); assert.equal(ui.answers.length, 0);
  const reloaded = await loadConfig(); assert.equal(savedKeys(reloaded, 'alpha').length, 2); assert.equal(savedKeys(reloaded, 'beta').length, 1); assert.equal(reloaded.profiles.alpha.model, 'alpha-model'); assert.equal(reloaded.profiles.beta.protocol, 'messages'); assert.ok(!ui.logs.join(' ').includes('alpha-secret'));
});
test('setup cancellation leaves the existing configuration and keys untouched', async t => {
  await isolated(t); const config = fixtureConfig();
  const ui = fakeUI(['rodas', 'rodas', '', '', 'new-secret', 'new', '', null]);
  await assert.rejects(setup(config, ui, { discover: async () => [] }), /cancelled/i); assert.equal(savedKeys(config, 'rodas').length, 2); assert.equal(config.profiles.rodas.model, 'test-model');
});
test('Google Gemini setup uses native Interactions, a masked key and a model checklist', async t => {
  await isolated(t); const config = defaults(), ui = fakeUI(['', '', 'fixture-gemini-secret', '']);
  ui.select = async (title, choices, options) => {
    if (title === 'Choose a provider') { assert.ok(choices.some(item => item.value === 'gemini')); return 'gemini'; }
    if (title === 'API protocol') { assert.equal(options.initial, 'gemini-interactions'); return options.initial; }
    if (title === 'Choose a model') return 'gemini-chosen';
    return 'no';
  };
  ui.multiselect = async (title, choices) => { assert.equal(title, 'Models shown for gemini'); assert.equal(choices.length, 2); return ['gemini-chosen']; };
  await setup(config, ui, { discover: async profile => {
    assert.equal(profile.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
    assert.equal(profile.protocol, 'gemini-interactions'); assert.equal(headers(profile)['x-goog-api-key'], 'fixture-gemini-secret');
    return [{ id: 'gemini-chosen' }, { id: 'gemini-hidden' }];
  } });
  const loaded = await loadConfig(); assert.equal(loaded.activeProfile, 'gemini');
  assert.deepEqual(loaded.profiles.gemini.enabledModels, ['gemini-chosen']); assert.equal(ui.answers.length, 0);
  assert.ok(!ui.logs.join(' ').includes('fixture-gemini-secret'));
});
test('first interactive launch automatically runs setup, then subsequent launches go straight to chat', async t => {
  await isolated(t);
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  t.after(() => { if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor); else delete process.stdin.isTTY; });
  const base = await server(t, (req, res) => { assert.equal(req.headers.authorization, 'Bearer first-run-secret'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'first-model' }] })); });
  const ui = fakeUI(['rodas', '', '', '', 'first-run-secret', '', '', '1', '']);
  await main(['--base-url', base], { ui }); assert.equal(ui.answers.length, 0);
  const config = await loadConfig(); assert.equal(config.profiles.rodas.model, 'first-model'); assert.equal(needsSetup(resolveProfile(config)), false);
  await main([], { ui: fakeUI() });
});
test('combined model catalog labels providers and preserves duplicate IDs for unambiguous selection', async t => {
  await isolated(t); const config = fixtureConfig(); config.profiles.anthropic = { protocol: 'messages', baseUrl: 'https://anthropic.local/v1', model: 'shared' };
  upsertKey(config, 'anthropic', 'main', 'anthropic-secret');
  const catalog = await collectModels(config, { discover: async profile => { assert.equal(credentialCandidates(profile)[0].key, profile.name === 'rodas' ? 'fixture-primary' : 'anthropic-secret'); return [{ id: 'shared' }, { id: `${profile.name}-unique` }]; } });
  assert.equal(catalog.models.filter(model => model.id === 'shared').length, 2);
  const current = resolveProfile(config); assert.throws(() => modelTarget(config, 'shared', current, catalog.models), /multiple providers/);
  const next = modelTarget(config, 'anthropic/shared', current); assert.equal(next.name, 'anthropic'); assert.equal(next.protocol, 'messages'); assert.equal(headers(next)['x-api-key'], 'anthropic-secret');
  const ui = fakeUI(['1']); const picked = await showModels(config, ui, { current, select: true, discover: async () => [{ id: 'shared' }] }); assert.equal(picked.name, 'anthropic'); assert.match(ui.logs.join(' '), /anthropic/);
  assert.equal(resolveProfile(config, { model: 'anthropic/shared' }).name, 'anthropic'); assert.equal(resolveProfile(config, { model: 'anthropic/shared' }).model, 'shared');
});
test('unavailable providers do not hide other providers or their configured models', async t => {
  await isolated(t); const config = fixtureConfig(); config.profiles.offline = { ...config.profiles.rodas, model: 'offline-model' };
  const catalog = await collectModels(config, { discover: async profile => { if (profile.name === 'offline') throw new Error('offline'); return [{ id: 'online-model' }]; } });
  assert.equal(catalog.errors[0].provider, 'offline'); assert.ok(catalog.models.some(model => model.id === 'online-model')); assert.ok(catalog.models.some(model => model.id === 'offline-model' && model.configured));
});
test('invalid provider configuration is isolated and keeps its configured model available for recovery', async t => {
  await isolated(t);
  const config = fixtureConfig();
  config.profiles.broken = { protocol: 'not-a-protocol', baseUrl: 'not a url', model: 'working-model' };
  const catalog = await collectModels(config, { discover: async profile => [{ id: profile.name + '-discovered' }] });
  assert.ok(catalog.errors.some(item => item.provider === 'broken'));
  assert.ok(catalog.models.some(item => item.provider === 'rodas' && item.id === 'test-model'));
  assert.ok(catalog.models.some(item => item.provider === 'broken' && item.id === 'working-model' && item.configured));
});
test('interactive model picker labels providers and selects by value without a numeric question', async t => {
  await isolated(t); const config = fixtureConfig(); config.profiles.anthropic = { protocol: 'messages', baseUrl: 'https://anthropic.local/v1', model: 'shared' };
  const ui = fakeUI(); let calls = 0;
  ui.select = async (title, choices, options) => {
    calls++; assert.equal(title, 'Choose a model'); assert.equal(options.initial, 'rodas/test-model'); assert.equal(options.allowCustom, true);
    assert.ok(choices.some(item => item.value === 'anthropic/shared' && item.description.includes('anthropic')));
    assert.ok(choices.some(item => item.value === 'rodas/shared' && item.description.includes('rodas')));
    return 'anthropic/shared';
  };
  const picked = await showModels(config, ui, { current: resolveProfile(config), select: true, discover: async () => [{ id: 'shared' }] });
  assert.equal(calls, 1); assert.equal(picked.name, 'anthropic'); assert.equal(picked.protocol, 'messages'); assert.equal(ui.answers.length, 0);
});
