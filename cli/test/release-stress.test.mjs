import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { complete, buildRequest } from '../src/providers.mjs';
import { contextInfo } from '../src/context.mjs';
import { newSession } from '../src/session.mjs';
import { BackgroundTasks } from '../src/background.mjs';
import { runAgent } from '../src/agent.mjs';
import { answer, event, workspace } from './helpers.mjs';

test('large transcripts and 256 external tool schemas remain measurable without dropping turns', t => {
  const profile = { protocol: 'responses', model: 'fixture', baseUrl: 'http://fixture', contextWindow: 10000000 };
  const history = Array.from({ length: 10000 }, (_, index) => ({ role: 'user', text: 'Message ' + index + ': ' + 'content '.repeat(20) }));
  const tools = Array.from({ length: 256 }, (_, index) => ({ name: 'external_' + index, description: 'External tool', parameters: { type: 'object', properties: {} } }));
  const started = performance.now();
  const request = buildRequest(profile, history, tools, 'System');
  const info = contextInfo({ profile, session: { history }, tools, system: 'System' });
  assert.equal(request.body.input.length, 10000);
  assert.equal(request.body.tools.length, 256);
  assert.ok(info.used > 0);
  t.diagnostic('10k turns + 256 tools: ' + Math.round(performance.now() - started) + ' ms');
});

test('32-call batch returns all paired results before the next provider request', async t => {
  const cwd = await workspace(t);
  const profile = { name: 'stress', protocol: 'responses', model: 'fixture', baseUrl: 'http://fixture', maxRetries: 0 };
  const session = newSession(profile, cwd);
  let requests = 0;
  await runAgent({ profile, session, cwd, prompt: 'Inspect independently', mode: 'read-only', hooks: [], persist: async () => {}, fetcher: async (_url, options) => {
    requests++;
    if (requests === 1) return Response.json({ status: 'completed', output: Array.from({ length: 32 }, (_, index) => ({ type: 'function_call', call_id: 'batch_' + index, name: 'list_files', arguments: JSON.stringify({ path: '.', recursive: false }) })) });
    const body = JSON.parse(options.body);
    assert.equal(body.input.filter(item => item.type === 'function_call_output').length, 32);
    return Response.json(answer('responses'));
  } });
  assert.equal(requests, 2);
  assert.equal(session.history.filter(item => item.role === 'tool').length, 32);
});

test('large streamed response remains complete across fragmented events', async () => {
  const text = 'Large response with Unicode 猫\n'.repeat(10000);
  const result = await complete({ profile: { protocol: 'responses', model: 'fixture', baseUrl: 'http://fixture', maxRetries: 0 }, history: [], system: '', fetcher: async () => new Response(event('response.output_text.delta', { delta: text }) + event('response.completed', { response: answer('responses', { text }) }), { headers: { 'content-type': 'text/event-stream' } }) });
  assert.equal(result.text, text);
});

test('64 completed background jobs deliver once and refuse unbounded task creation', async () => {
  const background = new BackgroundTasks();
  for (let index = 0; index < 64; index++) {
    background.start('read_file', async () => ({ text: 'Result ' + index }));
    await Promise.all(background.pending.map(task => task.done));
  }
  assert.equal(background.takeReports().length, 64);
  assert.equal(background.takeReports().length, 0);
  assert.throws(() => background.start('read_file', async () => ({ text: 'overflow' })), /limit/);
  await background.close();
});
