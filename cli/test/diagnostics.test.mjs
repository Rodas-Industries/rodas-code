import test from 'node:test';
import assert from 'node:assert/strict';
import { recordDiagnostic, diagnosticSummary } from '../src/diagnostics.mjs';
import { complete } from '../src/providers.mjs';
import { event } from './helpers.mjs';

test('Responses retains completed streamed text and calls when the terminal output list is empty', async () => {
  const message = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Read the file.' }] };
  const call = { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: JSON.stringify({ path: 'cats.txt' }) };
  const stream = event('response.output_item.done', { output_index: 1, item: call })
    + event('response.output_item.done', { output_index: 0, item: message })
    + event('response.completed', { response: { status: 'completed', output: [] } });
  const result = await complete({
    profile: { protocol: 'responses', model: 'fixture', baseUrl: 'https://fixture.invalid/v1', maxRetries: 0 },
    history: [], system: '', fetcher: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
  });
  assert.equal(result.text, 'Read the file.');
  assert.equal(result.calls[0].name, 'read_file');
  assert.deepEqual(result.native, [message, call]);
});

test('empty HTTP 200 responses retain response shape, retries, and errors in bounded history', async () => {
  const session = {};
  let requests = 0;
  await assert.rejects(complete({
    profile: { protocol: 'responses', model: 'fixture', baseUrl: 'https://fixture.invalid/v1', maxRetries: 1 },
    history: [], system: '', waitForRetry: async () => {},
    onDiagnostics: item => recordDiagnostic(session, item),
    fetcher: async () => { requests++; return Response.json({ status: 'completed', output: [], usage: { input_tokens: 42, output_tokens: 0 } }); },
  }), /no text or tool calls/);
  assert.equal(requests, 2);
  assert.equal(session.diagnostics.response.status, 200);
  assert.equal(session.diagnostics.responseShape.textChars, 0);
  assert.equal(session.diagnostics.responseShape.usage.input_tokens, 42);
  assert.ok(session.requestLog.some(item => item.retry));
  assert.match(diagnosticSummary(session), /HTTP: 200/);
  for (let index = 0; index < 250; index++) recordDiagnostic(session, { requestId: String(index) });
  assert.equal(session.requestLog.length, 200);
});
