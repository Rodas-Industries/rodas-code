import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, buildRequest, sse, discoverModels, fetchWithRetry } from '../src/providers.mjs';
import { endpoint, headers, validateProfile } from '../src/config.mjs';
import { TOOL_DEFINITIONS } from '../src/tools.mjs';
import { event, answer, wire, server } from './helpers.mjs';

for (const protocol of ['messages', 'responses', 'chat-completions']) {
  for (const streaming of [true, false]) {
    test(`${protocol}: native ${streaming ? 'SSE' : 'JSON'} function calls and text`, async t => {
      const body = answer(protocol, { tool: { name: 'read_file', arguments: { path: 'hello.txt', start_line: 1, end_line: 5 } } });
      let captured;
      const baseUrl = await server(t, (req, res, payload) => { captured = { req, payload }; res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' }); res.end(streaming ? wire(protocol, body) : JSON.stringify(body)); });
      const result = await complete({ waitForRetry: async () => {}, profile: { protocol, baseUrl, model: 'alias' }, history: [{ role: 'user', text: 'Read the file' }], tools: TOOL_DEFINITIONS, system: 'Instructions' });
      assert.deepEqual(result.calls[0], { id: 'tool_1', name: 'read_file', arguments: { path: 'hello.txt', start_line: 1, end_line: 5 } });
      assert.equal(result.usage.output_tokens || result.usage.completion_tokens, 6);
      assert.equal(captured.payload.model, 'alias');
      if (protocol === 'messages') assert.deepEqual(captured.payload.tool_choice, { type: 'auto', disable_parallel_tool_use: false });
      else assert.equal(captured.payload.parallel_tool_calls, true);
      assert.equal(captured.req.url, '/v1/' + (protocol === 'messages' ? 'messages' : protocol === 'responses' ? 'responses' : 'chat/completions'));
      const history = [{ role: 'user', text: 'Read' }, { role: 'assistant', native: result.native }, { role: 'tool', callId: 'tool_1', text: 'File contents' }];
      const request = buildRequest({ protocol, model: 'alias' }, history, TOOL_DEFINITIONS, 'Instructions').body;
      if (protocol === 'messages') { assert.equal(request.messages[2].content[0].tool_use_id, 'tool_1'); assert.equal(request.tools[0].input_schema.type, 'object'); }
      if (protocol === 'responses') { assert.equal(request.input[2].call_id, 'tool_1'); assert.equal(request.store, false); assert.equal(request.tools[0].type, 'function'); }
      if (protocol === 'chat-completions') { assert.equal(request.messages[3].tool_call_id, 'tool_1'); assert.ok(request.tools.some(tool => tool.function.name === 'list_files')); assert.ok(request.tools.some(tool => tool.function.name === 'web_search')); }
    });
  }
  test(`${protocol}: truncated stream is rejected`, async () => {
    const fetcher = async () => new Response(protocol === 'messages' ? event('message_start', { message: {} }) : protocol === 'responses' ? event('response.created', { response: {} }) : 'data: {"choices":[]}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol, baseUrl: 'http://test/v1', model: 'x' }, history: [], system: '', fetcher }), /before completion/);
  });
}

test('tool-free requests omit batching controls and preserve automatic text generation', () => {
  for (const protocol of ['responses', 'messages', 'chat-completions']) {
    const request = buildRequest({ protocol, model: 'plain' }, [{ role: 'user', text: 'Hello' }], [], 'System').body;
    assert.equal(request.parallel_tool_calls, undefined); assert.equal(request.tool_choice, undefined);
  }
});
test('SSE survives fragmented UTF-8, CRLF, keepalives and multiline data', async () => {
  const bytes = new TextEncoder().encode(': ping\r\nevent: message\r\ndata: {"text":\r\ndata: "héllo 🐈"}\r\n\r\n');
  const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  const events = []; for await (const e of sse(body)) events.push(e);
  assert.equal(events.length, 1); assert.equal(JSON.parse(events[0].data).text, 'héllo 🐈'); assert.equal(events[0].event, 'message');
});
test('Responses preserves encrypted reasoning and native tool history', () => {
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
  const request = buildRequest({ protocol: 'responses', model: 'model', reasoning: 'high' }, [{ role: 'assistant', native: [reasoning] }], [], 'system').body;
  assert.deepEqual(request.input, [reasoning]); assert.equal(request.reasoning.effort, 'high'); assert.ok(request.include.includes('reasoning.encrypted_content'));
});
test('Responses retries the Router include rejection once and remembers compatibility per model', async () => {
  const seen = [], diagnostics = [];
  const fetcher = async (url, options) => {
    const body = JSON.parse(options.body); seen.push({ url, body });
    if (body.model === 'translated' && body.include) return Response.json({ error: { message: 'Responses field include requires a native Responses provider' } }, { status: 422 });
    return Response.json(answer('responses'));
  };
  const profile = { protocol: 'responses', baseUrl: 'https://router.test/v1', model: 'translated' };
  const history = [{ role: 'user', text: 'Hello' }];
  await complete({ profile, history, system: 'Instructions', fetcher, onDiagnostics: item => diagnostics.push(item) });
  assert.equal(seen.length, 2); assert.deepEqual(seen[0].body.include, ['reasoning.encrypted_content']); assert.equal(seen[1].body.include, undefined);
  assert.deepEqual(seen[1].body.input, seen[0].body.input); assert.equal(seen[1].body.instructions, 'Instructions');
  assert.equal(diagnostics.find(item => item.compatibility)?.compatibility, 'responses.include');
  await complete({ profile, history, system: '', fetcher }); assert.equal(seen.length, 3); assert.equal(seen[2].body.include, undefined);
  await complete({ waitForRetry: async () => {}, profile: { ...profile, model: 'native' }, history, system: '', fetcher }); assert.ok(seen[3].body.include);
  await complete({ waitForRetry: async () => {}, profile: { ...profile, baseUrl: 'https://other.test/v1' }, history, system: '', fetcher }); assert.ok(seen[4].body.include);
});
test('Responses compatibility does not retry other validation errors or forced native requests', async () => {
  for (const [message, profile] of [
    ['Responses field reasoning requires a native Responses provider', {}],
    ['Responses field include requires a native Responses provider', { responsesInclude: true }],
  ]) {
    let calls = 0;
    await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'x', ...profile }, history: [], system: '', fetcher: async () => { calls++; return Response.json({ error: { message } }, { status: 422 }); } }), /422/);
    assert.equal(calls, 1);
  }
});
test('Responses compatibility never removes encrypted history or retries an accepted stream', async () => {
  const history = [{ role: 'assistant', native: [{ type: 'reasoning', encrypted_content: 'opaque', summary: [] }] }];
  let calls = 0;
  const fetcher = async (url, options) => {
    const body = JSON.parse(options.body); calls++;
    assert.deepEqual(body.input, history[0].native);
    if (calls === 1) return Response.json({ error: { message: 'Responses field include requires a native Responses provider' } }, { status: 422 });
    return new Response(event('response.created', { response: {} }), { headers: { 'content-type': 'text/event-stream' } });
  };
  await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'x' }, history, system: '', fetcher }), /before completion/);
  assert.equal(calls, 2);
});
test('Messages preserves signed thinking and batches multiple tool results', () => {
  const thinking = [{ type: 'thinking', thinking: 'reason', signature: 'sig' }];
  const request = buildRequest({ protocol: 'messages', model: 'x' }, [{ role: 'assistant', native: thinking }, { role: 'tool', callId: 'a', text: '1' }, { role: 'tool', callId: 'b', text: 'denied', isError: true }], [], 'sys').body;
  assert.deepEqual(request.messages[0].content, thinking); assert.equal(request.messages[1].content.length, 2); assert.equal(request.messages[1].content[1].is_error, true);
});
test('bad tool JSON is rejected before a tool can run', async () => {
  const data = answer('responses', { tool: { name: 'write_file', arguments: {} } }); data.output[0].arguments = '{bad';
  await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol: 'responses', baseUrl: 'http://test', model: 'x' }, history: [], system: '', fetcher: async () => Response.json(data) }), /invalid JSON/);
});
test('API failures include router request IDs without credentials', async () => {
  await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol: 'responses', baseUrl: 'http://test', model: 'x' }, history: [], system: '', fetcher: async () => Response.json({ error: { message: 'Access denied' } }, { status: 403, headers: { 'x-rodas-request-id': 'req_123' } }) }), /HTTP 403: Access denied.*req_123/);
});
test('retryable HTTP failure retries before streaming; auth failure retries too', async () => {
  let attempts = 0; const retries = [];
  const result = await fetchWithRetry('http://test', {}, async () => ++attempts < 3 ? new Response('busy', { status: 429, headers: { 'retry-after': '0' } }) : Response.json({ ok: true }), retry => retries.push(retry), [], 5, async () => {});
  assert.equal((await result.json()).ok, true); assert.equal(attempts, 3); assert.equal(retries.length, 2);
  attempts = 0; await assert.rejects(fetchWithRetry('http://test', {}, async () => { attempts++; return new Response('denied', { status: 401, headers: { 'retry-after': '0' } }); }, undefined, [], 5, async () => {}), /401/); assert.equal(attempts, 6);
});

test('default retry budget survives five temporary failures and reports the total', async () => {
  let attempts = 0; const retries = [];
  const result = await fetchWithRetry('http://test', {}, async () => ++attempts <= 5 ? new Response('overloaded', { status: 529, headers: { 'retry-after': '0' } }) : Response.json({ ok: true }), retry => retries.push(retry), [], 5, async () => {});
  assert.equal((await result.json()).ok, true); assert.equal(attempts, 6);
  assert.deepEqual(retries.map(item => [item.attempt, item.maxRetries]), [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
});

for (const maxRetries of [0, 1, 7, 20]) {
  test('configurable retry budget is bounded at ' + maxRetries, async () => {
    let attempts = 0;
    await assert.rejects(fetchWithRetry('http://test', {}, async () => { attempts++; return new Response('busy', { status: 503, headers: { 'retry-after': '0' } }); }, undefined, [], maxRetries, async () => {}), /HTTP 503/);
    assert.equal(attempts, maxRetries + 1);
  });
}

test('profile retry configuration reaches the native request and all HTTP failures repeat within the configured budget', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    let attempts = 0;
    await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'x', maxRetries: 2 }, history: [], system: '', fetcher: async () => { attempts++; return new Response('permanent', { status, headers: { 'retry-after': '0' } }); } }), new RegExp('HTTP ' + status));
    assert.equal(attempts, 3);
  }
  let attempts = 0;
  await assert.rejects(complete({ waitForRetry: async (ms, value, options) => options.signal?.throwIfAborted(), profile: { maxRetries: 0, protocol: 'responses', baseUrl: 'http://fixture/v1', model: 'x', maxRetries: 1 }, history: [], system: '', fetcher: async () => { attempts++; return new Response('busy', { status: 429, headers: { 'retry-after': '0' } }); } }), /HTTP 429/);
  assert.equal(attempts, 2);
});

test('retry waits obey cancellation and invalid budgets never issue a request', async () => {
  const controller = new AbortController(); let attempts = 0;
  await assert.rejects(fetchWithRetry('http://test', { signal: controller.signal }, async () => { attempts++; return new Response('busy', { status: 503 }); }, () => controller.abort(new Error('Stopped'))), /Stopped|abort/i);
  assert.equal(attempts, 1);
  for (const value of [-1, 21, 1.5, '5', NaN]) await assert.rejects(fetchWithRetry('http://test', {}, async () => assert.fail('Invalid configuration reached network'), undefined, [], value), /maxRetries/);
});
test('model catalog discovery uses configured base path and key header', async t => {
  const baseUrl = await server(t, (req, res) => { assert.equal(req.url, '/gateway/v2/models'); assert.equal(req.headers['anthropic-version'], '2023-06-01'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'z' }, { id: 'a', display_name: 'A' }] })); });
  const models = await discoverModels({ baseUrl: baseUrl + '/gateway/v2', protocol: 'messages' }); assert.deepEqual(models.map(model => model.id), ['a', 'z']);
});
test('base URLs support origins, versioned/custom paths and full endpoint URLs', () => {
  for (const [base, expected] of [['https://test', 'https://test/v1/responses'], ['https://test/v1/', 'https://test/v1/responses'], ['https://test/gateway/v2', 'https://test/gateway/v2/responses'], ['https://test/v1/messages', 'https://test/v1/responses']]) assert.equal(endpoint(base, 'responses'), expected);
  assert.throws(() => validateProfile({ protocol: 'responses', baseUrl: 'https://secret@test' }), /credentials/);
});
test('Messages model discovery follows pagination and deduplicates IDs', async () => {
  let count = 0;
  const models = await discoverModels({ protocol: 'messages', baseUrl: 'http://fixture/v1' }, { fetcher: async url => {
    count++; if (count === 1) return Response.json({ data: [{ id: 'a' }], has_more: true, last_id: 'a' });
    assert.equal(new URL(url).searchParams.get('after_id'), 'a'); return Response.json({ data: [{ id: 'a' }, { id: 'b' }], has_more: false });
  } });
  assert.deepEqual(models.map(model => model.id), ['a', 'b']); assert.equal(count, 2);
});
