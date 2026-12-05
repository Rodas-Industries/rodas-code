import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectModels, showModels, manageModels, modelTarget } from '../src/models.mjs';
import { saveConfig, loadConfig, defaults } from '../src/config.mjs';
import { workspace } from './helpers.mjs';

const configFor = () => ({ ...defaults(), activeProfile: 'one', profiles: {
  one: { protocol: 'responses', baseUrl: 'http://fixture', model: 'a', authMode: 'none', enabledModels: ['a'], knownModels: ['a', 'b'] },
  two: { protocol: 'responses', baseUrl: 'http://fixture', model: 'b', authMode: 'none' },
} });
const discover = async () => [{ id: 'a' }, { id: 'b' }, { id: 'new' }];
async function environment(t) { const home = await workspace(t), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = home; t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; }); }
const uiFor = () => ({ line() {}, info() {}, c: (_, text) => text, muted: text => text, startSpinner() {}, stopSpinner() {} });
test('model visibility filters each provider independently while explicit IDs still work', async () => {
  const config = configFor(), catalog = await collectModels(config, { discover });
  assert.deepEqual(catalog.models.filter(model => model.provider === 'one').map(model => model.id), ['a']);
  assert.equal(catalog.models.filter(model => model.provider === 'two').length, 3);
  assert.equal(modelTarget(config, 'one/b', { name: 'one', ...config.profiles.one }, catalog.models).model, 'b');
  assert.equal((await collectModels(config, { discover, includeHidden: true })).models.length, 6);
});
test('new model checklist asks only about unseen IDs and remembers accepted or declined models', async t => {
  await environment(t); const config = configFor(); await saveConfig(config); const ui = uiFor(); let checks = 0;
  ui.multiselect = async (title, items, options) => { checks++; assert.match(title, /new models discovered/); assert.deepEqual(items.map(item => item.value), ['new']); assert.deepEqual(options.checked, []); return ['new']; };
  let catalog;
  await showModels(config, ui, { discover, onCatalog: value => { catalog = value; } });
  assert.equal(checks, 1); assert.deepEqual(catalog.models.filter(model => model.provider === 'one').map(model => model.id), ['a', 'new']);
  await showModels(config, ui, { discover }); assert.equal(checks, 1);
  assert.deepEqual((await loadConfig()).profiles.one.enabledModels, ['a', 'new']);
});
test('cancelled discovery checklists do not acknowledge new models and provider management can hide every model', async t => {
  await environment(t); const config = configFor(); await saveConfig(config); const ui = uiFor(); ui.multiselect = async () => null;
  await showModels(config, ui, { discover }); assert.deepEqual(config.profiles.one.knownModels, ['a', 'b']);
  ui.multiselect = async (title, items, options) => { assert.equal(items.length, 3); assert.deepEqual(options.checked, ['a']); return []; };
  await manageModels(config, ui, { discover, only: 'one' });
  assert.deepEqual((await loadConfig()).profiles.one.enabledModels, []);
  assert.equal((await collectModels(config, { discover, only: 'one' })).models.length, 0);
});
