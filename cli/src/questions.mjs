export const QUESTION_TOOL = { name: 'ask_user', description: 'Ask the user for missing information needed to proceed. Use concise options when useful; leave options empty for free text. Do not ask for secrets, permission escalation, or subagent authorization here.', parameters: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', maxItems: 6, items: { type: 'string' } } }, required: ['question', 'options'], additionalProperties: false } };
export async function askUser(args, onAsk, signal) {
  if (!args || typeof args.question !== 'string' || !args.question.trim() || args.question.length > 2000 || !Array.isArray(args.options) || args.options.length > 6 || args.options.some(option => typeof option !== 'string' || !option.trim() || option.length > 240) || Object.keys(args).some(key => !['question', 'options'].includes(key))) return { text: 'Expected a concise question and up to six options.', isError: true };
  if (!onAsk) return { text: 'Interactive questions are unavailable. Explain what information is needed in your final answer.', isError: true };
  signal?.throwIfAborted();
  const reply = await onAsk(args); signal?.throwIfAborted();
  return reply === null || reply === undefined ? { text: 'User dismissed the question. Do not assume an answer.', isError: true } : { text: String(reply) };
}
