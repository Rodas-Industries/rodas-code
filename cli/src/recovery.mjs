import { normalize } from './providers.mjs';
import { interruptedTurn } from './interrupted.mjs';
export function answerForTurn(protocol, turn) {
  if (protocol === 'gemini') return normalize(protocol, { candidates: [{ content: turn.native || { role: 'model', parts: [{ text: turn.text || '' }] } }] });
  if (protocol === 'gemini-interactions') return normalize(protocol, { steps: turn.native || [{ type: 'model_output', content: [{ type: 'text', text: turn.text || '' }] }] });
  const data = protocol === 'messages' ? { content: turn.native } : protocol === 'responses' ? { output: turn.native } : { choices: [{ message: turn.native || { role: 'assistant', content: turn.text || '' } }] };
  return normalize(protocol, data);
}
export const callsForTurn = (protocol, turn) => answerForTurn(protocol, turn).calls;

export function recoverSession(session) {
  let recovered = 0;
  for (const task of session.backgroundTasks || []) {
    if (task.status === 'running') {
      task.status = 'interrupted';
      task.result = { text: 'The daemon stopped. Inspect external state before restarting this operation.', isError: true };
      recovered++;
    }
  }
  if (session.streamDraft) {
    if (session.streamDraft.text || session.streamDraft.thinking) {
      session.history.push(interruptedTurn(session.streamDraft, 'The process stopped while this response was streaming. No draft tool calls were executed.'));
      recovered++;
    }
    delete session.streamDraft;
  }
  const history = [];
  for (let index = 0; index < session.history.length; index++) {
    const turn = session.history[index]; history.push(turn);
    if (turn.role !== 'assistant') continue;
    const calls = callsForTurn(session.protocol, turn), outputs = [];
    while (session.history[index + 1]?.role === 'tool') outputs.push(session.history[++index]);
    history.push(...outputs);
    const paired = new Set(outputs.map(output => output.callId));
    for (const call of calls) if (!paired.has(call.id)) {
      history.push({ role: 'tool', callId: call.id, name: call.name, isError: true, recovered: true, text: 'Interrupted before a result was saved. This operation may have taken effect. Inspect actual files or external state before deciding what to do; do not blindly repeat it.' }); recovered++;
    }
  }
  session.history = history;
  for (const child of session.subagents || []) if (['running', 'queued'].includes(child.status)) { child.status = 'interrupted'; child.error = 'Interrupted with the parent session. No operation was replayed.'; recovered++; }
  if (session.run?.status === 'running') { session.run.status = 'interrupted'; session.run.finishedAt = new Date().toISOString(); recovered++; if (session.goal?.status === 'active') session.goal.status = 'paused'; }
  if (recovered) session.recovery = { at: new Date().toISOString(), items: recovered };
  return recovered;
}
