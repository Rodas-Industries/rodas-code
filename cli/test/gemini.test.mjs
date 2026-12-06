import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, buildRequest, discoverModels, normalize } from '../src/providers.mjs';
import { geminiEndpoint } from '../src/gemini.mjs';
import { headers, PRESETS, defaults, resolveProfile, upsertKey, validateProfile, runtimeCredentials, withRuntimeCredentials } from '../src/config.mjs';
import { tokenUsage } from '../src/context.mjs';
import { callsForTurn } from '../src/recovery.mjs';
import { TOOL_DEFINITIONS } from '../src/tools.mjs';
import { answer, wire, event, server } from './helpers.mjs';

const profileFor = protocol => ({ name: 'gemini', protocol, model: 'gemini-fixture', baseUrl: 'https://fixture.invalid/v1beta', authMode: 'none' });
const protocols = ['gemini', 'gemini-interactions'];

for (const protocol of protocols) for (const streaming of [false, true]) test(protocol + ': native ' + (streaming ? 'SSE' : 'JSON') + ' authentication, routing, tool schema and result pairing', async t => {
  const native = answer(protocol, { tool: { name: 'read_file', arguments: { path: 'example.txt' } } }); let captured;
  const baseUrl = await server(t, (req, res, payload) => {
    captured = { req, payload }; res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' }); res.end(streaming ? wire(protocol, native) : JSON.stringify(native));
  });
  const profile = { ...profileFor(protocol), baseUrl: baseUrl + '/v1beta', headers: { 'X-Goog-Api-Key': 'fixture-secret' }, maxTokens: 1000, reasoning: 'low' };
  const result = await complete({ profile, history: [{ role: 'user', text: 'Read the file' }], tools: TOOL_DEFINITIONS, system: 'Workspace instructions' });
  assert.equal(captured.req.headers['x-goog-api-key'], 'fixture-secret'); assert.equal(captured.req.headers.authorization, undefined);
  assert.deepEqual(result.calls, [{ id: 'tool_1', name: 'read_file', arguments: { path: 'example.txt' } }]); assert.deepEqual(tokenUsage(result.usage, protocol), { input: 12, output: 6 });
  const history = [{ role: 'user', text: 'Read' }, { role: 'assistant', native: result.native }, { role: 'tool', callId: 'tool_1', name: 'read_file', text: 'File contents', isError: true }];
  const request = buildRequest(profile, history, TOOL_DEFINITIONS, 'Instructions').body;
  if (protocol === 'gemini') {
    assert.equal(captured.req.url, '/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse'); assert.equal(captured.payload.model, undefined);
    assert.equal(request.systemInstruction.parts[0].text, 'Instructions'); assert.equal(request.generationConfig.maxOutputTokens, 1000); assert.equal(request.generationConfig.thinkingConfig.thinkingLevel, 'low');
    assert.deepEqual(request.tools[0].functionDeclarations[0].parametersJsonSchema, TOOL_DEFINITIONS[0].parameters);
    assert.deepEqual(request.contents[1], result.native); assert.deepEqual(request.contents[2].parts[0], { functionResponse: { name: 'read_file', id: 'tool_1', response: { error: 'File contents' } } });
  } else {
    assert.equal(captured.req.url, '/v1beta/interactions'); assert.equal(captured.req.headers['api-revision'], '2026-05-20'); assert.equal(captured.payload.model, 'gemini-fixture'); assert.equal(request.store, false); assert.equal(request.previous_interaction_id, undefined);
    assert.equal(request.system_instruction, 'Instructions'); assert.equal(request.generation_config.max_output_tokens, 1000); assert.equal(request.generation_config.thinking_level, 'low'); assert.equal(request.tools[0].type, 'function');
    assert.equal(request.input[1].signature, 'fixture-signature'); assert.deepEqual(request.input.at(-1), { type: 'function_result', call_id: 'tool_1', name: 'read_file', result: [{ type: 'text', text: 'File contents' }], is_error: true });
  }
});

test('Gemini auth uses the selected key, removes stale headers and supports the setup preset', () => {
  assert.equal(PRESETS.gemini.protocol, 'gemini-interactions'); assert.equal(PRESETS.gemini.apiKeyEnv, 'GEMINI_API_KEY');
  for (const protocol of protocols) {
    const result = headers({ protocol, headers: { Authorization: 'stale', 'X-Api-Key': 'stale', 'X-Goog-Api-Key': 'stale', 'x-custom': 'retained' } }, 'selected');
    assert.equal(result['x-goog-api-key'], 'selected'); assert.equal(result['x-custom'], 'retained'); assert.ok(!Object.keys(result).some(key => /^(authorization|x-api-key)$/i.test(key)));
    const config = defaults(); config.profiles.gemini = { ...PRESETS.gemini, protocol, model: 'fixture' }; config.activeProfile = 'gemini'; upsertKey(config, 'gemini', 'primary', 'fixture-one'); upsertKey(config, 'gemini', 'backup', 'fixture-two');
    const profile = resolveProfile(config, { key: 'backup' }), wireProfile = JSON.parse(JSON.stringify(profile));
    const revived = withRuntimeCredentials(wireProfile, runtimeCredentials(profile));
    assert.equal(headers(revived)['x-goog-api-key'], 'fixture-two'); assert.ok(!JSON.stringify(revived).includes('fixture-two')); assert.equal(runtimeCredentials(revived).length, 1);
    assert.throws(() => withRuntimeCredentials(profile, [{ name: 'invalid' }]), /Invalid runtime credentials/);
  }
});
for (const protocol of protocols) test(protocol + ': saved keys fail over before generation and never after an accepted stream', async () => {
  const config = defaults(); config.profiles.gemini = { ...PRESETS.gemini, protocol, model: 'fixture' }; config.activeProfile = 'gemini'; upsertKey(config, 'gemini', 'primary', 'fixture-one'); upsertKey(config, 'gemini', 'backup', 'fixture-two');
  const profile = resolveProfile(config), keys = [];
  const result = await complete({ profile, history: [], system: '', fetcher: async (_, options) => { keys.push(options.headers['x-goog-api-key']); return keys.length === 1 ? Response.json({ error: { message: 'Expired key' } }, { status: 401 }) : Response.json(answer(protocol)); } });
  assert.equal(result.text, 'Done ✓'); assert.deepEqual(keys, ['fixture-one', 'fixture-two']);
  let calls = 0;
  await assert.rejects(complete({ profile: { ...profile, maxRetries: 0 }, history: [], system: '', fetcher: async () => { calls++; return new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } }); } }), /before completion/); assert.equal(calls, 1);
});
test('Gemini endpoints preserve custom paths and encode model IDs without injecting URL queries', () => {
  for (const base of ['https://fixture.invalid', 'https://fixture.invalid/v1beta/', 'https://fixture.invalid/v1beta/models', 'https://fixture.invalid/v1beta/interactions', 'https://fixture.invalid/v1beta/models/previous:generateContent', 'https://fixture.invalid/v1beta/models/previous:streamGenerateContent']) assert.equal(geminiEndpoint(base, 'models'), 'https://fixture.invalid/v1beta/models');
  assert.equal(geminiEndpoint('https://fixture.invalid/gateway/google/v2', 'interactions'), 'https://fixture.invalid/gateway/google/v2/interactions');
  assert.equal(buildRequest({ protocol: 'gemini', model: 'models/name/with?query' }, [], [], '').route, 'models/name%2Fwith%3Fquery:streamGenerateContent');
});
for (const protocol of protocols) test(protocol + ': discovery paginates, normalizes model resources and omits embedding-only models', async () => {
  let requests = 0;
  const models = await discoverModels(profileFor(protocol), { fetcher: async url => {
    assert.equal(new URL(url).pathname, '/v1beta/models');
    if (++requests === 1) return Response.json({ models: [{ name: 'models/gemini-one', displayName: 'Gemini One', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 100000 }, { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'next' });
    assert.equal(new URL(url).searchParams.get('pageToken'), 'next'); return Response.json({ models: [{ name: 'models/gemini-one' }, { name: 'models/gemini-two', supportedGenerationMethods: ['generateContent'] }] });
  } });
  assert.deepEqual(models.map(model => model.id), ['gemini-one', 'gemini-two']); assert.equal(requests, 2);
  await assert.rejects(discoverModels(profileFor(protocol), { fetcher: async () => Response.json({ models: [], nextPageToken: 'repeat' }) }), /pagination cursor/);
});
test('generateContent preserves signed thoughts, parallel calls and unnamed-ID tool pairing', () => {
  const native = { role: 'model', parts: [{ thought: true, text: 'private thought', thoughtSignature: 'signed-thought' }, { functionCall: { name: 'read_file', args: { path: 'a' } }, thoughtSignature: 'signed-call' }, { functionCall: { name: 'read_file', args: { path: 'b' } } }] };
  const parsed = normalize('gemini', { candidates: [{ content: native, finishReason: 'STOP' }] }); assert.equal(parsed.text, ''); assert.equal(new Set(parsed.calls.map(call => call.id)).size, 2);
  assert.deepEqual(callsForTurn('gemini', { native }), parsed.calls);
  const history = [{ role: 'user', text: 'Read both' }, { role: 'assistant', native }, ...parsed.calls.map((call, index) => ({ role: 'tool', callId: call.id, text: 'File ' + index }))];
  const body = buildRequest(profileFor('gemini'), history, [], '').body; assert.deepEqual(body.contents[1], native); assert.equal(body.contents[2].parts.length, 2);
  assert.ok(body.contents[2].parts.every(part => part.functionResponse.name === 'read_file' && !part.functionResponse.id));
});
test('generateContent streaming retains signature-only parts and trailing usage without displaying thoughts', async () => {
  const chunks = [
    { candidates: [{ content: { parts: [{ thought: true, text: 'hidden' }] } }] },
    { candidates: [{ content: { parts: [{ text: 'Hello 🐈' }] } }] },
    { candidates: [{ content: { parts: [{ text: '', thoughtSignature: 'last-signature' }] }, finishReason: 'STOP' }] },
    { usageMetadata: { promptTokenCount: 30, cachedContentTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 } },
  ]; let displayed = '';
  const result = await complete({ profile: profileFor('gemini'), history: [], system: '', onText: text => { displayed += text; }, fetcher: async () => new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } }) });
  assert.equal(displayed, 'Hello 🐈'); assert.equal(result.text, displayed); assert.equal(result.native.parts.at(-1).thoughtSignature, 'last-signature'); assert.deepEqual(tokenUsage(result.usage, 'gemini'), { input: 30, output: 12 });
});
test('Interactions streaming assembles signed thoughts and parallel function arguments by step index', async () => {
  const records = [
    ['step.start', { index: 0, step: { type: 'thought' } }], ['step.delta', { index: 0, delta: { type: 'thought_signature', signature: 'opaque' } }], ['step.stop', { index: 0 }],
    ['step.start', { index: 1, step: { type: 'function_call', id: 'a', name: 'read_file', arguments: {} } }],
    ['step.start', { index: 2, step: { type: 'function_call', id: 'b', name: 'read_file', arguments: {} } }],
    ['step.delta', { index: 2, delta: { type: 'arguments_delta', arguments: '{"path":"b"}' } }],
    ['step.delta', { index: 1, delta: { type: 'arguments_delta', arguments: '{"path":' } }], ['step.delta', { index: 1, delta: { type: 'arguments_delta', arguments: '"a"}' } }],
    ['step.stop', { index: 2 }], ['step.stop', { index: 1 }], ['interaction.completed', { interaction: { status: 'requires_action', usage: { total_input_tokens: 10, total_output_tokens: 3, total_thought_tokens: 4 } } }],
  ];
  const body = records.map(([type, data]) => event(type, { ...data, event_type: type })).join('');
  const result = await complete({ profile: profileFor('gemini-interactions'), history: [], system: '', fetcher: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }) });
  assert.equal(result.native[0].signature, 'opaque'); assert.deepEqual(result.calls.map(call => [call.id, call.arguments.path]), [['a', 'a'], ['b', 'b']]); assert.deepEqual(tokenUsage(result.usage, 'gemini-interactions'), { input: 10, output: 7 });
});
for (const protocol of protocols) test(protocol + ': incomplete and blocked generations never become executable tool calls', async () => {
  await assert.rejects(complete({ profile: { ...profileFor(protocol), maxRetries: 0 }, history: [], system: '', fetcher: async () => Response.json(answer(protocol, { truncated: true, tool: { name: 'write_file', arguments: { path: 'bad', content: 'bad' } } })) }), /token limit/);
  const blocked = protocol === 'gemini' ? { promptFeedback: { blockReason: 'SAFETY' } } : { status: 'failed', error: { message: 'blocked' }, steps: [] };
  await assert.rejects(complete({ profile: { ...profileFor(protocol), maxRetries: 0 }, history: [], system: '', fetcher: async () => Response.json(blocked) }), /blocked|failed/);
  const malformed = answer(protocol, { tool: { name: 'write_file', arguments: [] } });
  await assert.rejects(complete({ profile: { ...profileFor(protocol), maxRetries: 0 }, history: [], system: '', fetcher: async () => Response.json(malformed) }), /invalid JSON/);
  await assert.rejects(complete({ profile: { ...profileFor(protocol), maxRetries: 0 }, history: [], system: '', fetcher: async () => new Response('data: {bad}\n\n', { headers: { 'content-type': 'text/event-stream' } }) }), /malformed streaming JSON/);
});
test('Gemini thinking controls use native fields and include thinking in token totals', () => {
  const build = extra => buildRequest({ ...profileFor('gemini'), ...extra }, [], [], '').body.generationConfig;
  assert.equal(build({ model: 'gemini-2.5-flash', reasoning: 'low' }).thinkingConfig.thinkingBudget, 1024);
  assert.equal(build({ thinkingBudget: -1 }).thinkingConfig.thinkingBudget, -1);
  assert.equal(build({ thinkingBudget: 0, reasoning: 'high' }).thinkingConfig.thinkingBudget, 0);
  assert.throws(() => validateProfile({ ...profileFor('gemini'), thinkingBudget: -2 }), /thinkingBudget/);
  assert.throws(() => validateProfile({ ...profileFor('gemini-interactions'), thinkingBudget: 100 }), /generateContent/);
  assert.deepEqual(tokenUsage({ total_input_tokens: 8, total_cached_tokens: 5, total_output_tokens: 2, total_thought_tokens: 7 }, 'gemini-interactions'), { input: 8, output: 9 });
});
