import { createHash } from 'node:crypto';
import { reasoningSetting, reasoningCapabilities, validateReasoningSelection } from './reasoning-config.mjs';

export const isGemini = protocol => protocol === 'gemini' || protocol === 'gemini-interactions';

export function geminiEndpoint(baseUrl, route) {
  const parsed = new URL(baseUrl);
  let path = parsed.pathname.replace(/\/+$/, '').replace(/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/, '').replace(/\/(?:models|interactions)$/, '');
  if (!path) path = '/v1beta';
  parsed.pathname = path + '/' + route;
  return parsed.href;
}
const objectArguments = (args, name) => {
  if (args === undefined) return {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('The model supplied invalid JSON arguments for ' + name + '. No tools were executed.');
  return args;
};
const toolName = name => {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Gemini returned a function call without a valid name.');
  return name;
};
const visibleText = parts => parts.filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('');

export function normalizeGemini(data) {
  const blocked = data.promptFeedback?.blockReason;
  if (blocked && blocked !== 'BLOCK_REASON_UNSPECIFIED') throw new Error('Gemini blocked the prompt (' + blocked + '). No tools were executed.');
  const candidate = data.candidates?.find(item => (item.index ?? 0) === 0);
  if (!candidate) throw new Error('Gemini returned no assistant candidate.');
  const reason = candidate.finishReason;
  if (reason && !['STOP', 'MAX_TOKENS'].includes(reason)) throw new Error('Gemini stopped with ' + reason + '. No tools were executed.');
  const native = candidate.content || { role: 'model', parts: [] };
  if (!Array.isArray(native.parts)) throw new Error('Gemini returned invalid content parts.');

  const digest = createHash('sha256').update(JSON.stringify(native)).digest('hex').slice(0, 20);
  const calls = native.parts.flatMap((part, index) => {
    if (!part.functionCall) return [];
    const call = part.functionCall;
    if (call.id !== undefined && (typeof call.id !== 'string' || !call.id)) throw new Error('Gemini returned an invalid function call ID.');
    return [{ id: call.id || 'gemini_' + digest + '_' + index, name: toolName(call.name), arguments: objectArguments(call.args, call.name) }];
  });
  return { text: visibleText(native.parts), native, calls, usage: data.usageMetadata, truncated: reason === 'MAX_TOKENS' };
}

export function normalizeInteractions(data) {
  if (data.status && !['completed', 'requires_action', 'incomplete', 'requires_continuation'].includes(data.status)) throw new Error('Gemini interaction ' + data.status + (data.error?.message ? ': ' + data.error.message : '') + '. No tools were executed.');
  if (!Array.isArray(data.steps)) throw new Error('Gemini Interactions returned no steps.');
  const calls = data.steps.filter(step => step.type === 'function_call').map(step => {
    if (typeof step.id !== 'string' || !step.id) throw new Error('Gemini returned a function call without an ID.');
    return { id: step.id, name: toolName(step.name), arguments: objectArguments(step.arguments, step.name) };
  });
  return { text: data.steps.flatMap(step => step.type === 'model_output' ? (step.content || []).filter(part => part.type === 'text').map(part => part.text || '') : []).join(''), native: data.steps, calls, usage: data.usage, truncated: ['incomplete', 'requires_continuation'].includes(data.status) };
}

export function buildGeminiRequest(profile, history, tools, system) {
  validateReasoningSelection(profile);
  profile = { ...profile, reasoning: reasoningSetting(profile) };
  const interactions = profile.protocol === 'gemini-interactions';
  if (interactions) {
    const input = history.flatMap(turn => turn.role === 'user' ? [{ type: 'user_input', content: [{ type: 'text', text: turn.text }] }] : turn.role === 'assistant' ? turn.native : [{ type: 'function_result', call_id: turn.callId, ...(turn.name ? { name: turn.name } : {}), result: [{ type: 'text', text: turn.text }], ...(turn.isError ? { is_error: true } : {}) }]);
    const generation = { thinking_summaries: 'auto', ...(profile.maxTokens ? { max_output_tokens: profile.maxTokens } : {}), ...(profile.reasoning ? { thinking_level: ['off', 'none'].includes(profile.reasoning) ? 'minimal' : profile.reasoning } : {}) };
    return { route: 'interactions', body: { model: profile.model?.replace(/^models\//, ''), stream: true, store: false, system_instruction: system, input, ...(Object.keys(generation).length ? { generation_config: generation } : {}), ...(tools.length ? { tools: tools.map(tool => ({ type: 'function', ...tool })) } : {}) } };
  }
  const contents = []; let pendingCalls = new Map();
  for (const turn of history) {
    if (turn.role === 'assistant') {
      const native = turn.native || { role: 'model', parts: [{ text: turn.text || '' }] };
      const calls = normalizeGemini({ candidates: [{ content: native }] }).calls;
      const apiCalls = native.parts.filter(part => part.functionCall).map(part => part.functionCall);
      pendingCalls = new Map(calls.map((call, index) => [call.id, apiCalls[index]]));
      contents.push(native); continue;
    }
    let part;
    if (turn.role === 'tool') {
      const call = pendingCalls.get(turn.callId), name = call?.name || turn.name;
      if (!name) throw new Error('Gemini tool result has no matching function name.');
      part = { functionResponse: { name, ...(call?.id ? { id: call.id } : {}), response: { [turn.isError ? 'error' : 'output']: turn.text } } };
    } else part = { text: turn.text };
    const last = contents.at(-1);
    if (last?.role === 'user') last.parts.push(part);
    else contents.push({ role: 'user', parts: [part] });
  }
  const generation = { ...(profile.maxTokens ? { maxOutputTokens: profile.maxTokens } : {}) };
  const perModel = profile.modelReasoning?.[profile.model]?.effort;
  if (profile.thinkingBudget !== undefined && (!perModel || ['default', 'off'].includes(perModel))) generation.thinkingConfig = { thinkingBudget: profile.thinkingBudget };
  else if (profile.reasoning) {
    if (reasoningCapabilities(profile).mode === 'budget') {
      generation.thinkingConfig = { thinkingBudget: ({ off: 0, none: 0, minimal: 128, low: 1024, medium: 8192, high: 24576 })[profile.reasoning] };
    } else generation.thinkingConfig = { thinkingLevel: ['off', 'none'].includes(profile.reasoning) ? 'minimal' : profile.reasoning };
  }
  if (generation.thinkingConfig) generation.thinkingConfig.includeThoughts = true;
  return { route: 'models/' + encodeURIComponent((profile.model || '').replace(/^models\//, '')) + ':streamGenerateContent', body: { contents, ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), ...(Object.keys(generation).length ? { generationConfig: generation } : {}), ...(tools.length ? { tools: [{ functionDeclarations: tools.map(tool => ({ name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters })) }] } : {}) } };
}

export class GeminiContentStream {
  constructor(onText, onThinking = () => {}, onActivity = () => {}) { this.onText = onText; this.onThinking = onThinking; this.onActivity = onActivity; this.parts = []; }
  consume(data) {
    const blocked = data.promptFeedback?.blockReason;
    if (blocked && blocked !== 'BLOCK_REASON_UNSPECIFIED') throw new Error('Gemini blocked the prompt (' + blocked + '). No tools were executed.');
    if (data.usageMetadata) this.usage = { ...this.usage, ...data.usageMetadata };
    const candidate = data.candidates?.find(item => (item.index ?? 0) === 0); if (!candidate) return;
    if (candidate.finishReason) this.finishReason = candidate.finishReason;
    for (const part of candidate.content?.parts || []) {
      if (this.finished) throw new Error('Gemini streamed content after its final candidate.');
      this.parts.push(structuredClone(part));
      if (!part.thought && typeof part.text === 'string') this.onText(part.text);
      if (part.thought) this.onThinking(part.text || '');
      if (part.functionCall) this.onActivity('Preparing tools');
    }
    if (candidate.finishReason) this.finished = true;
  }
  result() {
    if (!this.finishReason) throw new Error('The Gemini API stream ended before completion. Partial output was not added to the conversation; retry the turn.');
    return normalizeGemini({ candidates: [{ content: { role: 'model', parts: this.parts }, finishReason: this.finishReason }], usageMetadata: this.usage });
  }
}

export class GeminiInteractionStream {
  constructor(onText, onThinking = () => {}, onActivity = () => {}) { this.onText = onText; this.onThinking = onThinking; this.onActivity = onActivity; this.steps = new Map(); this.partial = new Map(); this.closed = new Set(); }
  consume(data) {
    const type = data.event_type;
    if (type === 'interaction.failed' || type === 'interaction.cancelled') throw new Error(data.interaction?.error?.message || 'Gemini interaction failed.');
    if (type === 'interaction.completed') { this.final = data.interaction; return; }
    if (!type?.startsWith('step.')) return;
    if (!Number.isInteger(data.index) || data.index < 0 || data.index > 4096) throw new Error('Gemini returned an invalid step index.');
    if (type === 'step.start') {
      if (!data.step || this.steps.has(data.index)) throw new Error('Gemini returned a duplicate or invalid step.');
      const step = structuredClone(data.step); this.steps.set(data.index, step);
      if (step.type === 'thought') { this.onActivity('Thinking'); for (const part of step.summary || []) this.onThinking(typeof part === 'string' ? part : part?.text || ''); }
      if (step.type === 'function_call') this.onActivity('Preparing tools');
      if (step.type === 'model_output') { step.content ||= []; for (const part of step.content) if (part.type === 'text') this.onText(part.text || ''); }
      return;
    }
    const step = this.steps.get(data.index);
    if (!step || this.closed.has(data.index)) throw new Error('Gemini returned data for an unknown or completed step.');
    if (type === 'step.stop') { this.closed.add(data.index); return; }
    if (type !== 'step.delta') return;
    const delta = data.delta;
    if (!delta || typeof delta.type !== 'string') throw new Error('Gemini returned an invalid step delta.');
    if (delta.type === 'text' && step.type === 'model_output') {
      if (typeof delta.text !== 'string') throw new Error('Gemini returned an invalid text delta.');
      const last = step.content.at(-1); if (last?.type === 'text') last.text += delta.text; else step.content.push({ type: 'text', text: delta.text }); this.onText(delta.text);
    } else if (['arguments_delta', 'arguments'].includes(delta.type) && step.type === 'function_call') {
      const fragment = delta.arguments ?? delta.partial_arguments;
      if (typeof fragment !== 'string') throw new Error('Gemini returned invalid streamed function arguments.');
      this.partial.set(data.index, (this.partial.get(data.index) || '') + fragment);
    } else if (delta.type === 'thought_signature' && step.type === 'thought') step.signature = delta.signature;
    else if (delta.type === 'thought_summary' && step.type === 'thought') { step.summary ||= []; step.summary.push(delta.content); this.onThinking(typeof delta.content === 'string' ? delta.content : delta.content?.text || ''); }
    else throw new Error('Unsupported Gemini streaming delta: ' + delta.type + '. No tools were executed.');
  }
  result() {
    if (!this.final?.status) throw new Error('The Gemini API stream ended before completion. Partial output was not added to the conversation; retry the turn.');
    if (this.steps.size !== this.closed.size) throw new Error('The Gemini API stream ended before all steps completed. No tools were executed.');
    for (const [index, json] of this.partial) {
      try { this.steps.get(index).arguments = JSON.parse(json); }
      catch { throw new Error('The model supplied invalid JSON arguments for ' + this.steps.get(index).name + '. No tools were executed.'); }
    }
    return normalizeInteractions({ ...this.final, steps: [...this.steps.entries()].sort((a, b) => a[0] - b[0]).map(([, step]) => step) });
  }
}
