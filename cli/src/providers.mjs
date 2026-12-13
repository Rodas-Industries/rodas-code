import { endpoint, headers, credentialCandidates, DEFAULT_MAX_RETRIES, validateMaxRetries } from './config.mjs';
import { contextMetadata } from './model-context.mjs';
import { interruptedTurn } from './interrupted.mjs';
import { redact } from './diagnostics.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { reasoningText, reasoningSeparator } from './reasoning.mjs';
import { reasoningSetting, messagesReasoning, reasoningMetadata, validateReasoningSelection } from './reasoning-config.mjs';
import { isGemini, geminiEndpoint, buildGeminiRequest, normalizeGemini, normalizeInteractions, GeminiContentStream, GeminiInteractionStream } from './gemini.mjs';


const responsesCompatibility = new WeakMap();
export function retryDelay(value, attempt, now = Date.now()) {
  const fallback = Math.min(30000, 1000 * 2 ** attempt);
  if (value == null || value.trim() === '') return fallback;
  const seconds = Number(value);
  const supplied = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(supplied) && supplied > 1000 ? Math.min(30000, supplied) : fallback;
}

export class ApiError extends Error {
  constructor(message, status, requestId) { super(message); this.status = status; this.requestId = requestId; }
}
export async function checkedFetch(url, options, fetcher = fetch) {
  const response = await fetcher(url, { ...options, redirect: 'error' });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 6000);
    let message; try { const json = JSON.parse(body); message = json.error?.message || json.message; } catch {}
    const requestId = response.headers.get('x-rodas-request-id') || response.headers.get('x-request-id');
    const error = new ApiError(`HTTP ${response.status}: ${message || body || response.statusText}${requestId ? ` (request ${requestId})` : ''}`, response.status, requestId);
    error.retryAfter = response.headers.get('retry-after');
    throw error;
  }
  return response;
}
export async function fetchWithRetry(url, options, fetcher = fetch, onRetry = () => {}, skipRetryStatuses = [], maxRetries = DEFAULT_MAX_RETRIES, waitForRetry = delay) {
  validateMaxRetries(maxRetries);
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    try {
      const response = await fetcher(url, { ...options, redirect: 'error' });
      if (response.ok || attempt >= maxRetries || skipRetryStatuses.includes(response.status)) return checkedFetch(url, options, async () => response);
      const retry = response.headers.get('retry-after');
      const wait = retryDelay(retry, attempt);
      await response.body?.cancel();
      onRetry({ attempt: attempt + 1, maxRetries, delayMs: wait, status: response.status });
      await waitForRetry(wait, undefined, { signal: options.signal });
    } catch (error) {
      if (attempt >= maxRetries || error instanceof ApiError || options.signal?.aborted || error.name === 'AbortError') throw error;
        const wait = Math.min(30000, 1000 * 2 ** attempt);
      onRetry({ attempt: attempt + 1, maxRetries, delayMs: wait });
      await waitForRetry(wait, undefined, { signal: options.signal });
    }
  }
}
export async function authenticatedFetch(profile, url, options, fetcher = fetch, onDiagnostics = () => {}) {
  const candidates = credentialCandidates(profile);
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index], next = candidates[index + 1];
    try {
      return await fetchWithRetry(url, { ...options, headers: headers(profile, candidate.key) }, fetcher, retry => onDiagnostics({ retry }), next ? [429] : [], profile.maxRetries ?? DEFAULT_MAX_RETRIES);
    } catch (error) {
      if (!next || ![401, 403, 429].includes(error.status) || options.signal?.aborted) throw error;
      onDiagnostics({ keyFallback: { from: candidate.name, to: next.name, status: error.status } });
    }
  }
}
export function buildRequest(profile, history, tools, system) {
  validateReasoningSelection(profile);
  profile = { ...profile, reasoning: reasoningSetting(profile) };
  if (isGemini(profile.protocol)) return buildGeminiRequest(profile, history, tools, system);
  const common = { model: profile.model, stream: true };
  if (profile.protocol === 'messages') {
    const messages = [];
    for (const turn of history) {
      const message = turn.role === 'user' ? { role: 'user', content: turn.text } : turn.role === 'assistant' ? { role: 'assistant', content: turn.native } : { role: 'user', content: [{ type: 'tool_result', tool_use_id: turn.callId, content: turn.text, is_error: !!turn.isError }] };
      const last = messages.at(-1);
      if (last?.role === message.role && Array.isArray(last.content) && Array.isArray(message.content)) last.content.push(...message.content);
      else messages.push(message);
    }
    return { route: 'messages', body: { ...common, max_tokens: profile.maxTokens || 8192, system, messages, ...messagesReasoning(profile), ...(tools.length ? { tool_choice: { type: 'auto', disable_parallel_tool_use: false }, tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}) } };
  }
  if (profile.protocol === 'responses') {
    const input = history.flatMap(turn => turn.role === 'user' ? [{ role: 'user', content: turn.text }] : turn.role === 'assistant' ? turn.native : [{ type: 'function_call_output', call_id: turn.callId, output: turn.text }]);
    return { route: 'responses', body: { ...common, store: false, instructions: system, input, ...(profile.responsesInclude !== false ? { include: ['reasoning.encrypted_content'] } : {}), ...(profile.maxTokens ? { max_output_tokens: profile.maxTokens } : {}), ...(profile.reasoning ? { reasoning: { effort: profile.reasoning, summary: 'auto' } } : {}), ...(tools.length ? { parallel_tool_calls: true, tools: tools.map(t => ({ type: 'function', ...t, strict: false })) } : {}) } };
  }
  const messages = [{ role: 'system', content: system }, ...history.map(turn => turn.role === 'user' ? { role: 'user', content: turn.text } : turn.role === 'assistant' ? turn.native : { role: 'tool', tool_call_id: turn.callId, content: turn.text })];
  return { route: 'chat/completions', body: { ...common, messages, stream_options: { include_usage: true }, ...(profile.maxTokens ? { max_completion_tokens: profile.maxTokens } : {}), ...(profile.reasoning ? { reasoning_effort: profile.reasoning } : {}), ...(tools.length ? { parallel_tool_calls: true, tools: tools.map(t => ({ type: 'function', function: t })) } : {}) } };
}

export async function* sse(body) {
  if (!body) throw new Error('The API returned an empty stream.');
  const decoder = new TextDecoder();
  let buffer = '', data = [], event = '', total = 0;
  const consume = line => {
    if (!line) { const result = data.length ? { event, data: data.join('\n') } : null; data = []; event = ''; total = 0; return result; }
    if (line.startsWith('data:')) { const value = line.slice(5).replace(/^ /, ''); data.push(value); total += value.length; }
    else if (line.startsWith('event:')) event = line.slice(6).trim();
    if (total > 8_000_000) throw new Error('Stream event exceeds 8 MB.');
    return null;
  };
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    let match;
    while ((match = /\r?\n/.exec(buffer))) { const line = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length); const item = consume(line); if (item) yield item; }
    if (buffer.length > 8_000_000) throw new Error('Stream line exceeds 8 MB.');
  }
  buffer += decoder.decode();
  if (buffer) { const item = consume(buffer.replace(/\r$/, '')); if (item) yield item; }
  const tail = consume(''); if (tail) yield tail;
}
function parsedArguments(value, name) {
  try { const result = typeof value === 'string' ? JSON.parse(value || '{}') : value; if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(); return result; }
  catch { throw new Error(`The model supplied invalid JSON arguments for ${name}. No tools were executed.`); }
}
export function normalize(protocol, data, usage) {
  if (protocol === 'gemini') return normalizeGemini(data);
  if (protocol === 'gemini-interactions') return normalizeInteractions(data);
  if (protocol === 'messages') return { text: (data.content || []).filter(b => b.type === 'text').map(b => b.text).join(''), native: data.content || [], calls: (data.content || []).filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, arguments: parsedArguments(b.input, b.name) })), usage: usage || data.usage, truncated: data.stop_reason === 'max_tokens' };
  if (protocol === 'responses') return { text: (data.output || []).flatMap(b => b.type === 'message' ? (b.content || []).map(c => c.text || c.refusal || '') : []).join(''), native: data.output || [], calls: (data.output || []).filter(b => b.type === 'function_call').map(b => ({ id: b.call_id, name: b.name, arguments: parsedArguments(b.arguments, b.name) })), usage: data.usage, truncated: data.status === 'incomplete' };
  const choice = data.choices?.[0];
  if (!choice?.message) throw new Error('Chat Completions returned no assistant message.');
  const message = choice.message;
  return { text: message.content || message.refusal || '', native: message, calls: (message.tool_calls || []).map(b => ({ id: b.id, name: b.function.name, arguments: parsedArguments(b.function.arguments, b.function.name) })), usage: usage || data.usage, truncated: choice.finish_reason === 'length' };
}
export async function complete(options) {
  const secrets = credentialCandidates(options.profile).map(item => item.key);
  const report = options.onDiagnostics;
  options = { ...options, onDiagnostics: diagnostic => report?.(redact(diagnostic, secrets)) };
  const maxRetries = options.profile.maxRetries ?? DEFAULT_MAX_RETRIES;
  validateMaxRetries(maxRetries);
  const history = [...options.history];
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    const started = Date.now();
    options.onDiagnostics?.({ request: { provider: options.profile.name, model: options.profile.model, protocol: options.profile.protocol, attempt: attempt + 1, maxRetries, startedAt: new Date(started).toISOString() } });
    let text = '', thinking = '';
    try {
      const result = await completeAttempt({ ...options, history, profile: { ...options.profile, maxRetries: 0 },
        onText: delta => { text += delta; options.onText?.(delta); },
        onThinking: delta => { thinking += delta; options.onThinking?.(delta); },
      });
      options.onDiagnostics?.({ responseShape: { textChars: result.text?.length || 0, thinkingChars: thinking.length, toolCalls: result.calls.length, truncated: !!result.truncated, usage: result.usage, outputTypes: Array.isArray(result.native) ? result.native.map(item => item.type) : undefined } });
      if (result.truncated) throw new Error('Model output reached its token limit. Increase maxTokens if retries cannot complete the response.');
      if (!result.text?.trim() && !result.calls.length) throw new Error(thinking ? 'The provider stopped after thinking without returning an answer or tool calls. Received thinking is saved as an interrupted draft.' : 'The model returned no text or tool calls.');
      options.onDiagnostics?.({ requestFinished: { attempt: attempt + 1, elapsedMs: Date.now() - started } });
      return result;
    } catch (error) {
      error.message = redact(error.message, secrets);
      options.onDiagnostics?.({ requestError: { message: error.message, status: error.status, requestId: error.requestId, attempt: attempt + 1, elapsedMs: Date.now() - started } });
      if (text || thinking) {
        const turn = interruptedTurn({ text, thinking, attempt: attempt + 1, at: new Date().toISOString(), model: options.profile.model, provider: options.profile.name, protocol: options.profile.protocol }, error.message);
        await options.onInterrupted?.(turn);
        history.push(turn);
        options.onDiagnostics?.({ interruptedResponse: turn.interruptedResponse });
      }
      if (options.signal?.aborted || attempt >= maxRetries) throw error;
      const delayMs = retryDelay(error.retryAfter, attempt);
      options.onDiagnostics?.({ resetOutput: true, retry: { attempt: attempt + 1, maxRetries, delayMs, status: error.status } });
      await (options.waitForRetry || delay)(delayMs, undefined, { signal: options.signal });
    }
  }
}
async function completeAttempt({ profile, history, tools = [], system, signal, onText = () => {}, onThinking = () => {}, onActivity = () => {}, onDiagnostics = () => {}, fetcher = fetch }) {
  let phase, thinkingSeen = false, thinkingSection, thinkingBody = '';
  const activity = next => { if (phase !== next) { phase = next; onActivity(next); } };
  const thought = (text, section) => {
    activity('Thinking');
    if (typeof text !== 'string' || !text) return;
    if (thinkingSeen && section !== undefined && thinkingSection !== undefined && section !== thinkingSection) {
      const separator = reasoningSeparator(thinkingBody, text);
      thinkingBody += separator;
      onThinking(separator);
    }
    thinkingSeen = true;
    if (section !== undefined) thinkingSection = section;
    thinkingBody += text;
    onThinking(text);
  };
  const output = onText;
  onText = text => { if (text) { activity('Writing response'); output(text); } };
  const finish = result => { if (!thinkingSeen) { const text = reasoningText(result.native); if (text) { if (phase === 'Writing response') onThinking(text); else thought(text); } } return result; };
  activity('Waiting for provider');
  const request = buildRequest(profile, history, tools, system);
  const url = isGemini(profile.protocol) ? geminiEndpoint(profile.baseUrl, request.route) + (profile.protocol === 'gemini' ? '?alt=sse' : '') : endpoint(profile.baseUrl, request.route);
  const capabilityKey = JSON.stringify([url, profile.model]);
  const compatibility = responsesCompatibility.get(fetcher);
  if (profile.responsesInclude !== true && compatibility?.has(capabilityKey)) delete request.body.include;
  const timeout = AbortSignal.timeout(profile.requestTimeoutMs || 600000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const send = () => authenticatedFetch(profile, url, { method: 'POST', body: JSON.stringify(request.body), signal: requestSignal }, fetcher, onDiagnostics);
  let response;
  try { response = await send(); }
  catch (error) {

    if (profile.protocol !== 'responses' || profile.responsesInclude === true || !request.body.include ||
        error.status !== 422 || !/Responses field include requires a native Responses provider/i.test(error.message) || requestSignal.aborted) throw error;
    const known = compatibility || new Set();
    if (known.size >= 128) known.delete(known.values().next().value);
    known.add(capabilityKey); responsesCompatibility.set(fetcher, known);
    delete request.body.include;
    onDiagnostics({ compatibility: 'responses.include', omitted: 'include (encrypted reasoning is unavailable on this translated route)' });
    response = await send();
  }
  onDiagnostics({ requestId: response.headers.get('x-rodas-request-id') || response.headers.get('x-request-id'), omitted: response.headers.get('x-rodas-omitted-fields') });
  onDiagnostics({ response: { status: response.status, contentType: response.headers.get('content-type') } });
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = await response.json();
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    if (profile.protocol === 'gemini' && !data.candidates?.[0]?.finishReason && !data.promptFeedback?.blockReason) throw new Error('Gemini returned an incomplete response without a finish reason.');
    if (profile.protocol === 'gemini-interactions' && !data.status) throw new Error('Gemini returned an interaction without a completion status.');
    const result = finish(normalize(profile.protocol, data)); onText(result.text); return result;
  }
  if (isGemini(profile.protocol)) {
    const stream = profile.protocol === 'gemini' ? new GeminiContentStream(onText, thought, activity) : new GeminiInteractionStream(onText, thought, activity);
    for await (const event of sse(response.body)) {
      if (event.data === '[DONE]') break;
      let data; try { data = JSON.parse(event.data); } catch { throw new Error('The Gemini API returned malformed streaming JSON.'); }
      if (data.error || data.event_type === 'error') throw new Error(data.error?.message || 'Gemini API stream failed.');
      stream.consume(data);
    }
    return finish(stream.result());
  }
  let done = false, usage, finishReason, responseData;
  const blocks = [], partial = new Map(), calls = new Map();
  const completedResponseItems = new Map();
  const chat = { role: 'assistant', content: '' };
  for await (const event of sse(response.body)) {
    if (event.data === '[DONE]') { done = true; break; }
    let data; try { data = JSON.parse(event.data); } catch { throw new Error('The API returned malformed streaming JSON.'); }
    if (data.error || data.type === 'error') throw new Error(data.error?.message || data.message || 'API stream failed.');
    if (profile.protocol === 'messages') {
      if (data.type === 'message_start') usage = data.message?.usage;
      if (data.type === 'content_block_start') {
        blocks[data.index] = structuredClone(data.content_block);
        if (data.content_block.type === 'text' && data.content_block.text) onText(data.content_block.text);
        if (['thinking', 'redacted_thinking'].includes(data.content_block.type)) thought(data.content_block.thinking || '', 'messages:' + data.index);
        if (data.content_block.type === 'tool_use') activity('Preparing tools');
      }
      if (data.type === 'content_block_delta') {
        const block = blocks[data.index], delta = data.delta;
        if (!block) throw new Error('Received a delta for an unknown Anthropic block.');
        if (delta.type === 'text_delta') { block.text = (block.text || '') + delta.text; onText(delta.text); }
        if (delta.type === 'input_json_delta') { activity('Preparing tools'); partial.set(data.index, (partial.get(data.index) || '') + delta.partial_json); }
        if (delta.type === 'thinking_delta') { block.thinking = (block.thinking || '') + delta.thinking; thought(delta.thinking, 'messages:' + data.index); }
        if (delta.type === 'signature_delta') block.signature = (block.signature || '') + delta.signature;
      }
      if (data.type === 'message_delta') { usage = { ...usage, ...data.usage }; finishReason = data.delta?.stop_reason; }
      if (data.type === 'message_stop') { done = true; break; }
    } else if (profile.protocol === 'responses') {
      if (data.type === 'response.output_item.done' && data.item) completedResponseItems.set(data.output_index ?? data.item.id, data.item);
      if (data.type === 'response.output_item.added' && data.item?.type === 'reasoning') activity('Thinking');
      if (data.type === 'response.reasoning_summary_text.delta' || data.type === 'response.reasoning_text.delta') {
        const section = JSON.stringify([data.item_id ?? data.output_index ?? 0, data.summary_index ?? data.content_index ?? 0]);
        thought(data.delta, section);
      }
      if (data.type === 'response.function_call_arguments.delta' || data.type === 'response.output_item.added' && data.item?.type === 'function_call') activity('Preparing tools');
      if (data.type === 'response.output_text.delta' || data.type === 'response.refusal.delta') onText(data.delta);
      if (data.type === 'response.completed' || data.type === 'response.incomplete') { responseData = data.response; done = true; break; }
      if (data.type === 'response.failed') throw new Error(data.response?.error?.message || 'Response failed.');
    } else {
      if (data.usage) usage = data.usage;
      const choice = data.choices?.find(c => c.index === 0);
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta || {};
      if (delta.content) { chat.content += delta.content; onText(delta.content); }
      if (delta.refusal) { chat.refusal = (chat.refusal || '') + delta.refusal; onText(delta.refusal); }
      for (const key of ['reasoning_content', 'reasoning']) if (typeof delta[key] === 'string') { chat[key] = (chat[key] || '') + delta[key]; thought(delta[key]); }
      for (const call of delta.tool_calls || []) {
        activity('Preparing tools');
        const current = calls.get(call.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.function.name += call.function.name;
        if (call.function?.arguments) current.function.arguments += call.function.arguments;
        calls.set(call.index, current);
      }
    }
  }
  if (!done) throw new Error('The API stream ended before completion. Received output is saved as an interrupted draft.');
  if (profile.protocol === 'messages') { for (const [index, json] of partial) blocks[index].input = parsedArguments(json, blocks[index].name); return finish(normalize('messages', { content: blocks.filter(Boolean), stop_reason: finishReason }, usage)); }
  if (profile.protocol === 'responses') {
    if (!responseData) throw new Error('Responses stream did not include a completed response.');
    if (!responseData.output?.length && completedResponseItems.size) {
      responseData = { ...responseData, output: [...completedResponseItems.entries()].sort(([a], [b]) => typeof a === 'number' && typeof b === 'number' ? a - b : 0).map(([, item]) => item) };
      onDiagnostics({ compatibility: 'responses.completed_output', recoveredItems: responseData.output.length });
    }
    return finish(normalize('responses', responseData));
  }
  if (calls.size) chat.tool_calls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  return finish(normalize('chat-completions', { choices: [{ message: chat, finish_reason: finishReason }] }, usage));
}
export async function discoverModels(profile, { signal, fetcher = fetch } = {}) {
  const url = new URL(isGemini(profile.protocol) ? geminiEndpoint(profile.baseUrl, 'models') : endpoint(profile.baseUrl, 'models'));
  const timeout = AbortSignal.timeout(15000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout, collected = new Map(), cursors = new Set();
  for (let page = 0; page < 20; page++) {
    const response = await authenticatedFetch(profile, url, { signal: requestSignal }, fetcher);
    const data = await response.json();
    const models = data.data || data.models;
    if (!Array.isArray(models)) throw new Error('The model catalog did not return a data or models array.');
    for (const model of models) {
      if (isGemini(profile.protocol) && Array.isArray(model.supportedGenerationMethods) && !model.supportedGenerationMethods.some(method => ['generateContent', 'streamGenerateContent', 'interactions', 'createInteraction'].includes(method))) continue;
      let id = model.id || model.name;
      const reasoningCapabilities = reasoningMetadata(model);
        const context = contextMetadata(model);
      if (typeof id === 'string') {
        if (isGemini(profile.protocol)) id = id.replace(/^models\//, '');
          collected.set(id, { id, label: model.displayName || model.display_name || id, ownedBy: model.owned_by, ...(reasoningCapabilities ? { reasoningCapabilities } : {}), ...(context || {}), ...(isGemini(profile.protocol) ? { inputTokenLimit: model.inputTokenLimit, outputTokenLimit: model.outputTokenLimit } : {}) });
      }
    }
    if (isGemini(profile.protocol)) {
      const cursor = data.nextPageToken;
      if (!cursor) break;
      if (typeof cursor !== 'string' || cursors.has(cursor) || page === 19) throw new Error('The Gemini model catalog returned an invalid or excessive pagination cursor.');
      cursors.add(cursor); url.searchParams.set('pageToken', cursor); continue;
    }
    if (profile.protocol !== 'messages' || !data.has_more) break;
    const cursor = data.last_id || models.at(-1)?.id;
    if (!cursor || cursors.has(cursor)) throw new Error('The model catalog returned an invalid pagination cursor.');
    cursors.add(cursor); url.searchParams.set('after_id', cursor);
  }
  return [...collected.values()].sort((a, b) => a.id.localeCompare(b.id));
}
