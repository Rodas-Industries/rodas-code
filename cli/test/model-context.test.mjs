import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelContext, contextMetadata, retainModelContexts, CONTEXT_MODELS } from '../src/model-context.mjs';
import { contextInfo, compactSession } from '../src/context.mjs';
import { collectModels, modelTarget } from '../src/models.mjs';
import { defaults, loadConfig, validateProfile } from '../src/config.mjs';
import { discoverModels } from '../src/providers.mjs';
import { workspace } from './helpers.mjs';
import { reasoningCapabilities } from '../src/reasoning-config.mjs';

test('GPT-6.3 Astra recognizes its input budget, reasoning levels, snapshots and provider overrides', () => {
  for (const model of ['gpt-6.3-astra', 'openai/gpt-6.3-astra', 'gpt-6.3-astra-2026-12-11']) {
    const profile = { model, protocol: 'responses' };
    const info = contextInfo({ profile, session: { history: [] } });
    assert.equal(info.window, 1050000);
    assert.equal(info.budget, 922000);
    assert.equal(info.fallback, false);
  }
  assert.deepEqual(reasoningCapabilities({ model: 'gpt-6.3-astra', protocol: 'responses' }).levels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(modelContext({ model: 'gpt-6.3-astra', modelContexts: { 'gpt-6.3-astra': { contextWindow: 262144 } } }).window, 262144);
  assert.equal(modelContext({ model: 'gpt-6.3-astra', contextWindow: 65536 }).window, 65536);
});

test('named frontier models and smaller models use documented context defaults', () => {
  const cases = {
    'gemini-4-neon': 1048576, 'gemini-4-hydrogen': 1048576, 'gemini-4-carbon': 1048576,
    'gpt-6.1-sol': 1050000, 'gpt-6.2-sol': 1050000, 'gpt-6.2-astra': 1050000,
    'claude-fable-5-2': 1000000, 'claude-opus-5-5': 1000000, 'claude-sonnet-5-5': 1000000, 'claude-haiku-5-5': 1000000,
    'claude-opus-4-5': 200000, 'gpt-4o-mini': 128000, 'gpt-4.1-mini': 1047576,
    'gpt-5-nano': 400000, 'gemini-2.5-flash': 1048576, 'qwen3.8-27b': 262144, 'gpt-oss-120b': 131072,
    'mistral-large-4-1t-a52b': 1000000, 'llama-3.3-70b-instruct': 131072,
  };
  for (const [model, window] of Object.entries(cases)) {
    const result = modelContext({ model });
    assert.equal(result.window, window, model);
    assert.equal(result.source, 'model default');
    assert.equal(result.fallback, false);
  }
  assert.equal(new Set(CONTEXT_MODELS.flatMap(item => item.models)).size, CONTEXT_MODELS.flatMap(item => item.models).length);
});

test('provider prefixes, Claude dot notation and dated snapshots resolve without guessing unknown models', () => {
  for (const model of ['anthropic/claude-opus-4.5', 'global.anthropic.claude-opus-4-5', 'claude-opus-4-5-20251101']) assert.equal(modelContext({ model }).window, 200000);
  for (const model of ['openai/gpt-6.2-sol', 'gpt-6.2-sol-2026-12-01']) assert.equal(modelContext({ model }).window, 1050000);
  for (const model of ['gpt-6.3-sol', 'claude-opus-unknown', 'gemini-4-neon-custom-small', 'custom-alias']) assert.equal(modelContext({ model }).fallback, true);
});

test('manual override takes precedence over provider metadata, model defaults and fallback', () => {
  const profile = { model: 'gpt-6.2-sol', modelContexts: { 'gpt-6.2-sol': { contextWindow: 32768 } } };
  assert.equal(modelContext(profile).window, 32768);
  assert.equal(modelContext(profile).source, 'provider metadata');
  assert.equal(modelContext({ ...profile, model: 'gpt-4o-mini' }).window, 128000);
  assert.equal(modelContext({ ...profile, contextWindow: 64000 }).window, 64000);
  assert.equal(modelContext({ ...profile, contextWindow: 64000 }).source, 'configured');
  assert.equal(modelContext(profile, { context_length: 16000 }).window, 16000);
});

test('context metadata accepts native catalogs and rejects malformed or excessive limits', () => {
  for (const field of ['contextWindow', 'context_window', 'context_length', 'max_model_len']) assert.equal(contextMetadata({ [field]: 65536 }).contextWindow, 65536);
  assert.deepEqual(contextMetadata({ inputTokenLimit: 1048576, outputTokenLimit: 65536 }), { inputTokenLimit: 1048576, outputTokenLimit: 65536 });
  assert.deepEqual(contextMetadata({ max_input_tokens: 200000, max_tokens: 64000 }), { inputTokenLimit: 200000, outputTokenLimit: 64000 });
  for (const value of [0, -1, NaN, Infinity, '1000000', 1.5, 100000001]) assert.equal(contextMetadata({ context_length: value }), undefined);
  const profile = { baseUrl: 'http://fixture', protocol: 'responses', model: 'custom' };
  assert.throws(() => validateProfile({ ...profile, modelContexts: { custom: { contextWindow: 'bad' } } }), /context limits/);
});

test('automatic windows reserve output and enforce the separate maximum input limit', () => {
  const session = { history: [] };
  const info = contextInfo({ profile: { model: 'gpt-6.2-sol', protocol: 'responses', baseUrl: 'http://fixture' }, session });
  assert.equal(info.window, 1050000);
  assert.equal(info.reserved, 8192);
  assert.equal(info.budget, 922000);
  assert.equal(info.source, 'model default');
  const other = contextInfo({ profile: { model: 'gemini-4-carbon', protocol: 'responses', baseUrl: 'http://fixture' }, session });
  assert.equal(other.budget, 1048576 - 8192);
});

test('native model discovery preserves provider context metadata across protocols', async () => {
  for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini']) {
    const profile = { model: 'custom', protocol, baseUrl: 'http://fixture', authMode: 'none' };
    const metadata = protocol === 'gemini' ? { name: 'models/custom', inputTokenLimit: 32768, outputTokenLimit: 8192 } : { id: 'custom', context_length: 32768, max_output_tokens: 8192 };
    const models = await discoverModels(profile, { fetcher: async () => Response.json(protocol === 'gemini' ? { models: [metadata] } : { data: [metadata] }) });
    const saved = {};
    assert.equal(retainModelContexts(saved, models), true);
    assert.equal(modelContext({ ...profile, modelContexts: saved.modelContexts }).window, 32768);
    assert.equal(retainModelContexts(saved, models), false);
  }
});

test('discovered context persists per provider/model and survives switching and reload', async t => {
  const cwd = await workspace(t);
  const previous = process.env.RODAS_HOME;
  process.env.RODAS_HOME = cwd;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const config = defaults();
  config.profiles.rodas.model = 'gpt-6.2-sol';
  config.profiles.other = { ...config.profiles.rodas };
  const current = { ...config.profiles.rodas, name: 'rodas' };
  const catalog = await collectModels(config, { current, discover: async profile => [{ id: 'gpt-6.2-sol', context_length: profile.name === 'rodas' ? 65536 : 32768 }] });
  assert.equal(modelContext(current).window, 65536);
  assert.equal(modelContext(modelTarget(config, 'other/gpt-6.2-sol', current, catalog.models)).window, 32768);
  const restored = await loadConfig();
  assert.equal(modelContext(restored.profiles.rodas).window, 65536);
  assert.equal(modelContext({ ...restored.profiles.rodas, model: 'gpt-4o-mini' }).window, 128000);
});

test('compaction honors automatic window defaults instead of the old 128K fallback', async () => {
  const profile = { model: 'gemini-4-carbon', protocol: 'responses', baseUrl: 'http://fixture' };
  const session = { history: [{ role: 'user', text: 'a'.repeat(400000) }], usage: { input: 0, output: 0 } };
  assert.ok(contextInfo({ profile, session }).used > 128000);
  assert.equal(await compactSession({ profile, session, persist: async () => {}, request: async () => { throw new Error('Should not compact'); } }), false);
});
