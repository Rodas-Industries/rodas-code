export function taskMode(session) { return session.taskMode || 'edit'; }
export function validateTaskMode(value) { if (value !== undefined && !['plan', 'edit'].includes(value)) throw new Error('Task mode must be plan or edit.'); }
export function effectivePermission(session, permission) { return taskMode(session) === 'plan' ? 'read-only' : permission; }
export function taskModePrompt(session) {
  return taskMode(session) === 'plan'
    ? '\n\nTask mode: PLAN. Inspect the workspace, reason about the task, ask useful questions, and produce a concrete implementation plan with verification steps. Maintain update_plan as useful. Do not implement changes, run shell commands, invoke MCP, or use another agent to bypass planning restrictions. Only the user can switch to Edit mode (Shift+Tab or /task-mode edit). Finish with a clear plan and any decisions needed. Full-access permission does not override user-selected Plan mode.'
    : '\n\nTask mode: EDIT. Implement the user’s request and verify it within current permissions. You can reason, ask questions, and use update_plan without requiring Plan mode. When a task needs planning, make a plan before editing; with full access, do so proactively without waiting for a mode change. Only the user can change task mode.';
}
