export const GOAL_TOOL = {
  name: 'update_goal', description: 'Record progress on the active user goal. Mark complete only after verifying the objective; use blocked when user input or an external change is required.',
  parameters: { type: 'object', properties: { status: { type: 'string', enum: ['active', 'complete', 'blocked'] }, progress: { type: 'string' } }, required: ['status', 'progress'], additionalProperties: false },
};
export function goalPrompt(session) {
  const goal = session.goal;
  if (goal?.status !== 'active') return '';
  return '\n\nActive user goal: ' + goal.objective + '\nProgress: ' + (goal.progress || 'Not started') + '\nContinue making useful progress until verified complete or blocked. Use update_goal to record progress and completion. Do not claim completion merely to stop. Automatic continuation is bounded by the step and goal limits.';
}
export function validateGoal(goal) {
  if (goal === undefined) return;
  if (!goal || typeof goal.objective !== 'string' || !goal.objective.trim() || goal.objective.length > 8000 || !['active', 'paused', 'complete', 'blocked'].includes(goal.status) || typeof goal.progress !== 'string' || goal.progress.length > 16000 || !Number.isInteger(goal.turns) || goal.turns < 0 || !Number.isInteger(goal.maxTurns) || goal.maxTurns < 1 || goal.maxTurns > 100 || goal.turns > goal.maxTurns) throw new Error('Invalid saved goal.');
}
export function goalSummary(session) {
  const goal = session.goal;
  return goal ? goal.status + ' · ' + goal.objective + '\n' + goal.turns + '/' + goal.maxTurns + ' automatic continuations' + (goal.progress ? '\n' + goal.progress : '') : 'No goal. Use /goal <objective> to start one.';
}
export function manageGoal(session, value = '', { running = false } = {}) {
  const [action, ...parts] = value.trim().split(/\s+/);
  if (!action || action === 'status') return { text: goalSummary(session) };
  if (['pause', 'resume', 'clear'].includes(action)) {
    if (parts.length) throw new Error('Use /goal ' + action + '.');
    if (!session.goal) throw new Error('No saved goal.');
    if (action === 'clear') { delete session.goal; return { text: 'Goal cleared.' }; }
    if (action === 'resume') { session.goal.status = 'active'; session.goal.turns = 0; }
    else session.goal.status = 'paused';
    return { text: goalSummary(session), run: action === 'resume' && !running };
  }
  if (running) throw new Error('Pause or inspect the current goal while running. Start a new goal at the idle prompt.');
  const objective = (action === 'start' ? parts.join(' ') : value).trim();
  if (!objective || objective.length > 8000) throw new Error('Use /goal <objective> (up to 8000 characters).');
  session.goal = { objective, status: 'active', progress: '', turns: 0, maxTurns: 10 };
  return { text: goalSummary(session), run: true, prompt: objective };
}
export function updateGoal(session, args) {
  if (session.goal?.status !== 'active') return { text: 'No active goal.', isError: true };
  if (!args || !['active', 'complete', 'blocked'].includes(args.status) || typeof args.progress !== 'string' || !args.progress.trim() || args.progress.length > 8000 || Object.keys(args).some(key => !['status', 'progress'].includes(key))) return { text: 'Expected status and nonempty progress (up to 8000 characters).', isError: true };
  Object.assign(session.goal, { status: args.status, progress: args.progress });
  return { text: goalSummary(session) };
}
