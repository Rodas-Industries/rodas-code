import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageQueue } from '../src/queue.mjs';
import { runAgent } from '../src/agent.mjs';
import { newSession, switchSessionProfile, saveSession, loadSession } from '../src/session.mjs';
import { normalize } from '../src/providers.mjs';
import { answer, workspace } from './helpers.mjs';
const profileFor = protocol => ({ name: 'test', protocol, model: 'fixture', baseUrl: 'http://fixture/v1' });
const persist = async () => {};

test('message queue separates steering and deferred messages, preserves FIFO, and follows model switches', () => {
  let session = newSession(profileFor('responses'), '.'); const queue = new MessageQueue(() => session);
  queue.enqueue('after first', 'after'); queue.enqueue('steer first', 'steer'); queue.enqueue('after second', 'after'); queue.enqueue('steer second', 'steer');
  assert.deepEqual(queue.take('steer').map(item => item.text), ['steer first', 'steer second']);
  session = switchSessionProfile(session, profileFor('messages'));
  assert.equal(queue.items.length, 2); assert.equal(queue.remove(2).text, 'after second');
  assert.equal(queue.shift().text, 'after first'); assert.equal(queue.shift(), undefined);
  assert.throws(() => queue.remove(1), /message number/); assert.throws(() => queue.enqueue('x', 'bad'), /timing/);
  assert.equal(queue.enqueue('  ', 'after'), undefined);
  queue.enqueue('one', 'after'); queue.clear(); assert.equal(queue.items.length, 0);
});

for (const protocol of ['messages', 'responses', 'chat-completions']) {
  test(`${protocol}: Enter steering received during generation skips obsolete calls before any file change`, async t => {
    const cwd = await workspace(t), profile = profileFor(protocol), session = newSession(profile, cwd), queue = new MessageQueue(() => session);
    let requests = 0; const sent = [], payloads = [];
    await runAgent({ profile, session, cwd, prompt: 'Write a file', mode: 'auto-edit', persist, hasSteering: () => queue.items.some(item => item.timing === 'steer'), takeSteering: () => queue.take('steer'), onSteering: item => sent.push(item.text), fetcher: async (_, options) => {
      requests++; payloads.push(JSON.parse(options.body));
      if (requests === 1) {
        queue.enqueue('Do not write. Inspect only.', 'steer'); queue.enqueue('Review later', 'after');
        return Response.json(answer(protocol, { tool: { name: 'write_file', arguments: { path: 'obsolete.txt', content: 'must not write' } } }));
      }
      return Response.json(answer(protocol, { text: 'Understood: inspecting only.' }));
    } });
    assert.equal(requests, 2); await assert.rejects(readFile(join(cwd, 'obsolete.txt')), { code: 'ENOENT' });
    assert.equal(session.history[2].isError, true); assert.match(session.history[2].text, /Skipped before execution/);
    assert.deepEqual(sent, ['Do not write. Inspect only.']); assert.equal(queue.items[0].text, 'Review later');
    assert.ok(JSON.stringify(payloads[1]).includes('Do not write. Inspect only.'));
    assert.deepEqual(session.history.map(turn => turn.role), ['user', 'assistant', 'tool', 'user', 'assistant']);
  });
  test(`${protocol}: steering after the first tool skips the rest of the batch and pairs every native call`, async t => {
    const cwd = await workspace(t), profile = profileFor(protocol), session = newSession(profile, cwd), queue = new MessageQueue(() => session);
    const first = normalize(protocol, answer(protocol, { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } }));
    const second = normalize(protocol, answer(protocol, { tool: { name: 'write_file', arguments: { path: 'skip.txt', content: 'skip' } } }));
    let data = answer(protocol);
    if (protocol === 'messages') data.content = [...first.native, { ...second.native[0], id: 'tool_2' }];
    else if (protocol === 'responses') data.output = [...first.native, { ...second.native[0], call_id: 'tool_2' }];
    else data.choices[0].message = { role: 'assistant', content: null, tool_calls: [...first.native.tool_calls, { ...second.native.tool_calls[0], id: 'tool_2' }] };
    let requests = 0, results = 0;
    await runAgent({ profile, session, cwd, prompt: 'Inspect then write', mode: 'auto-edit', persist, hasSteering: () => queue.items.length > 0, takeSteering: () => queue.take('steer'), onResult: () => { if (++results === 1) queue.enqueue('Stop the planned writes', 'steer'); }, fetcher: async () => Response.json(++requests === 1 ? data : answer(protocol, { text: 'Replanned.' })) });
    const outputs = session.history.filter(turn => turn.role === 'tool');
    assert.deepEqual(outputs.map(turn => [turn.callId, !!turn.isError]), [['tool_1', false], ['tool_2', true]]);
    assert.equal(session.history.at(-2).text, 'Stop the planned writes');
    await assert.rejects(readFile(join(cwd, 'skip.txt')), { code: 'ENOENT' });
  });
}

test('steering during a text-only final response continues the same task while deferred messages wait', async t => {
  const cwd = await workspace(t), profile = profileFor('responses'), session = newSession(profile, cwd), queue = new MessageQueue(() => session); let requests = 0;
  await runAgent({ profile, session, cwd, prompt: 'Explain', noTools: true, persist, takeSteering: () => queue.take('steer'), onText: () => { if (requests === 1) { queue.enqueue('Explain more', 'steer'); queue.enqueue('A separate task', 'after'); } }, fetcher: async () => Response.json(answer('responses', { text: ++requests === 1 ? 'Initial answer' : 'Detailed answer' })) });
  assert.equal(requests, 2); assert.equal(session.history.at(-2).text, 'Explain more');
  assert.deepEqual(queue.items.map(item => item.text), ['A separate task']);
});

test('cancellation holds pending messages and saves paired tool output for resume', async t => {
  const cwd = await workspace(t), profile = profileFor('responses'), session = newSession(profile, cwd), queue = new MessageQueue(() => session), controller = new AbortController();
  await assert.rejects(runAgent({ profile, session, cwd, prompt: 'Inspect', signal: controller.signal, persist, hasSteering: () => queue.items.length > 0, takeSteering: () => queue.take('steer'), onResult: () => { queue.enqueue('Steer later', 'steer'); queue.enqueue('Task later', 'after'); controller.abort(new Error('Cancelled')); }, fetcher: async () => Response.json(answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } })) }), /Cancelled/);
  assert.equal(queue.items.length, 2); assert.equal(session.history.at(-1).role, 'tool');
  const previous = process.env.RODAS_HOME; process.env.RODAS_HOME = cwd;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  await saveSession(session); const saved = await loadSession(session.id, profile, cwd);
  assert.deepEqual(saved.pendingMessages, session.pendingMessages);
});
