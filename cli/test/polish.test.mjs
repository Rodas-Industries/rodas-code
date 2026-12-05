import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectModels, MODEL_CACHE_TTL } from '../src/models.mjs';
import { suggestCommands, unknownCommandMessage, RUNNING_COMMANDS } from '../src/commands.mjs';
import { upsertKey } from '../src/config.mjs';

const settings = () => ({ version: 1, activeProfile: 'one', profiles: { one: { baseUrl: 'https://fixture.example/v1', protocol: 'responses', model: 'configured', authMode: 'none' } } });
test('a provider outage retains its last discovered models with a visible stale warning', async () => {
  const config = settings(); let failing = false;
  const discover = async () => { if (failing) throw new Error('Provider offline.'); return [{ id: 'first' }, { id: 'second' }]; };
  await collectModels(config, { discover, now: 10 }); failing = true;
  const result = await collectModels(config, { discover, now: MODEL_CACHE_TTL + 11 });
  assert.deepEqual(result.models.map(item => item.id), ['configured', 'first', 'second']);
  assert.equal(result.models.every(item => item.stale), true); assert.match(result.errors[0].message, /Provider offline.*cached models.*refresh/);
});
test('failed manual refresh does not poison the cache and later successful discovery replaces it', async () => {
  const config = settings(); let calls = 0;
  const discover = async () => { if (++calls === 2) throw new Error('Unavailable'); return [{ id: 'catalog-' + calls }]; };
  await collectModels(config, { discover, now: 100 });
  const failed = await collectModels(config, { discover, refresh: true, now: 110 }); assert.equal(failed.errors.length, 1);
  const cached = await collectModels(config, { discover, now: 120 }); assert.equal(calls, 2); assert.equal(cached.errors.length, 0);
  const refreshed = await collectModels(config, { discover, refresh: true, now: 130 }); assert.equal(refreshed.errors.length, 0);
  assert.ok(refreshed.models.some(model => model.id === 'catalog-3')); assert.ok(!refreshed.models.some(model => model.id === 'catalog-1'));
});
test('stale discovery honors model visibility and never crosses changed credential boundaries', async () => {
  const config = settings(); let failed = false;
  const discover = async () => { if (failed) throw new Error('Offline'); return [{ id: 'first' }, { id: 'second' }]; };
  await collectModels(config, { discover, now: 100 }); failed = true; config.profiles.one.enabledModels = ['second'];
  const stale = await collectModels(config, { discover, refresh: true, now: 120 }); assert.deepEqual(stale.models.map(model => model.id), ['second']);
  upsertKey(config, 'one', 'new', 'new-credential');
  const differentKey = await collectModels(config, { discover, refresh: true, now: 130 }); assert.ok(!differentKey.allModels.some(model => model.id === 'first'));
  assert.ok(!differentKey.allModels.some(model => model.stale));
});
test('cancelled refresh never silently falls back to cached data', async () => {
  const config = settings(), controller = new AbortController(); let cancel = false;
  const discover = async () => { if (cancel) { controller.abort(); throw new Error('Cancelled'); } return [{ id: 'first' }]; };
  await collectModels(config, { discover }); cancel = true;
  await assert.rejects(collectModels(config, { discover, refresh: true, signal: controller.signal }), /abort/i);
});
test('misspelled commands suggest useful canonical commands without executing them', () => {
  assert.equal(suggestCommands('/modle')[0], '/model');
  assert.equal(suggestCommands('/permisions')[0], '/permissions');
  assert.equal(suggestCommands('/resuem')[0], '/resume');
  assert.match(unknownCommandMessage('/modle'), /Unknown command.*Did you mean.*\/model/);
  assert.equal(unknownCommandMessage('/this-command-does-not-exist'), 'Unknown command /this-command-does-not-exist. Use /help.');
  assert.deepEqual(suggestCommands('a'.repeat(100000)), []);
  assert.deepEqual(suggestCommands('/model\nmalicious'), []);
});
test('live command suggestions contain only commands available during a running turn', () => {
  const suggestions = suggestCommands('/statu', { running: true }); assert.equal(suggestions[0], '/status');
  assert.ok(suggestions.every(command => RUNNING_COMMANDS.has(command)));
  assert.ok(!suggestCommands('/modle', { running: true }).includes('/model'));
});
