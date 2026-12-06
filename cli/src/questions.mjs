import { randomUUID } from 'node:crypto';
export const QUESTION_TOOL = { name: 'ask_user', description: 'Ask the user a concise question with optional choices. Set wait=true when the answer is necessary for the next action. Set wait=false for a nonessential preference while continuing independent work. A deferred answer arrives as a user message at the next model boundary; never assume its answer or perform dependent work before it arrives. Finish independent work before waiting for outstanding answers. Do not ask for secrets, permission escalation, or subagent authorization here.', parameters: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', maxItems: 6, items: { type: 'string' } }, wait: { type: 'boolean', description: 'Wait for an answer before continuing. Defaults to true. False keeps the question open while independent work continues.' } }, required: ['question', 'options'], additionalProperties: false } };
export async function askUser(args, onAsk, signal, deferred) {
  if (!args || typeof args.question !== 'string' || !args.question.trim() || args.question.length > 2000 || !Array.isArray(args.options) || args.options.length > 6 || args.options.some(option => typeof option !== 'string' || !option.trim() || option.length > 240) || args.wait !== undefined && typeof args.wait !== 'boolean' || Object.keys(args).some(key => !['question', 'options', 'wait'].includes(key))) return { text: 'Expected a concise question, up to six options, and an optional boolean wait.', isError: true };
  if (!onAsk) return { text: 'Interactive questions are unavailable. Explain what information is needed in your final answer.', isError: true };
  signal?.throwIfAborted();
  if (args.wait === false && deferred) return deferred.ask(args, onAsk);
  const reply = await onAsk(args); signal?.throwIfAborted();
  return reply === null || reply === undefined ? { text: 'User dismissed the question. Do not assume an answer.', isError: true } : { text: String(reply) };
}

export class DeferredQuestions {
  constructor(signal) {
    this.signal = signal;
    this.pending = new Set();
    this.answers = [];
    this.closed = false;
  }
  ask(args, onAsk) {
    if (this.pending.size >= 6) return { text: 'Six questions are already pending. Continue independent work or wait for answers.', isError: true };
    const id = randomUUID();
    const job = Promise.resolve().then(() => onAsk({ ...args, id })).then(
      answer => answer === null || answer === undefined ? 'The user skipped this question. Do not assume an answer.' : String(answer),
      error => 'The question could not be answered: ' + error.message
    ).then(answer => {
      this.pending.delete(job);
      if (!this.closed && !this.signal?.aborted) this.answers.push({ id, text: 'Answer to question ' + id + ' (' + args.question + '):\n' + answer, timing: 'steer' });
    });
    this.pending.add(job);
    return { text: 'Question ' + id + ' is pending. Continue independent work. Its answer will arrive as a user message; do not assume a choice.' };
  }
  takeAnswers() { return this.answers.splice(0); }
  async wait() {
    this.signal?.throwIfAborted();
    if (!this.pending.size) return;
    let abort;
    try {
      await Promise.race([...this.pending, new Promise((_, reject) => {
        abort = () => reject(this.signal.reason);
        this.signal?.addEventListener('abort', abort, { once: true });
        if (this.signal?.aborted) abort();
      })]);
    } finally { this.signal?.removeEventListener('abort', abort); }
  }
  close() { this.closed = true; }
}
