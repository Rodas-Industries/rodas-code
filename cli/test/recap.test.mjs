import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationRecap, generateRecap } from '../src/recap.mjs';
import { answer } from './helpers.mjs';
test('empty and harness-only conversations never send recap requests', async () => {
  for (const history of [[], [{ role: 'user', text: '   ' }], [{ role: 'user', source: 'harness', text: 'Restored checkpoint' }]]) {
    const text = await generateRecap({ session: { history }, fetcher: () => assert.fail('Empty recap must not call the provider') });
    assert.equal(text, 'Nothing to recap yet. Send a message first.');
  }
});
test('archived conversation messages remain eligible for model recap', async () => {
  const text = await generateRecap({ session: { history: [], compactions: [{ history: [{ role: 'user', text: 'Archived task' }] }] }, profile: { protocol: 'responses', model: 'fixture', baseUrl: 'http://fixture/v1' }, fetcher: async () => Response.json(answer('responses', { text: 'Archived recap' })) });
  assert.equal(text, 'Archived recap');
});
for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini', 'gemini-interactions']) test('model recap uses native ' + protocol + ' without tools or history mutation', async () => {
  const session = { history: [{ role: 'user', text: 'Review exact-file.js' }, { role: 'assistant', text: 'Implemented changes.' }], compactions: [] };
  const before = JSON.stringify(session);
  let requests = 0;
  const text = await generateRecap({ session, profile: { protocol, model: 'fixture', baseUrl: 'http://fixture/v1' }, fetcher: async (_url, options) => {
    requests++; const body = JSON.parse(options.body);
    assert.match(options.body, /exact-file\.js/); assert.ok(!body.tools?.length);
    return Response.json(answer(protocol, { text: 'Model-written recap.' }));
  } });
  assert.equal(text, 'Model-written recap.'); assert.equal(requests, 1); assert.equal(JSON.stringify(session), before);
});
import { canonicalCommand, commandCompletions, RUNNING_COMMANDS } from '../src/commands.mjs';
test('recap is registered for idle and running command completion', () => {
  assert.equal(canonicalCommand('/recap'), '/recap');
  assert.equal(canonicalCommand('/mode'), '/permissions');
  assert.ok(RUNNING_COMMANDS.has('/recap'));
  assert.ok(commandCompletions('/rec', { running: true }).some(item => item.value === '/recap'));
});
test('recap includes archived requests, changes and pending work without mutating state', () => {
  const session = { model: 'fixture', profile: 'test', compactions: [{ history: [{ role: 'user', text: 'Original task' }] }], history: [{ role: 'tool', change: { path: 'a.js' } }, { role: 'assistant', text: 'Implemented feature' }], plan: [{ title: 'Verify', status: 'pending' }] };
  const before = JSON.stringify(session), recap = conversationRecap(session);
  assert.match(recap, /Original task/); assert.match(recap, /a\.js/); assert.match(recap, /Verify/);
  assert.equal(JSON.stringify(session), before);
  assert.equal(conversationRecap(null), 'No conversation is open.');
});
