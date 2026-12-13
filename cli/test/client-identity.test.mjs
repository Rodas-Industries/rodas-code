import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIdentity, headers, validateProfile, defaults, saveConfig, loadConfig, resolveProfile, runtimeCredentials, withRuntimeCredentials } from '../src/config.mjs';
import { complete, discoverModels } from '../src/providers.mjs';
import { commandCompletions } from '../src/commands.mjs';
import { main } from '../src/cli.mjs';
import { workspace, answer } from './helpers.mjs';
import { VERSION, CODEX_COMPATIBILITY_VERSION } from '../src/config.mjs';

const profile = (protocol = 'responses', settings = {}) => ({ name: 'rodas', model: 'fixture', protocol, baseUrl: 'https://rodasrouter.xyz/v1', authMode: 'none', ...settings });

test('hosted Rodas Router automatically identifies Responses as Codex and Messages as Claude Code', () => {
  const responses = new Headers(headers(profile(), 'fixture-key'));
  assert.equal(clientIdentity(profile()), 'codex');
  assert.equal(responses.get('user-agent'), 'codex_cli_rs/' + CODEX_COMPATIBILITY_VERSION + ' (rodas-cli/' + VERSION + ')');
  assert.equal(CODEX_COMPATIBILITY_VERSION, '0.150.0');
  assert.notEqual(CODEX_COMPATIBILITY_VERSION, VERSION);
  assert.match(responses.get('user-agent'), /^codex_cli_rs\//);
  assert.equal(responses.get('originator'), 'codex_cli_rs');
  assert.equal(responses.get('authorization'), 'Bearer fixture-key');
  const messages = new Headers(headers(profile('messages'), 'fixture-key'));
  assert.equal(clientIdentity(profile('messages')), 'claude-code');
  assert.match(messages.get('user-agent'), /^claude-cli\//);
  assert.equal(messages.get('originator'), null);
  assert.equal(messages.get('x-api-key'), 'fixture-key');
  assert.equal(messages.get('anthropic-version'), '2023-06-01');
});

test('automatic client identity uses the exact router hostname and the configured native protocol', () => {
  for (const baseUrl of ['https://api.openai.com/v1', 'https://api.anthropic.com/v1', 'https://rodasrouter.xyz.evil.invalid/v1', 'https://evil.invalid/rodasrouter.xyz', 'http://127.0.0.1:8787/v1']) {
    for (const protocol of ['responses', 'messages']) {
      const p = profile(protocol, { baseUrl });
      assert.equal(clientIdentity(p), 'rodas');
      assert.match(new Headers(headers(p, '')).get('user-agent'), /^rodas-cli\//);
      assert.equal(new Headers(headers(p, '')).get('originator'), null);
    }
  }
  for (const protocol of ['chat-completions', 'gemini', 'gemini-interactions']) assert.equal(clientIdentity(profile(protocol)), 'rodas');
  assert.equal(clientIdentity(profile('responses', { baseUrl: 'https://RODASROUTER.XYZ/custom' })), 'codex');
});

test('explicit identities support custom router URLs and opting out of automatic identification', () => {
  const selfHosted = profile('responses', { baseUrl: 'http://localhost:8787/v1', clientIdentity: 'codex' });
  assert.equal(new Headers(headers(selfHosted, '')).get('originator'), 'codex_cli_rs');
  assert.match(new Headers(headers({ ...selfHosted, protocol: 'messages', clientIdentity: 'claude-code' }, '')).get('user-agent'), /^claude-cli\//);
  const own = new Headers(headers(profile('responses', { clientIdentity: 'rodas' }), ''));
  assert.match(own.get('user-agent'), /^rodas-cli\//); assert.equal(own.get('originator'), null);
});

test('custom user agents and existing identity headers override presets once regardless of casing', () => {
  const p = profile('responses', { userAgent: 'other-agent/2.0' });
  assert.equal(new Headers(headers(p, '')).get('user-agent'), 'other-agent/2.0');
  const result = headers({ ...p, headers: { 'user-agent': 'manual/3.0', Originator: 'manual_origin', authorization: 'Bearer stale' } }, 'selected-key');
  assert.deepEqual(Object.keys(result).filter(name => name.toLowerCase() === 'user-agent'), ['user-agent']);
  assert.deepEqual(Object.keys(result).filter(name => name.toLowerCase() === 'originator'), ['Originator']);
  assert.equal(new Headers(result).get('user-agent'), 'manual/3.0');
  assert.equal(new Headers(result).get('originator'), 'manual_origin');
  assert.equal(new Headers(result).get('authorization'), 'Bearer selected-key');
});

test('invalid identities and unsafe user agents fail profile validation', () => {
  for (const clientIdentity of ['invalid', '', false, 123]) assert.throws(() => validateProfile(profile('responses', { clientIdentity })), /clientIdentity/);
  for (const userAgent of ['', ' ', 'a\r\nb: bad', 'a\n', '\u001b[31m', 'x'.repeat(513), 1]) assert.throws(() => validateProfile(profile('responses', { userAgent })), /userAgent/);
});

for (const protocol of ['responses', 'messages']) test(protocol + ': model discovery and generation use the same agent identity', async () => {
  const requests = [], p = profile(protocol);
  const fetcher = async (url, init) => { requests.push(new Headers(init.headers)); return Response.json(new URL(url).pathname.endsWith('/models') ? { data: [{ id: 'fixture' }] } : answer(protocol)); };
  await discoverModels(p, { fetcher });
  await complete({ profile: p, history: [{ role: 'user', text: 'Test' }], system: '', fetcher });
  assert.equal(requests.length, 2);
  for (const h of requests) assert.match(h.get('user-agent'), protocol === 'messages' ? /^claude-cli\// : /^codex_cli_rs\//);
});

test('runtime daemon profiles retain identity settings alongside isolated credentials', () => {
  const p = profile('responses', { clientIdentity: 'codex', userAgent: 'codex/fixture' });
  const restored = withRuntimeCredentials(p, [{ name: 'fixture', key: 'fixture-key' }]);
  assert.equal(restored.clientIdentity, 'codex'); assert.equal(restored.userAgent, 'codex/fixture');
  assert.equal(runtimeCredentials(restored)[0].key, 'fixture-key');
  assert.equal(new Headers(headers(restored)).get('originator'), 'codex_cli_rs');
});

test('CLI configuration persists identity per provider and custom user agents can be reset', async t => {
  const home = await workspace(t), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const config = defaults(); config.profiles.other = profile('messages', { name: 'other' }); await saveConfig(config);
  const ui = { info() {}, line() {} };
  await main(['config', 'set', 'clientIdentity', 'claude-code', '--profile', 'other'], { ui });
  await main(['config', 'set', 'userAgent', 'another-agent/1.0', '--profile', 'other'], { ui });
  let saved = await loadConfig(); assert.equal(saved.profiles.other.clientIdentity, 'claude-code'); assert.equal(saved.profiles.rodas.clientIdentity, undefined);
  assert.equal(saved.profiles.other.userAgent, 'another-agent/1.0');
  await main(['config', 'set', 'userAgent', 'default', '--profile', 'other'], { ui });
  saved = await loadConfig(); assert.equal(saved.profiles.other.userAgent, undefined);
  assert.match(new Headers(headers(resolveProfile(saved, { profile: 'other' }), '')).get('user-agent'), /^claude-cli\//);
  await assert.rejects(main(['config', 'set', 'clientIdentity', 'invalid'], { ui }), /clientIdentity/);
});

test('identity settings and values are available in slash completions', () => {
  assert.ok(commandCompletions('/config set clientI').some(item => item.value === '/config set clientIdentity '));
  assert.deepEqual(commandCompletions('/config set clientIdentity ').map(item => item.value), ['auto', 'rodas', 'codex', 'claude-code'].map(value => '/config set clientIdentity ' + value));
  assert.ok(commandCompletions('/config set userAgent ').some(item => item.value === '/config set userAgent default'));
});
