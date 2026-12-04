import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspace } from './helpers.mjs';
import { defaults, saveConfig, saveCredentials, loadConfig, upsertKey, savedKeys } from '../src/config.mjs';
import { removeProvider } from '../src/setup.mjs';

async function environment(t) {
  const directory = await workspace(t), previous = process.env.RODAS_HOME;
  process.env.RODAS_HOME = directory;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const config = defaults(); config.profiles.rodas.model = 'model-a';
  config.profiles.other = { protocol: 'messages', baseUrl: 'http://other.fixture/v1', model: 'model-b' };
  upsertKey(config, 'rodas', 'primary', 'fixture-rodas-secret'); upsertKey(config, 'other', 'primary', 'fixture-other-secret');
  await saveConfig(config); await saveCredentials(config); return config;
}
const ui = answer => ({ select: async () => answer, info() {} });
test('provider deletion removes its credentials and selects a remaining default', async t => {
  const config = await environment(t);
  assert.equal(await removeProvider(config, 'rodas', ui('yes'), { current: 'rodas' }), true);
  const stored = await loadConfig();
  assert.equal(stored.activeProfile, 'other'); assert.equal(stored.profiles.rodas, undefined);
  assert.equal(savedKeys(stored, 'rodas').length, 0); assert.equal(savedKeys(stored, 'other')[0].value, 'fixture-other-secret');
});
test('declining or cancelling provider deletion retains profiles and saved keys', async t => {
  const config = await environment(t);
  assert.equal(await removeProvider(config, 'other', ui('no')), false);
  await assert.rejects(removeProvider(config, 'other', ui(null)), /Cancelled/);
  const stored = await loadConfig(); assert.equal(stored.activeProfile, 'rodas'); assert.ok(stored.profiles.other); assert.equal(savedKeys(stored, 'other').length, 1);
});
test('deleting an inactive provider preserves the current default and guards invalid targets', async t => {
  const config = await environment(t);
  await assert.rejects(removeProvider(config, 'missing', ui('yes')), /existing provider/);
  await removeProvider(config, 'other', ui('yes'));
  assert.equal((await loadConfig()).activeProfile, 'rodas');
  await assert.rejects(removeProvider(config, 'rodas', ui('yes')), /last provider/);
});
test('current provider cannot be removed without another configured model', async t => {
  const config = await environment(t); delete config.profiles.other.model;
  await assert.rejects(removeProvider(config, 'rodas', ui('yes'), { current: 'rodas' }), /Configure a model/);
  assert.ok(config.profiles.rodas);
});
