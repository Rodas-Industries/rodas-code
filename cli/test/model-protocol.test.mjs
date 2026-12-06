import test from 'node:test';
import assert from 'node:assert/strict';
import { PROTOCOLS, resolveProfile, setModelProtocol, modelProtocol, validateProfile, loadConfig } from '../src/config.mjs';
import { modelTarget, collectModels } from '../src/models.mjs';
import { manageProtocol } from '../src/protocol-ui.mjs';
import { buildRequest } from '../src/providers.mjs';
import { commandCompletions } from '../src/commands.mjs';
import { workspace } from './helpers.mjs';

const profile = () => ({ baseUrl: 'https://fixture.invalid/v1', protocol: 'responses', model: 'default-model', authMode: 'none' });
const config = () => ({ version: 1, activeProfile: 'one', profiles: { one: profile(), two: profile() } });

test('model protocols select native APIs per provider and retain defaults when switching away', async () => {
  const saved = config();
  for (const protocol of PROTOCOLS) saved.profiles.one = setModelProtocol(saved.profiles.one, 'model/' + protocol, protocol);
  for (const protocol of PROTOCOLS) {
    const selected = resolveProfile(saved, { model: 'one/model/' + protocol });
    assert.equal(selected.protocol, protocol);
    assert.equal(selected.model, 'model/' + protocol);
    const switched = modelTarget(saved, 'one/model/' + protocol, resolveProfile(saved));
    assert.equal(switched.protocol, protocol);
    assert.equal(modelTarget(saved, 'one/other', switched).protocol, 'responses');
    assert.equal(modelTarget(saved, 'two/model/' + protocol, switched).protocol, 'responses');
  }
  const messages = modelTarget(saved, 'one/model/messages', resolveProfile(saved));
  assert.equal(buildRequest(messages, [{ role: 'user', text: 'Hello' }], [], 'Fixture').route, 'messages');
  assert.equal(resolveProfile(saved, { model: 'one/model/messages', protocol: 'chat-completions' }).protocol, 'chat-completions');
  assert.equal(saved.profiles.one.protocol, 'responses');
  const catalog = await collectModels(saved, { discover: async () => [{ id: 'model/messages' }, { id: 'other' }] });
  assert.equal(catalog.models.find(item => item.provider === 'one' && item.id === 'model/messages').protocol, 'messages');
  assert.equal(catalog.models.find(item => item.provider === 'two' && item.id === 'model/messages').protocol, 'responses');
});

test('model protocol validation rejects invalid data without mutation and supports reset', () => {
  const saved = setModelProtocol(profile(), 'special', 'messages');
  assert.equal(modelProtocol(saved, 'special'), 'messages');
  const reset = setModelProtocol(saved, 'special', 'default');
  assert.equal(modelProtocol(reset, 'special'), 'responses');
  assert.equal(modelProtocol(saved, 'special'), 'messages');
  assert.throws(() => setModelProtocol(saved, '', 'messages'), /valid model/);
  assert.throws(() => setModelProtocol(saved, 'special', 'invalid'), /Protocol must/);
  for (const modelProtocols of [null, [], 'messages', { special: 'invalid' }, { '': 'messages' }]) {
    assert.throws(() => validateProfile({ ...saved, modelProtocols }), /modelProtocols/);
  }
  const inherited = Object.create({ special: 'messages' });
  assert.equal(modelProtocol({ ...profile(), modelProtocols: inherited }, 'special'), 'responses');
  const unusual = setModelProtocol(profile(), '__proto__', 'messages');
  assert.equal(modelProtocol(unusual, '__proto__'), 'messages');
  assert.equal(Object.getPrototypeOf(unusual.modelProtocols), null);
});

test('protocol picker saves only the selected model, cancels safely, and offers completion', async t => {
  const previous = process.env.RODAS_HOME;
  process.env.RODAS_HOME = await workspace(t);
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const saved = config(), current = resolveProfile(saved), messages = [];
  const ui = { info: text => messages.push(text), select: async (_title, choices, options) => {
    assert.equal(options.initial, 'default');
    assert.deepEqual(choices.map(item => item.value), ['default', ...PROTOCOLS]);
    return 'messages';
  } };
  const selected = await manageProtocol(saved, current, ui);
  assert.equal(selected.protocol, 'messages');
  assert.equal((await loadConfig()).profiles.one.modelProtocols['default-model'], 'messages');
  assert.equal(saved.profiles.one.protocol, 'responses');
  assert.equal(saved.profiles.two.modelProtocols, undefined);
  assert.equal(await manageProtocol(saved, selected, { ...ui, select: async () => null }), selected);
  assert.equal(await manageProtocol(saved, selected, ui, 'status'), selected);
  await assert.rejects(manageProtocol(saved, selected, ui, 'invalid'), /Protocol must/);
  assert.equal((await loadConfig()).profiles.one.modelProtocols['default-model'], 'messages');
  assert.equal((await manageProtocol(saved, selected, ui, 'default')).protocol, 'responses');
  assert.ok(commandCompletions('/protocol mess').some(item => item.value === '/protocol messages'));
});
