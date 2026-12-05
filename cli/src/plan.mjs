export const PLAN_TOOL = {
  name: 'update_plan', description: 'Maintain a short visible plan for multi-step work. Keep at most one step in progress. Mark steps complete only after doing the work.',
  parameters: { type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', properties: { title: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'complete'] } }, required: ['title', 'status'], additionalProperties: false } } }, required: ['steps'], additionalProperties: false },
};
export function validatePlan(plan) {
  if (plan === undefined) return;
  if (!Array.isArray(plan) || !plan.length || plan.length > 12 || plan.some(step => !step || typeof step.title !== 'string' || !step.title.trim() || step.title.length > 240 || !['pending', 'in_progress', 'complete'].includes(step.status) || Object.keys(step).some(key => !['title', 'status'].includes(key))) || plan.filter(step => step.status === 'in_progress').length > 1) throw new Error('Plan needs 1–12 titled steps and at most one step in progress.');
}
export function planSummary(session) {
  return session.plan?.map((step, index) => (step.status === 'complete' ? '✓' : step.status === 'in_progress' ? '◉' : '○') + ' ' + (index + 1) + '. ' + step.title).join('\n') || 'No plan yet. Ask Rodas to plan the task, or use /plan <step>; <step>.';
}
export function updatePlan(session, args) {
  try { if (!args || Object.keys(args).some(key => key !== 'steps')) throw new Error('Expected steps.'); validatePlan(args.steps); if (!args.steps) throw new Error('Expected steps.'); session.plan = structuredClone(args.steps); return { text: planSummary(session) }; }
  catch (error) { return { text: error.message, isError: true }; }
}
export function managePlan(session, value = '', { running = false } = {}) {
  if (!value || value === 'show') return planSummary(session);
  if (running) throw new Error('While running, use /plan to inspect progress.');
  if (value === 'clear') { delete session.plan; return 'Plan cleared.'; }
  const result = updatePlan(session, { steps: value.split(';').map(title => ({ title: title.trim(), status: 'pending' })) });
  if (result.isError) throw new Error(result.text); return result.text;
}
export function planPrompt(session) { return session.plan ? '\n\nCurrent task plan:\n' + planSummary(session) + '\nKeep the plan current using update_plan.' : ''; }
