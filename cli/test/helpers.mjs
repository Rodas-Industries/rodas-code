import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export async function workspace(t) { const path = await mkdtemp(join(tmpdir(), 'rodas-test-')); t.after(() => rm(path, { recursive: true, force: true })); return path; }
export async function server(t, handler) {
  const app = createServer(async (req, res) => {
    try { let text = ''; for await (const data of req) text += data; await handler(req, res, text ? JSON.parse(text) : undefined); }
    catch (error) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { app.closeAllConnections(); app.close(resolve); }));
  return `http://127.0.0.1:${app.address().port}`;
}
export const event = (type, fields = {}) => `event: ${type}\r\ndata: ${JSON.stringify({ type, ...fields })}\r\n\r\n`;
export const chatEvent = data => `data: ${JSON.stringify(data)}\n\n`;
export function answer(protocol, { tool, text = 'Done ✓', truncated = false } = {}) {
  if (protocol === 'gemini') return { candidates: [{ index: 0, content: { role: 'model', parts: tool ? [{ functionCall: { id: 'tool_1', name: tool.name, args: tool.arguments }, thoughtSignature: 'fixture-signature' }] : [{ text }] }, finishReason: truncated ? 'MAX_TOKENS' : 'STOP' }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6 } };
  if (protocol === 'gemini-interactions') return { id: 'interaction_fixture', status: truncated ? 'incomplete' : tool ? 'requires_action' : 'completed', steps: tool ? [{ type: 'thought', signature: 'fixture-signature' }, { type: 'function_call', id: 'tool_1', name: tool.name, arguments: tool.arguments }] : [{ type: 'model_output', content: [{ type: 'text', text }] }], usage: { total_input_tokens: 12, total_output_tokens: 6 } };
  if (protocol === 'messages') return { type: 'message', role: 'assistant', content: tool ? [{ type: 'tool_use', id: 'tool_1', name: tool.name, input: tool.arguments }] : [{ type: 'text', text }], stop_reason: truncated ? 'max_tokens' : tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 12, output_tokens: 6 } };
  if (protocol === 'responses') return { id: 'resp_fixture', status: truncated ? 'incomplete' : 'completed', output: tool ? [{ type: 'function_call', id: 'fc_1', call_id: 'tool_1', name: tool.name, arguments: JSON.stringify(tool.arguments) }] : [{ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }], usage: { input_tokens: 12, output_tokens: 6 } };
  return { choices: [{ index: 0, message: { role: 'assistant', content: tool ? null : text, ...(tool ? { tool_calls: [{ id: 'tool_1', type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] } : {}) }, finish_reason: truncated ? 'length' : tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 6 } };
}
export function wire(protocol, data) {
  if (protocol === 'gemini') return 'data: ' + JSON.stringify(data) + '\n\n';
  if (protocol === 'gemini-interactions') {
    let stream = event('interaction.created', { event_type: 'interaction.created', interaction: { id: data.id, status: 'in_progress' } });
    for (const [index, step] of data.steps.entries()) {
      stream += event('step.start', { event_type: 'step.start', index, step: step.type === 'function_call' ? { ...step, arguments: {} } : step.type === 'model_output' ? { ...step, content: [] } : step });
      if (step.type === 'function_call') {
        const json = JSON.stringify(step.arguments), middle = Math.floor(json.length / 2);
        for (const argumentsFragment of [json.slice(0, middle), json.slice(middle)]) stream += event('step.delta', { event_type: 'step.delta', index, delta: { type: 'arguments_delta', arguments: argumentsFragment } });
      } else if (step.type === 'model_output') for (const part of step.content) stream += event('step.delta', { event_type: 'step.delta', index, delta: part });
      stream += event('step.stop', { event_type: 'step.stop', index });
    }
    const { steps, ...interaction } = data;
    return stream + event('interaction.completed', { event_type: 'interaction.completed', interaction }) + 'data: [DONE]\n\n';
  }
  if (protocol === 'responses') return event('response.output_text.delta', { delta: data.output[0]?.content?.[0]?.text || '' }) + event(data.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: data });
  if (protocol === 'messages') {
    let stream = event('message_start', { message: { id: 'msg_fixture', role: 'assistant', content: [], usage: { input_tokens: 12 } } });
    for (const [index, block] of data.content.entries()) {
      stream += event('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
      if (block.type === 'tool_use') { const json = JSON.stringify(block.input), middle = Math.floor(json.length / 2); for (const chunk of [json.slice(0, middle), json.slice(middle)]) stream += event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: chunk } }); }
      else stream += event('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } });
      stream += event('content_block_stop', { index });
    }
    return stream + event('message_delta', { delta: { stop_reason: data.stop_reason }, usage: { output_tokens: 6 } }) + event('message_stop');
  }
  const message = data.choices[0].message; let stream = '';
  const chunk = value => chatEvent({ id: 'chatcmpl_fixture', object: 'chat.completion.chunk', ...value });
  if (message.tool_calls) for (const [index, tool] of message.tool_calls.entries()) {
    const args = tool.function.arguments, middle = Math.floor(args.length / 2);
    stream += chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index, ...tool, function: { name: tool.function.name, arguments: args.slice(0, middle) } }] } }] });
    stream += chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(middle) } }] } }] });
  } else stream += chunk({ choices: [{ index: 0, delta: { content: message.content } }] });
  return stream + chunk({ choices: [{ index: 0, delta: {}, finish_reason: data.choices[0].finish_reason }] }) + chunk({ choices: [], usage: data.usage }) + 'data: [DONE]\n\n';
}
