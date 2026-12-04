import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgent } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';
import { workspace, server, answer, wire } from './helpers.mjs';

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
    assert.ok(JSON.stringify(payloads[1]).includes('Wrote result.txt')); assert.ok(JSON.stringify(payloads[1]).includes('tool_1'));
  });
}
test('step limit bounds runaway tool loops and preserves paired results', async t => {
  const cwd = await workspace(t); const profile = { name: 'x', protocol: 'responses', model: 'x', baseUrl: 'http://fixture' }; const session = newSession(profile, cwd);
  await assert.rejects(runAgent({ profile, session, prompt: 'Loop', cwd, maxSteps: 2, persist: async () => {}, fetcher: async () => Response.json(answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } })) }), /2-step limit/);
  assert.deepEqual(session.history.map(t => t.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
});
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) test(protocol + ': token-limit response never executes its proposed file write', async t => {
  const cwd = await workspace(t); const profile = { name: 'x', protocol, model: 'x', baseUrl: 'http://fixture' }; const session = newSession(profile, cwd);
  await assert.rejects(runAgent({ profile, session, prompt: 'Write', cwd, mode: 'full-access', persist: async () => {}, fetcher: async () => Response.json(answer(protocol, { truncated: true, tool: { name: 'write_file', arguments: { path: 'bad', content: 'bad' } } })) }), /token limit/);
  await assert.rejects(readFile(join(cwd, 'bad')), { code: 'ENOENT' }); assert.equal(session.history.length, 1);
});
test('cancellation after one tool still pairs remaining tool calls with errors', async t => {
  const cwd = await workspace(t); const controller = new AbortController();
  const profile = { name: 'x', protocol: 'responses', model: 'x', baseUrl: 'http://fixture' }; const session = newSession(profile, cwd);
  const data = answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } }); data.output.push({ ...data.output[0], id: 'fc_2', call_id: 'tool_2' });
  await assert.rejects(runAgent({ profile, session, prompt: 'List', cwd, signal: controller.signal, persist: async () => {}, fetcher: async () => Response.json(data), onResult: () => controller.abort(new Error('Cancelled')) }), /Cancelled/);
  assert.equal(session.history.filter(t => t.role === 'tool').length, 2); assert.equal(session.history.at(-1).isError, true);
});
