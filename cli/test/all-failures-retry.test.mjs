import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, retryDelay } from '../src/providers.mjs';
import { answer, event } from './helpers.mjs';
test('Retry-After only overrides backoff when it exceeds one second', () => {
  for (const value of [null, '', '0', '0.5', '1', '-1', 'bad']) assert.equal(retryDelay(value, 3), 8000);
  assert.equal(retryDelay('1.1', 3), 1100);
  assert.equal(retryDelay('2', 3), 2000);
  assert.equal(retryDelay('120', 3), 30000);
  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.equal(retryDelay('Sun, 06 Dec 2026 12:00:01 GMT', 3, now), 8000);
  assert.equal(retryDelay('Sun, 06 Dec 2026 12:00:03 GMT', 3, now), 3000);
});
for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(protocol + ': every HTTP failure retries, including authentication and validation errors', async () => {
    for (const status of [400, 401, 403, 404, 422, 429, 500, 501, 503]) {
      let calls = 0; const retries = [];
      const result = await complete({ waitForRetry: async () => {}, profile: { protocol, baseUrl: 'http://fixture/v1', model: 'fixture', maxRetries: 1 }, history: [], system: '', fetcher: async () => ++calls === 1 ? new Response('failed', { status, headers: { 'retry-after': '0' } }) : Response.json(answer(protocol)), onDiagnostics: diagnostic => { if (diagnostic.retry) retries.push(diagnostic); } });
      assert.equal(calls, 2); assert.equal(result.text, 'Done ✓'); assert.equal(retries[0].retry.status, status);
    }
  });
}
test('interrupted streams reset partial output and retry the same request without changing history', async () => {
  let calls = 0; let text = ''; const history = [{ role: 'user', text: 'Hello' }]; const before = JSON.stringify(history);
  const result = await complete({ waitForRetry: async () => {}, profile: { protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'fixture', maxRetries: 1 }, history, system: '', onText: delta => { text += delta; }, onDiagnostics: diagnostic => { if (diagnostic.resetOutput) text = ''; }, fetcher: async () => ++calls === 1 ? new Response(event('response.output_text.delta', { delta: 'Partial failed text' }), { headers: { 'content-type': 'text/event-stream' } }) : Response.json(answer('responses', { text: 'Complete answer' })) });
  assert.equal(calls, 2); assert.equal(text, 'Complete answer'); assert.equal(result.text, text); assert.equal(JSON.stringify(history), before);
});
test('malformed successful responses retry; cancellation stops the wait immediately', async () => {
  let calls = 0;
  const result = await complete({ waitForRetry: async () => {}, profile: { protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'fixture', maxRetries: 1 }, history: [], system: '', fetcher: async () => ++calls === 1 ? new Response('{bad', { headers: { 'content-type': 'application/json' } }) : Response.json(answer('responses')) });
  assert.equal(result.text, 'Done ✓'); assert.equal(calls, 2);
  const controller = new AbortController(); calls = 0;
  await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'fixture' }, history: [], system: '', signal: controller.signal, onDiagnostics: diagnostic => { if (diagnostic.retry) controller.abort(new Error('Stopped')); }, fetcher: async () => { calls++; return new Response('failed', { status: 400 }); } }), /Stopped|abort/i);
  assert.equal(calls, 1);
});
