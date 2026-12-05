import { randomUUID } from 'node:crypto';
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const SUBAGENT_TOOLS = [
  { name: 'spawn_agent', description: 'Delegate one focused task to a background subagent. Requires explicit user opt-in with /subagents allow. Pass all relevant context in task; child agents cannot delegate.', parameters: object({ name: { type: 'string', description: 'Short descriptive name' }, task: { type: 'string', description: 'Self-contained task and relevant context' } }) },
  { name: 'wait_agent', description: 'Wait for one of this conversation’s subagents and retrieve its report. Completed reports remain available.', parameters: object({ id: { type: 'string' } }) },
  { name: 'list_agents', description: 'Inspect subagent IDs, status and progress.', parameters: object({}) },
  { name: 'cancel_agent', description: 'Cancel one running subagent.', parameters: object({ id: { type: 'string' } }) },
];
export function validateSubagents(session) {
  if (session.subagentPermission !== undefined && !['disabled', 'read-only', 'auto-edit'].includes(session.subagentPermission)) throw new Error('Invalid saved subagent permission.');
  if (session.subagents !== undefined && (!Array.isArray(session.subagents) || session.subagents.length > 100 || session.subagents.some(child => !child || typeof child.id !== 'string' || !/^[a-f0-9-]{36}$/.test(child.id) || typeof child.name !== 'string' || typeof child.task !== 'string' || !['running', 'queued', 'complete', 'error', 'cancelled', 'interrupted'].includes(child.status)))) throw new Error('Invalid saved subagent records.');
}
export function subagentSummary(session) {
  return 'Delegation: ' + (session.subagentPermission || 'disabled') + ' · at most 3 concurrent / 12 per task\n' + ((session.subagents || []).map(child => child.id.slice(0, 8) + ' · ' + child.name + ' · ' + child.status + (child.activity ? ' · ' + child.activity : '')).join('\n') || 'No subagents.') + '\nUse /subagents allow [read-only|auto-edit], deny, show <id>, or cancel <id>.';
}
export function subagentPrompt(session) {
  return session.subagentPermission && session.subagentPermission !== 'disabled' && !session.isSubagent ? '\n\nThe user enabled subagents (' + session.subagentPermission + '). Delegate focused independent tasks only when useful. Give each a self-contained task. Use wait_agent to inspect reports, verify findings, and integrate work. Subagents share files; avoid overlapping edits. You remain responsible for the final result.' : '\n\nSubagent delegation is disabled. Only the user can enable it with /subagents allow. Do not attempt delegation through shell, MCP, or another workaround.';
}
export class SubagentHub {
  constructor({ session, profile, cwd, getMode, signal, run, persist, onEvent = () => {}, onLifecycle = async () => {} }) {
    Object.assign(this, { session, profile, cwd, getMode, signal, run, persist, onEvent, onLifecycle }); this.jobs = new Map(); this.spawned = 0;
  }
  async execute(name, args) {
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected tool arguments.');
      const allowed = name === 'spawn_agent' ? ['name', 'task'] : name === 'list_agents' ? [] : ['id'];
      if (Object.keys(args).some(key => !allowed.includes(key))) throw new Error('Unexpected subagent argument.');
      if (name === 'list_agents') return { text: subagentSummary(this.session) };
      if (name === 'spawn_agent') return await this.spawn(args);
      const child = this.find(args.id);
      if (name === 'cancel_agent') { this.cancel(child.id); return { text: 'Cancellation requested for ' + child.name }; }
      if (name !== 'wait_agent') throw new Error('Unknown subagent tool.');
      await this.jobs.get(child.id)?.promise;
      child.delivered = true; await this.persist(this.session);
      return { text: child.name + ' · ' + child.status + '\n' + (child.report || child.error || 'No report.'), isError: child.status !== 'complete' };
    } catch (error) { return { text: error.message, isError: true }; }
  }
  find(id) {
    if (typeof id !== 'string' || id.length < 4) throw new Error('Choose a subagent ID from /subagents.');
    const matches = (this.session.subagents || []).filter(child => child.id.startsWith(id));
    if (matches.length !== 1) throw new Error('Subagent ID is missing or ambiguous.'); return matches[0];
  }
  async spawn({ name, task }) {
    this.signal?.throwIfAborted();
    if (this.session.isSubagent || !['read-only', 'auto-edit'].includes(this.session.subagentPermission)) throw new Error('Subagents are disabled. Only the user can authorize /subagents allow.');
    if (typeof name !== 'string' || !name.trim() || name.length > 60 || typeof task !== 'string' || !task.trim() || task.length > 16000) throw new Error('Provide a name (1–60 characters) and task (1–16000 characters).');
    if ((this.session.subagents || []).filter(child => child.status === 'running').length >= 3 || this.spawned >= 12) throw new Error('Subagent limit reached (3 concurrent, 12 per task). Wait for existing work.');
    if ((this.session.subagents?.length || 0) >= 100) throw new Error('Subagent history limit reached. Start a new conversation.');
    const child = { id: randomUUID(), name: name.trim(), task, status: 'running', startedAt: new Date().toISOString(), usage: { input: 0, output: 0 } };
    const childSession = { version: 1, id: child.id, parentId: this.session.id, isSubagent: true, subagentPermission: 'disabled', cwd: this.cwd, profile: this.profile.name, model: this.profile.model, protocol: this.profile.protocol, history: [], usage: { input: 0, output: 0 } };
    const childMode = () => this.session.subagentPermission === 'auto-edit' && ['auto-edit', 'full-access'].includes(this.getMode()) ? 'auto-edit' : 'read-only';
    (this.session.subagents ||= []).push(child); this.spawned++;
    try { await this.persist(this.session); }
    catch (error) { child.status = 'error'; child.error = 'Unable to save subagent before starting: ' + error.message; throw error; }
    const controller = new AbortController(), abort = () => controller.abort(this.signal?.reason || new Error('Parent cancelled'));
    this.signal?.addEventListener('abort', abort, { once: true }); if (this.signal?.aborted) abort();
    const job = { controller, done: false }; this.jobs.set(child.id, job);
    const notify = event => { try { this.onEvent(event); } catch {                                                                   } };
    const activity = text => { child.activity = text; notify({ id: child.id, name: child.name, status: child.status, activity: text }); };
    notify({ id: child.id, name: child.name, status: 'running' });
    job.promise = (async () => {
      try {
        if (!['read-only', 'auto-edit'].includes(this.session.subagentPermission)) throw new Error('Subagent permission was revoked before starting.');
        controller.signal.throwIfAborted();
        await this.onLifecycle('SubagentStart', { subagent: { id: child.id, name: child.name, task: child.task, status: child.status } });
        controller.signal.throwIfAborted();
        const answer = await this.run({ profile: this.profile, session: childSession, cwd: this.cwd, prompt: 'Subagent task from the parent agent. Report concrete findings, changes and verification. You cannot delegate.\n\n' + task, mode: childMode(), getMode: childMode, maxSteps: 20, signal: controller.signal, hooks: [],
          mcp: { definitions: [], connect: async () => {}, has: () => false },
          persist: async state => { child.usage = structuredClone(state.usage); child.history = structuredClone(state.history); await this.persist(this.session); },
          onTool: call => activity(call.name + (call.arguments.path ? ' · ' + call.arguments.path : '')), onStep: step => activity('Step ' + (step + 1)),
        });
        child.status = controller.signal.aborted ? 'cancelled' : 'complete'; child.report = answer.text || 'Completed without a text report.';
      } catch (error) { child.status = controller.signal.aborted ? 'cancelled' : 'error'; child.error = error.message; }
      finally {
        child.finishedAt = new Date().toISOString(); child.activity = ''; job.done = true; this.signal?.removeEventListener('abort', abort);
        this.session.usage.input += childSession.usage.input; this.session.usage.output += childSession.usage.output;
        try { await this.onLifecycle('SubagentStop', { subagent: { id: child.id, name: child.name, status: child.status, report: child.report, error: child.error, usage: child.usage } }); }
        catch (error) { if (child.status !== 'cancelled') child.status = 'error'; child.error = (child.error ? child.error + '\n' : '') + 'Subagent stop hook failed: ' + error.message; }
        try { await this.persist(this.session); } catch (error) { child.status = 'error'; child.error = 'Unable to save subagent result: ' + error.message; }
        notify({ id: child.id, name: child.name, status: child.status, report: child.report, error: child.error });
      }
    })();
    return { text: 'Started ' + child.name + ' (' + child.id + ') · ' + childMode() + '. Use wait_agent to collect its report.' };
  }
  cancel(id) { const child = this.find(id); this.jobs.get(child.id)?.controller.abort(new Error('Subagent cancelled')); }
  takeReports() {
    const reports = (this.session.subagents || []).filter(child => this.jobs.has(child.id) && !child.delivered && child.status !== 'running');
    for (const child of reports) child.delivered = true;
    return reports.map(child => child.name + ' · ' + child.status + '\n' + (child.report || child.error || 'No report.')).join('\n\n');
  }
  async close({ cancel = false } = {}) { if (cancel) for (const job of this.jobs.values()) if (!job.done) job.controller.abort(new Error('Parent task ended')); await Promise.all([...this.jobs.values()].map(job => job.promise)); }
}
