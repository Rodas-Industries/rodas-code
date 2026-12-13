import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, buildRequest } from '../src/providers.mjs';
import { reasoningText } from '../src/reasoning.mjs';
import { event, chatEvent, answer, wire } from './helpers.mjs';

const thought = 'Inspect the code.';
const text = 'Done';
const secret = 'opaque-signature-not-display-text';
function fixture(protocol) {
  const data = answer(protocol, { text });
  if (protocol === 'messages') {
    data.content.unshift({ type: 'thinking', thinking: thought, signature: secret });
    return { data, stream: event('message_start', { message: { usage: data.usage } }) + event('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: 'Inspect ', signature: '' } }) + event('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'the code.' } }) + event('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: secret } }) + event('content_block_start', { index: 1, content_block: { type: 'text', text } }) + event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: data.usage }) + event('message_stop') };
  }
  if (protocol === 'responses') {
    data.output.unshift({ type: 'reasoning', summary: [{ type: 'summary_text', text: thought }], encrypted_content: secret });
    return { data, stream: event('response.output_item.added', { item: { type: 'reasoning' } }) + event('response.reasoning_summary_text.delta', { delta: 'Inspect ' }) + event('response.reasoning_summary_text.delta', { delta: 'the code.' }) + event('response.output_text.delta', { delta: text }) + event('response.completed', { response: data }) };
  }
  if (protocol === 'chat-completions') {
    data.choices[0].message.reasoning_content = thought;
    return { data, stream: chatEvent({ choices: [{ index: 0, delta: { reasoning_content: 'Inspect ' } }] }) + chatEvent({ choices: [{ index: 0, delta: { reasoning_content: 'the code.' } }] }) + chatEvent({ choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n' };
  }
  if (protocol === 'gemini') {
    data.candidates[0].content.parts.unshift({ thought: true, text: thought, thoughtSignature: secret });
    return { data, stream: chatEvent({ candidates: [{ content: { parts: [{ thought: true, text: 'Inspect ' }] } }] }) + chatEvent({ candidates: [{ content: { parts: [{ thought: true, text: 'the code.', thoughtSignature: secret }] } }] }) + chatEvent({ ...data, candidates: [{ ...data.candidates[0], content: { role: 'model', parts: [{ text }] } }] }) };
  }
  data.steps.unshift({ type: 'thought', summary: [{ type: 'text', text: thought }], signature: secret });
  return { data, stream: event('step.start', { event_type: 'step.start', index: 0, step: { type: 'thought' } }) + event('step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'Inspect ' } } }) + event('step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'the code.' } } }) + event('step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: secret } }) + event('step.stop', { event_type: 'step.stop', index: 0 }) + event('step.start', { event_type: 'step.start', index: 1, step: { type: 'model_output', content: [] } }) + event('step.delta', { event_type: 'step.delta', index: 1, delta: { type: 'text', text } }) + event('step.stop', { event_type: 'step.stop', index: 1 }) + event('interaction.completed', { event_type: 'interaction.completed', interaction: { status: 'completed' } }) };
}

for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  for (const streaming of [true, false]) test(protocol + ': ' + (streaming ? 'streaming' : 'JSON') + ' thinking is separate from answer text and preserves native history', async () => {
    const { data, stream } = fixture(protocol), thoughts = [], output = [], phases = [];
    const result = await complete({ profile: { protocol, baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, history: [], system: '', onThinking: text => thoughts.push(text), onText: text => output.push(text), onActivity: phase => phases.push(phase), fetcher: async () => new Response(streaming ? stream : JSON.stringify(data), { headers: { 'content-type': streaming ? 'text/event-stream' : 'application/json' } }) });
    assert.equal(thoughts.join(''), thought); assert.equal(output.join(''), text); assert.equal(result.text, text);
    assert.equal(reasoningText(result.native), thought);
    assert.deepEqual(phases, ['Waiting for provider', 'Thinking', 'Writing response']);
    assert.ok(!thoughts.join('').includes(secret));
    if (protocol !== 'chat-completions') assert.ok(JSON.stringify(result.native).includes(secret));
  });
  test(protocol + ': streamed function arguments update activity before tool execution', async () => {
    const phases = [], data = answer(protocol, { tool: { name: 'read_file', arguments: { path: 'file.txt' } } });
    const stream = (protocol === 'responses' ? event('response.output_item.added', { item: data.output[0] }) + event('response.function_call_arguments.delta', { delta: '{' }) : '') + wire(protocol, data);
    const result = await complete({ profile: { protocol, baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, history: [], system: '', onActivity: phase => phases.push(phase), fetcher: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) });
    assert.ok(phases.includes('Preparing tools')); assert.equal(result.calls[0].name, 'read_file');
  });
}

test('waiting activity is emitted immediately while the provider has not returned headers', async () => {
  const phases = [], controller = new AbortController();
  const pending = complete({ profile: { protocol: 'responses', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, history: [], system: '', signal: controller.signal, onActivity: phase => phases.push(phase), fetcher: async (url, options) => await new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })) });
  assert.deepEqual(phases, ['Waiting for provider']);
  controller.abort(new Error('Stopped waiting')); await assert.rejects(pending, /Stopped waiting/);
});

test('Responses final reasoning summaries are displayed once when no summary deltas arrived', async () => {
  const { data } = fixture('responses'), thoughts = [];
  await complete({ profile: { protocol: 'responses', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, history: [], system: '', onThinking: text => thoughts.push(text), fetcher: async () => new Response(event('response.completed', { response: data }), { headers: { 'content-type': 'text/event-stream' } }) });
  assert.deepEqual(thoughts, [thought]);
});

test('Responses reasoning sections retain paragraph breaks without splitting streamed words', async () => {
  const data = answer('responses', { text: 'Done' });
  data.output.unshift({ type: 'reasoning', summary: [{ type: 'summary_text', text: '**Prepare something**' }, { type: 'summary_text', text: '**Prepare something else**' }] });
  const stream = event('response.reasoning_summary_text.delta', { item_id: 'r1', summary_index: 0, delta: '**Prepare some' }) + event('response.reasoning_summary_text.delta', { item_id: 'r1', summary_index: 0, delta: 'thing**' }) + event('response.reasoning_summary_text.delta', { item_id: 'r1', summary_index: 1, delta: '**Prepare something else**' }) + event('response.completed', { response: data });
  const thoughts = [];
  await complete({ profile: { protocol: 'responses', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, history: [], system: '', onThinking: text => thoughts.push(text), fetcher: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) });
  assert.equal(thoughts.join(''), '**Prepare something**\n\n**Prepare something else**');
  assert.equal(reasoningText(data.output), thoughts.join(''));
});

test('thinking-only completion is saved and retried before the empty-response error can escape', async () => {
  let calls = 0;
  const saved = [], bodies = [];
  const profile = { protocol: 'responses', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', maxRetries: 1 };
  const result = await complete({ profile, history: [{ role: 'user', text: 'Do the work' }], system: '', waitForRetry: async () => {}, onInterrupted: turn => saved.push(turn), fetcher: async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    if (++calls === 1) return new Response(event('response.reasoning_summary_text.delta', { delta: 'I was partway through.' }) + event('response.completed', { response: answer('responses', { text: '' }) }), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json(answer('responses', { text: 'Finished.' }));
  } });
  assert.equal(result.text, 'Finished.');
  assert.equal(calls, 2);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].interruptedResponse.thinking, 'I was partway through.');
  assert.ok(JSON.stringify(bodies[1]).includes('partial thinking is retained'));
});

test('streamed summary sections stay readable without adding blank paragraphs between fragments', async () => {
  const stream = event('response.reasoning_summary_text.delta', { item_id: 'r1', summary_index: 0, delta: 'The templated descriptions come' })
    + event('response.reasoning_summary_text.delta', { item_id: 'r1', summary_index: 1, delta: 'in two families:' })
    + event('response.reasoning_summary_text.delta', { item_id: 'r1', summary_index: 2, delta: 'The generated template family.' })
    + event('response.completed', { response: answer('responses', { text: 'Done' }) });
  const thoughts = [];
  await complete({ profile: { protocol: 'responses', baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, history: [], system: '', onThinking: text => thoughts.push(text), fetcher: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) });
  assert.equal(thoughts.join(''), 'The templated descriptions come in two families:\nThe generated template family.');
});

test('reasoning display never exposes encrypted content, signatures, or redacted thoughts', () => {
  assert.equal(reasoningText([{ type: 'reasoning', encrypted_content: secret }, { type: 'redacted_thinking', data: secret }, { type: 'thought', signature: secret }]), '');
  assert.equal(reasoningText({ parts: [{ thoughtSignature: secret }] }), '');
  assert.equal(reasoningText({ reasoning_content: thought, reasoning: thought }), thought);
});

test('Rodas Router translated Responses reasoning_text is readable without exposing opaque fields', () => {
  assert.equal(reasoningText([{ type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: thought }, { type: 'encrypted', text: secret }], encrypted_content: secret }]), thought);
});

test('native summary requests do not alter reasoning effort and leave ordinary Responses requests alone', () => {
  const response = buildRequest({ protocol: 'responses', model: 'fixture', reasoning: 'high' }, [], [], '').body;
  assert.deepEqual(response.reasoning, { effort: 'high', summary: 'auto' });
  assert.equal(buildRequest({ protocol: 'responses', model: 'fixture' }, [], [], '').body.reasoning, undefined);
  const gemini = buildRequest({ protocol: 'gemini', model: 'gemini-2.5-flash', reasoning: 'low' }, [], [], '').body;
  assert.equal(gemini.generationConfig.thinkingConfig.includeThoughts, true);
  assert.equal(buildRequest({ protocol: 'gemini-interactions', model: 'fixture' }, [], [], '').body.generation_config.thinking_summaries, 'auto');
});
