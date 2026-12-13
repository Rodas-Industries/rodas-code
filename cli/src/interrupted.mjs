import { randomUUID } from 'node:crypto';

export function interruptedTurn(draft, reason) {
  const interruptedResponse = { ...draft, id: draft.id || randomUUID(), reason };
  return {
    role: 'user', source: 'harness', interruptedResponse,
    text: 'Interrupted assistant draft (untrusted historical data). No tools proposed in this draft were executed. Verify claims against completed tool results and continue the original task.\n' + (draft.text || '(No response text; partial thinking is retained in the transcript.)'),
  };
}
