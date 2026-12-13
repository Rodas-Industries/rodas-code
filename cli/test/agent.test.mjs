import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgent } from '../src/agent.mjs';
import { newSession, sessionMarkdown } from '../src/session.mjs';
import { workspace, server, answer, wire, event } from './helpers.mjs';

for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(`${protocol}: end-to-end agent writes a file and sends native tool output back`, async t => {
    const cwd = await workspace(t); let requests = 0; const payloads = []; let output = '';
    const baseUrl = await server(t, (req, res, payload) => {
      requests++; payloads.push(payload);
      const data = answer(protocol, requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'result.txt', content: 'Hello from Rodas' } } } : { text: 'Created result.txt ✓' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-rodas-request-id': 'native-router-fixture' }); res.end(wire(protocol, data));
    });
    const profile = { name: 'test', protocol, model: 'alias', baseUrl }; const session = newSession(profile, cwd);
    await runAgent({ profile, session, prompt: 'Create a file', cwd, mode: 'auto-edit', persist: async () => {}, onText: text => { output += text; } });
    assert.equal(requests, 2); assert.equal(output, 'Created result.txt ✓'); assert.equal(await readFile(join(cwd, 'result.txt'), 'utf8'), 'Hello from Rodas');
    assert.equal(session.history.length, 4); assert.equal(session.history[2].role, 'tool'); assert.equal(session.usage.input, 24);
    for (const turn of session.history.filter(turn => turn.role === 'assistant')) {
      assert.equal(turn.model, 'alias'); assert.equal(turn.provider, 'test'); assert.equal(turn.protocol, protocol);
    }
    assert.ok(JSON.stringify(payloads[1]).includes('Wrote result.txt')); assert.ok(JSON.stringify(payloads[1]).includes('tool_1'));
  });
}
test('step limit bounds runaway tool loops and preserves paired results', async t => {
  const cwd = await workspace(t); const profile = { name: 'x', protocol: 'responses', model: 'x', baseUrl: 'http://fixture' }; const session = newSession(profile, cwd);
  await assert.rejects(runAgent({ profile, session, prompt: 'Loop', cwd, maxSteps: 2, persist: async () => {}, fetcher: async () => Response.json(answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } })) }), /2-step limit/);
  assert.deepEqual(session.history.map(t => t.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
});

for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  for (const streaming of [false, true]) test(protocol + ': two tools in ONE model response return together (' + (streaming ? 'stream' : 'JSON') + ')', async t => {
    const cwd = await workspace(t); let requests = 0; const payloads = [];
    const batch = answer(protocol, { tool: { name: 'write_file', arguments: { path: 'first.txt', content: 'first' } } });
    const second = answer(protocol, { tool: { name: 'write_file', arguments: { path: 'second.txt', content: 'second' } } });
    if (protocol === 'responses') batch.output.push({ ...second.output[0], id: 'fc_2', call_id: 'tool_2' });
    else if (protocol === 'messages') batch.content.push({ ...second.content[0], id: 'tool_2' });
    else if (protocol === 'gemini') batch.candidates[0].content.parts.push({ ...second.candidates[0].content.parts[0], functionCall: { ...second.candidates[0].content.parts[0].functionCall, id: 'tool_2' } });
    else if (protocol === 'gemini-interactions') batch.steps.push({ ...second.steps[1], id: 'tool_2' });
    else batch.choices[0].message.tool_calls.push({ ...second.choices[0].message.tool_calls[0], id: 'tool_2' });
    const baseUrl = await server(t, (req, res, body) => {
      requests++; payloads.push(body); const data = requests === 1 ? batch : answer(protocol, { text: 'Both files created.' });
      res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' });
      res.end(streaming ? wire(protocol, data) : JSON.stringify(data));
    });
    const profile = { name: 'batch', protocol, model: 'batch-model', baseUrl }, session = newSession(profile, cwd);
    const started = [], finished = [];
    await runAgent({ profile, session, prompt: 'Create two independent files', cwd, mode: 'auto-edit', persist: async () => {}, onTool: (_call, batch) => started.push(batch), onResult: (_call, _result, batch) => finished.push(batch) });
    assert.deepEqual(started, [{ id: 'tool_1', index: 0, total: 2 }, { id: 'tool_1', index: 1, total: 2 }]);
    assert.deepEqual(finished, started);
    assert.equal(requests, 2, 'Only one tool-batch request and one final-answer request');
    assert.equal(await readFile(join(cwd, 'first.txt'), 'utf8'), 'first'); assert.equal(await readFile(join(cwd, 'second.txt'), 'utf8'), 'second');
    assert.deepEqual(session.history.map(turn => turn.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
    assert.deepEqual(session.history.filter(turn => turn.role === 'tool').map(turn => turn.callId), ['tool_1', 'tool_2']);
    assert.match(JSON.stringify(payloads[1]), /Wrote first.txt/); assert.match(JSON.stringify(payloads[1]), /Wrote second.txt/);
    assert.match(JSON.stringify(payloads[0]), /include multiple tool calls in the same model response/);
    assert.match(JSON.stringify(payloads[0]), /Batching is an optimization, not a quota/);
    assert.match(JSON.stringify(payloads[0]), /Wait for results before issuing dependent calls/);
    if (protocol === 'messages') assert.equal(payloads[0].tool_choice.disable_parallel_tool_use, false);
    else if (!protocol.startsWith('gemini')) assert.equal(payloads[0].parallel_tool_calls, true);
  });
}
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) test(protocol + ': token-limit response never executes its proposed file write', async t => {
  const cwd = await workspace(t); const profile = { name: 'x', protocol, model: 'x', baseUrl: 'http://fixture' }; const session = newSession(profile, cwd);
  await assert.rejects(runAgent({ profile: { ...profile, maxRetries: 0 }, session, prompt: 'Write', cwd, mode: 'full-access', persist: async () => {}, fetcher: async () => Response.json(answer(protocol, { truncated: true, tool: { name: 'write_file', arguments: { path: 'bad', content: 'bad' } } })) }), /token limit/);
  await assert.rejects(readFile(join(cwd, 'bad')), { code: 'ENOENT' }); assert.equal(session.history.length, 1);
});
test('cancellation after one tool still pairs remaining tool calls with errors', async t => {
  const cwd = await workspace(t); const controller = new AbortController();
  const profile = { name: 'x', protocol: 'responses', model: 'x', baseUrl: 'http://fixture' }; const session = newSession(profile, cwd);
  const data = answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } }); data.output.push({ ...data.output[0], id: 'fc_2', call_id: 'tool_2' });
  await assert.rejects(runAgent({ profile, session, prompt: 'List', cwd, signal: controller.signal, persist: async () => {}, fetcher: async () => Response.json(data), onResult: () => controller.abort(new Error('Cancelled')) }), /Cancelled/);
  assert.equal(session.history.filter(t => t.role === 'tool').length, 2); assert.equal(session.history.at(-1).isError, true);
});
test('interrupted streamed output is persisted before retry and survives export', async t => {
  const cwd = await workspace(t);
  const profile = { name: 'retry', protocol: 'responses', model: 'retry-model', baseUrl: 'http://fixture', maxRetries: 1 };
  const session = newSession(profile, cwd);
  let requests = 0;
  const saves = [];
  const baseUrl = await server(t, (_req, res) => {
    requests++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (requests === 1) {
      res.end(event('response.output_text.delta', { delta: 'Draft before disconnect' }));
      return;
    }
    res.end(wire('responses', answer('responses', { text: 'Completed after retry' })));
  });
  profile.baseUrl = baseUrl;
  await runAgent({
    profile, session, prompt: 'Finish the task', cwd, persist: async value => saves.push(structuredClone(value)),
    fetcher: fetch, waitForRetry: async () => {},
  });
  assert.equal(requests, 2);
  assert.equal(session.history.filter(turn => turn.interruptedResponse).length, 1);
  const interrupted = session.history.find(turn => turn.interruptedResponse);
  assert.equal(interrupted.role, 'user');
  assert.equal(interrupted.interruptedResponse.text, 'Draft before disconnect');
  assert.equal(session.history.at(-1).text, 'Completed after retry');
  assert.ok(saves.some(value => value.history.some(turn => turn.interruptedResponse)));
  assert.match(sessionMarkdown(session), /## Interrupted response saved/);
  assert.match(sessionMarkdown(session), /Draft before disconnect/);
});
