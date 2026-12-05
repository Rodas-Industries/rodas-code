import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults, resolveMaxSteps, validateMaxSteps, loadConfig, saveConfig, configPath } from '../src/config.mjs';
import { commandCompletions } from '../src/commands.mjs';
import { workspace } from './helpers.mjs';
import { writeFile } from 'node:fs/promises';

test('step limits use flag, saved preference, then default, with bounded validation', () => {
  assert.equal(resolveMaxSteps(defaults()), 30);
  assert.equal(resolveMaxSteps({ maxSteps: 200 }), 200);
  assert.equal(resolveMaxSteps({ maxSteps: 200 }, '60'), 60);
  for (const value of [1, 30, 200, 1000]) assert.equal(validateMaxSteps(value), value);
  for (const value of [0, -1, 1001, 1.5, NaN, Infinity, '200', null, true]) assert.throws(() => validateMaxSteps(value), /integer from 1 to 1000/);
  for (const value of ['', '0', '1.5', 'invalid', '1001']) assert.throws(() => resolveMaxSteps({}, value), /--max-steps/);
});

test('saved step limit survives configuration reload and older configuration needs no migration', async t => {
  const previous = process.env.RODAS_HOME; process.env.RODAS_HOME = await workspace(t);
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const config = defaults(); await saveConfig(config);
  assert.equal(resolveMaxSteps(await loadConfig()), 30);
  config.maxSteps = 200; await saveConfig(config);
  assert.equal(resolveMaxSteps(await loadConfig()), 200);
  for (const maxSteps of [0, '200', 1001, null]) {
    await writeFile(configPath(), JSON.stringify({ ...config, maxSteps }));
    await assert.rejects(loadConfig(), /maxSteps must be an integer/);
  }
});

test('step configuration is discoverable through slash completions', () => {
  assert.ok(commandCompletions('/config set max').some(item => item.value === '/config set maxSteps '));
  assert.ok(commandCompletions('/config set maxSteps ').some(item => item.value === '/config set maxSteps default'));
  assert.deepEqual(commandCompletions('/config set maxSteps ', { running: true }), []);
});
