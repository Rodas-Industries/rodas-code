import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectModels, MODEL_CACHE_TTL } from '../src/models.mjs';
import { defaults, upsertKey, withCredentials } from '../src/config.mjs';

function configFor() {
  return { ...defaults(), activeProfile: 'one', profiles: { one: { protocol: 'responses', baseUrl: 'http://models.fixture/v1', model: 'first', authMode: 'none' } } };
}
test('model discovery caches for ten minutes and refresh bypasses cache', async () => {
  const config = configFor(); let calls = 0;
  const discover = async () => [{ id: 'catalog-' + ++calls }];
  assert.equal((await collectModels(config, { discover, now: 100 })).models[0].id, 'catalog-1');
  await collectModels(config, { discover, now: 100 + MODEL_CACHE_TTL - 1 }); assert.equal(calls, 1);
  await collectModels(config, { discover, now: 100 + MODEL_CACHE_TTL }); assert.equal(calls, 2);
  await collectModels(config, { discover, now: 101 + MODEL_CACHE_TTL, refresh: true }); assert.equal(calls, 3);
});
test('model switching and visibility changes reuse discovery without retaining stale selections', async () => {
  const config = configFor(); let calls = 0;
  const discover = async () => { calls++; return [{ id: 'first' }, { id: 'second' }]; };
  await collectModels(config, { discover });
  config.profiles.one.model = 'second'; config.profiles.one.enabledModels = ['second'];
  const catalog = await collectModels(config, { discover, current: withCredentials(config, 'one') });
  assert.equal(calls, 1); assert.deepEqual(catalog.models.map(model => model.id), ['second']);
  catalog.models[0].id = 'mutated';
  assert.equal((await collectModels(config, { discover })).models[0].id, 'second');
});
test('discovery cache is invalidated by endpoint, protocol, header and saved key changes', async () => {
  const config = configFor(); let calls = 0;
  const discover = async () => { calls++; return [{ id: 'first' }]; };
  await collectModels(config, { discover });
  config.profiles.one.baseUrl = 'http://other.fixture/v1'; await collectModels(config, { discover });
  config.profiles.one.protocol = 'messages'; await collectModels(config, { discover });
  config.profiles.one.headers = { 'x-fixture': 'different' }; await collectModels(config, { discover });
  upsertKey(config, 'one', 'primary', 'fixture-secret-one'); await collectModels(config, { discover });
  upsertKey(config, 'one', 'primary', 'fixture-secret-two'); await collectModels(config, { discover });
  assert.equal(calls, 6);
});
test('one provider failure is not cached and cannot hide another provider catalog', async () => {
  const config = configFor(); config.profiles.two = { ...config.profiles.one }; let calls = 0, failing = true;
  const discover = async profile => { calls++; if (profile.name === 'one' && failing) throw new Error('temporarily unavailable'); return [{ id: profile.name }]; };
  const first = await collectModels(config, { discover }); assert.equal(first.errors.length, 1);
  failing = false;
  const second = await collectModels(config, { discover }); assert.equal(second.errors.length, 0); assert.equal(calls, 3);
});
test('changing client identity or user agent refreshes identity-dependent model discovery', async () => {
  const config = configFor(); let calls = 0;
  const discover = async () => { calls++; return [{ id: 'first' }]; };
  await collectModels(config, { discover });
  config.profiles.one.clientIdentity = 'codex'; await collectModels(config, { discover });
  config.profiles.one.userAgent = 'codex/fixture'; await collectModels(config, { discover });
  await collectModels(config, { discover }); assert.equal(calls, 3);
});
test('aborted discovery does not populate the cache', async () => {
  const config = configFor(), controller = new AbortController(); let calls = 0;
  const discover = async () => { calls++; if (calls === 1) controller.abort(); return [{ id: 'first' }]; };
  await assert.rejects(collectModels(config, { discover, signal: controller.signal }), /abort/i);
  await collectModels(config, { discover }); assert.equal(calls, 2);
});
