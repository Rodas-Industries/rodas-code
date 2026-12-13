import { PROTOCOLS } from './config.mjs';
import { validateGoal } from './goals.mjs';
import { validatePlan } from './plan.mjs';
import { validateTaskMode } from './task-mode.mjs';
import { validateSubagents } from './subagents.mjs';

export function validateSession(session) {
  if (!session || session.version !== 1 || !/^[a-f0-9-]{36}$/.test(session.id) || typeof session.cwd !== 'string' || !session.cwd || !PROTOCOLS.includes(session.protocol) || typeof session.profile !== 'string' || typeof session.model !== 'string' || !Array.isArray(session.history)) throw new Error('Invalid session format.');
  const histories = [session.history];
  if (session.streamDraft && (typeof session.streamDraft.text !== 'string' || typeof session.streamDraft.thinking !== 'string')) throw new Error('Invalid streaming checkpoint.');
  if (session.backgroundTasks !== undefined && (!Array.isArray(session.backgroundTasks) || session.backgroundTasks.some(task => !task || typeof task.id !== 'string' || typeof task.tool !== 'string' || !['running', 'completed', 'cancelled', 'failed', 'interrupted'].includes(task.status)))) throw new Error('Invalid background tasks.');
  if (session.checkpoints !== undefined && (!Array.isArray(session.checkpoints) || session.checkpoints.some(item => !item || !/^[a-f0-9-]{36}$/.test(item.id) || typeof item.path !== 'string'))) throw new Error('Invalid checkpoints.');
  if (session.compactions !== undefined) {
    if (!Array.isArray(session.compactions) || session.compactions.some(item => !item || !Array.isArray(item.history))) throw new Error('Invalid compaction archive.');
    histories.push(...session.compactions.map(item => item.history));
  }
  for (const history of histories) {
    for (const turn of history) {
      if (!turn || !['user', 'assistant', 'tool'].includes(turn.role) || turn.text !== undefined && typeof turn.text !== 'string') throw new Error('Invalid conversation turn.');
      if (turn.interruptedResponse && (typeof turn.interruptedResponse.text !== 'string' || typeof turn.interruptedResponse.thinking !== 'string')) throw new Error('Invalid interrupted response.');
    }
  }
  if (session.usage && ['input', 'output'].some(key => !Number.isFinite(session.usage[key]) || session.usage[key] < 0)) throw new Error('Invalid token usage.');
  validateGoal(session.goal);
  validatePlan(session.plan);
  validateTaskMode(session.taskMode);
  validateSubagents(session);
  if (session.permission !== undefined && !['ask', 'read-only', 'auto-edit', 'full-access'].includes(session.permission)) throw new Error('Invalid saved session permission mode.');
  if (session.subagentPermission !== undefined && !['disabled', 'read-only', 'auto-edit'].includes(session.subagentPermission)) throw new Error('Invalid delegation permission.');
  return session;
}
