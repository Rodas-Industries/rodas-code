import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasoningCapabilities, reasoningMetadata, reasoningSetting } from '../src/reasoning-config.mjs';
import { manageReasoning } from '../src/reasoning-ui.mjs';
import { buildRequest, discoverModels } from '../src/providers.mjs';
import { defaults, saveConfig, loadConfig, validateProfile } from '../src/config.mjs';
import { commandCompletions } from '../src/commands.mjs';
import { workspace } from './helpers.mjs';

test('Sol, Neon and Hydrogen alias levels route through each native protocol and respect metadata', () => {
  for (const model of ['gpt-6.1-sol', 'gpt-6.2-sol', 'gemini-4-neon', 'gemini-4-hydrogen']) {
    const levels = model.startsWith('gpt') ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['low', 'medium', 'high', 'xhigh'];
    for (const protocol of ['responses', 'chat-completions', ...(model.startsWith('gemini') ? ['gemini', 'gemini-interactions'] : [])]) {
      const p = profile(model, protocol);
      assert.deepEqual(reasoningCapabilities(p).levels, levels);
      assert.deepEqual(reasoningCapabilities(p, { supported_reasoning_efforts: ['low', 'high'] }).levels, ['low', 'high']);
      for (const effort of levels) {
        const request = buildRequest({ ...p, reasoning: effort }, [{ role: 'user', text: 'Hello' }], [], 'system');
        assert.equal(protocol === 'responses' ? request.body.reasoning.effort : protocol === 'chat-completions' ? request.body.reasoning_effort : protocol === 'gemini' ? request.body.generationConfig.thinkingConfig.thinkingLevel : request.body.generation_config.thinking_level, effort);
      }
    }
  }
});

function profile(model, protocol = 'responses', settings = {}) { return { name: 'fixture', model, protocol, baseUrl: 'https://fixture.invalid/v1', ...settings }; }
async function environment(t, model = 'claude-fable-5-2', protocol = 'messages') {
  const home = await workspace(t), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const config = defaults(); config.profiles = { fixture: profile(model, protocol) }; config.activeProfile = 'fixture'; await saveConfig(config); return config;
}

for (const [model, included, excluded] of [
  ['claude-fable-5-2', 'max', 'none'], ['anthropic/claude-fable-5.2', 'xhigh', 'none'],
  ['claude-opus-4-6-20260205', 'max', 'xhigh'], ['claude-sonnet-4-6', 'max', 'xhigh'],
  ['gpt-5.2', 'xhigh', 'max'], ['gpt-5.1', 'none', 'xhigh'], ['gpt-5', 'minimal', 'none'],
  ['gpt-6.2-sol', 'xhigh', 'none'], ['gpt-5.2-pro', 'xhigh', 'low'],
]) test('model-specific reasoning levels for ' + model, () => {
  const capability = reasoningCapabilities(profile(model)); assert.ok(capability.known); assert.ok(capability.levels.includes(included)); assert.ok(!capability.levels.includes(excluded));
});

test('model IDs match exact families and snapshots without guessing future versions or transports', () => {
  assert.equal(reasoningCapabilities(profile('claude-fable-5-22')).known, false);
  assert.equal(reasoningCapabilities(profile('claude-fable-5-2', 'responses')).mode, 'effort');
  assert.equal(reasoningCapabilities(profile('claude-fable-5-2', 'messages')).mode, 'adaptive');
});

test('provider metadata overrides the built-in catalog and exact custom settings override metadata', () => {
  const p = profile('claude-fable-5-2'), metadata = { supported_reasoning_efforts: ['low', 'high'] };
  assert.deepEqual(reasoningCapabilities(p, metadata).levels, ['low', 'high']);
  p.modelReasoning = { [p.model]: { levels: ['high', 'max'], mode: 'effort' } };
  assert.deepEqual(reasoningCapabilities(p, metadata).levels, ['high', 'max']);
  assert.deepEqual(reasoningMetadata({ capabilities: { reasoning: false } }), { levels: [] });
  assert.deepEqual(reasoningMetadata({ reasoning: { levels: ['low', 'future-value', 'max', 'max'], mode: 'adaptive' } }), { levels: ['low', 'max'], mode: 'adaptive' });
});

test('native Anthropic adaptive thinking sends max in output_config', () => {
  const body = buildRequest(profile('claude-fable-5-2', 'messages', { reasoning: 'max' }), [], [], '').body;
  assert.deepEqual(body.thinking, { type: 'adaptive' }); assert.deepEqual(body.output_config, { effort: 'max' });
  assert.equal(body.reasoning, undefined); assert.equal(body.reasoning_effort, undefined);
});

test('Claude aliases over Responses and Chat Completions retain their configured transport', () => {
  const responses = buildRequest(profile('claude-fable-5-2', 'responses', { reasoning: 'max' }), [], [], '');
  assert.equal(responses.route, 'responses'); assert.equal(responses.body.reasoning.effort, 'max'); assert.equal(responses.body.output_config, undefined);
  const chat = buildRequest(profile('claude-fable-5-2', 'chat-completions', { reasoning: 'max' }), [], [], '');
  assert.equal(chat.route, 'chat/completions'); assert.equal(chat.body.reasoning_effort, 'max'); assert.equal(chat.body.thinking, undefined);
});

test('legacy Anthropic thinking uses a budget below max_tokens and validates insufficient room', () => {
  const p = profile('claude-sonnet-4-5', 'messages', { reasoning: 'high', maxTokens: 4096 });
  assert.deepEqual(buildRequest(p, [], [], '').body.thinking, { type: 'enabled', budget_tokens: 4095 });
  assert.throws(() => buildRequest({ ...p, maxTokens: 1024 }, [], [], ''), /maxTokens greater than 1024/);
  assert.throws(() => buildRequest({ ...p, reasoning: 'max' }, [], [], ''), /unsupported/);
});

test('model-specific effort overrides legacy provider defaults and default removes request controls', () => {
  const p = profile('gpt-5.2', 'responses', { reasoning: 'high', modelReasoning: { 'gpt-5.2': { effort: 'default' }, 'gpt-5.1': { effort: 'low' } } });
  assert.equal(reasoningSetting(p), undefined); assert.equal(buildRequest(p, [], [], '').body.reasoning, undefined);
  assert.equal(buildRequest({ ...p, model: 'gpt-5.1' }, [], [], '').body.reasoning.effort, 'low');
  assert.throws(() => buildRequest({ ...p, modelReasoning: { 'gpt-5.2': { effort: 'max' } } }, [], [], ''), /unsupported/);
});

test('Gemini uses native levels or budgets and overrides a legacy budget only for an explicit model choice', () => {
  const p = profile('gemini-2.5-flash', 'gemini', { thinkingBudget: 1024, modelReasoning: { 'gemini-2.5-flash': { effort: 'none' } } });
  assert.equal(buildRequest(p, [], [], '').body.generationConfig.thinkingConfig.thinkingBudget, 0);
  assert.equal(buildRequest({ ...p, modelReasoning: { 'gemini-2.5-flash': { effort: 'default' } } }, [], [], '').body.generationConfig.thinkingConfig.thinkingBudget, 1024);
  assert.deepEqual(reasoningCapabilities(profile('gemini-3-pro', 'gemini')).levels, ['low', 'high']);
  assert.ok(!reasoningCapabilities(profile('gemini-2.5-flash', 'gemini-interactions')).levels.includes('none'));
});

test('the model discovery endpoint preserves advertised effort levels', async () => {
  const models = await discoverModels(profile('alias'), { fetcher: async () => new Response(JSON.stringify({ data: [{ id: 'alias', reasoning: { levels: ['low', 'high', 'max'] } }] }), { headers: { 'content-type': 'application/json' } }) });
  assert.deepEqual(models[0].reasoningCapabilities, { levels: ['low', 'high', 'max'] });
});

test('reasoning UI offers max for Fable and saves choices per provider and model', async t => {
  const config = await environment(t), logs = []; let options;
  const ui = { info: text => logs.push(text), select: async (title, choices) => { options = choices; return 'max'; } };
  const selected = await manageReasoning(config, config.profiles.fixture, ui);
  assert.ok(options.some(item => item.value === 'max')); assert.equal(reasoningSetting(selected), 'max');
  assert.equal((await loadConfig()).profiles.fixture.modelReasoning['claude-fable-5-2'].effort, 'max');
  assert.equal(reasoningSetting({ ...selected, model: 'claude-sonnet-4-5' }), undefined);
  await assert.rejects(manageReasoning(config, { ...selected, model: 'claude-sonnet-4-5' }, ui, 'max'), /Unsupported reasoning level/);
});

test('custom aliases can configure levels and persist the correct Messages mode', async t => {
  const config = await environment(t, 'private-fable');
  const ui = { info() {}, select: async () => 'adaptive', multiselect: async () => ['low', 'high', 'max'] };
  let p = await manageReasoning(config, config.profiles.fixture, ui, 'configure');
  p = await manageReasoning(config, p, ui, 'max');
  assert.equal(buildRequest(p, [], [], '').body.output_config.effort, 'max');
  assert.deepEqual((await loadConfig()).profiles.fixture.modelReasoning['private-fable'].levels, ['low', 'high', 'max']);
  await manageReasoning(config, p, ui, 'reset'); assert.equal((await loadConfig()).profiles.fixture.modelReasoning['private-fable'], undefined);
});

test('cancelling capability configuration leaves saved settings unchanged', async t => {
  const config = await environment(t), before = JSON.stringify(await loadConfig());
  const ui = { info() {}, select: async () => 'adaptive', multiselect: async () => null };
  await manageReasoning(config, config.profiles.fixture, ui, 'configure'); assert.equal(JSON.stringify(await loadConfig()), before);
});

test('reasoning metadata snapshots persist while later provider metadata takes precedence', async t => {
  const config = await environment(t, 'private-fable');
  const p = await manageReasoning(config, config.profiles.fixture, { info() {} }, 'max', { reasoningCapabilities: { levels: ['low', 'max'], mode: 'adaptive' } });
  assert.equal(reasoningCapabilities(p).source, 'provider metadata');
  assert.deepEqual(reasoningCapabilities(p, { reasoningCapabilities: { levels: ['low'] } }).levels, ['low']);
});

test('reasoning menus and tab completion share the model-specific levels', () => {
  assert.ok(commandCompletions('/reasoning ', { reasoningLevels: ['low', 'high', 'max'] }).some(item => item.value === '/reasoning max'));
  assert.ok(!commandCompletions('/reasoning ', { reasoningLevels: ['low', 'high'] }).some(item => item.value === '/reasoning max'));
});

test('invalid saved reasoning settings are rejected before requests', () => {
  for (const settings of [{ reasoning: 'bogus' }, { modelReasoning: [] }, { modelReasoning: { alias: { levels: ['bogus'] } } }, { modelReasoning: { alias: { mode: 'bogus' } } }, { modelReasoning: { alias: { effort: 'bogus' } } }]) assert.throws(() => validateProfile(profile('alias', 'responses', settings)), /reasoning|modelReasoning/);
});
