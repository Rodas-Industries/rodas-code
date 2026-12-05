import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offerRtk, rtkInstallCommand, rtkPrompt } from '../src/rtk.mjs';

test('RTK installation uses the correct platform and existing RTK needs no prompt', async () => {
  assert.match(rtkInstallCommand('win32'), /--id rtk-ai.rtk/);
  assert.equal(rtkInstallCommand('darwin'), 'brew install rtk');
  assert.match(rtkInstallCommand('linux'), /rtk-ai\/rtk/);
  assert.match(rtkPrompt({ available: true }), /rtk proxy/);
  assert.match(rtkPrompt({ available: false }), /Do not install RTK independently/);
  assert.equal(await offerRtk({ status: { available: true }, ask: () => assert.fail('Unexpected question') }), '');
});

test('declining installation persists per conversation and never executes a command', async () => {
  const session = {}; let questions = 0, saves = 0;
  const options = { status: { available: false }, session, ask: async () => { questions++; return 'Continue without RTK'; }, execute: () => assert.fail('Unexpected install'), persist: async () => { saves++; } };
  assert.match(await offerRtk(options), /skipped/);
  assert.equal(await offerRtk(options), '');
  assert.equal(questions, 1); assert.equal(saves, 1); assert.equal(session.rtkInstallChoice, 'declined');
});

test('installation requires explicit consent and updates the runtime capability', async () => {
  const status = { available: false }, session = {}; let asked = false, saved = false, calls = 0;
  const text = await offerRtk({ status, session, platform: 'win32', persist: async () => { saved = true; }, ask: async question => { asked = true; assert.match(question.question, /winget install/); return 'Install RTK'; }, execute: async args => { assert.ok(asked && saved); calls++; assert.equal(args.command, rtkInstallCommand('win32')); return { text: 'Installed', isError: false }; }, probe: async options => { assert.equal(options.refresh, true); return { available: true }; } });
  assert.equal(calls, 1); assert.equal(status.available, true); assert.match(text, /subsequent shell/);
});

test('dismissal and unavailable interaction never trigger installation', async () => {
  const common = { status: { available: false }, session: {}, persist: async () => {}, execute: () => assert.fail('Unexpected install') };
  assert.equal(await offerRtk(common), '');
  await offerRtk({ ...common, ask: async () => null });
  assert.equal(common.session.rtkInstallChoice, 'declined');
});

test('failed installation continues without retry and cancellation never starts installation', async () => {
  const options = { status: { available: false }, session: {}, ask: async () => 'Install RTK', persist: async () => {}, execute: async () => ({ text: 'Not found', isError: true }), probe: async () => ({ available: false }) };
  assert.match(await offerRtk(options), /Do not retry/);
  assert.equal(await offerRtk(options), '');
  const controller = new AbortController();
  await assert.rejects(offerRtk({ ...options, session: {}, signal: controller.signal, ask: async () => { controller.abort(); return 'Install RTK'; }, execute: () => assert.fail('Unexpected install') }), { name: 'AbortError' });
});
