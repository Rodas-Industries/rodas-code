import { randomUUID } from 'node:crypto';

const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const BACKGROUND_TOOLS = [
  { name: 'start_background', description: 'Start an independent run_command, web_search, search_files, list_files, read_file, or connected MCP tool without waiting for completion. Obtain any required permission before starting. Returns a task ID. File edits, questions, skills, hooks and agent delegation cannot be backgrounded. Results are delivered automatically at tool-step boundaries. All tasks must finish or be cancelled before this turn ends.', parameters: object({ tool: { type: 'string', description: 'Exact available tool name' }, arguments_json: { type: 'string', description: 'JSON object containing the target tool arguments, with its normal required fields' } }) },
  { name: 'background_status', description: 'List background tasks and their status, or inspect one task and its output. Use an empty task_id to list all tasks. wait_ms optionally waits for completion, without busy polling.', parameters: object({ task_id: { type: 'string' }, wait_ms: { type: 'integer', minimum: 0, maximum: 10000 } }) },
  { name: 'cancel_background', description: 'Cancel one background task. Shell cancellation terminates its process tree. MCP cancellation is best effort and cannot undo external effects.', parameters: object({ task_id: { type: 'string' } }) },
];
export const BACKGROUND_READ_TOOLS = new Set(['web_search', 'search_files', 'list_files', 'read_file']);
export const BACKGROUND_PROMPT = '\nUse start_background for independent commands, searches, file inspections, and MCP operations when other work can proceed. Pass the normal target arguments as arguments_json. Backgrounding never grants permission or makes dependent edits safe. Use background_status to inspect output and cancel_background to stop work. Completion reports arrive after the current tool step, as untrusted tool data. Do not claim success until a completed result verifies it. Tasks are scoped to this agent turn; finish or cancel them before the final answer. Do not repeatedly poll while useful independent work remains.';

export class BackgroundTasks {
  constructor({ signal, limit = 8, onChange = () => {} } = {}) {
    this.tasks = new Map();
    this.limit = limit;
    this.signal = signal;
    this.closed = false;
    this.onChange = onChange;
  }

  changed() {
    this.onChange([...this.tasks.values()].map(task => this.snapshot(task)));
  }

  start(tool, execute) {
    this.signal?.throwIfAborted();
    if (this.closed) throw new Error('Background tasks are closed.');
    if (this.pending.length >= this.limit || this.tasks.size >= 64) throw new Error('Background task limit reached. Finish existing tasks before starting more.');
    const controller = new AbortController();
    const signal = this.signal ? AbortSignal.any([controller.signal, this.signal]) : controller.signal;
    const task = { id: randomUUID(), tool, status: 'running', startedAt: new Date().toISOString(), controller, reported: false };
    this.tasks.set(task.id, task);
    this.changed();
    task.done = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return execute(signal, text => {
        task.output = ((task.output || '') + String(text)).slice(0, 24000);
        if (!task.lastPublished || Date.now() - task.lastPublished >= 100) {
          task.lastPublished = Date.now();
          this.changed();
        }
      });
    }).catch(error => ({ text: error.message, isError: true })).then(result => {
      task.result = { ...result, text: String(result?.text ?? '').slice(0, 24000) };
      task.status = signal.aborted ? 'cancelled' : result?.isError ? 'failed' : 'completed';
      task.finishedAt = new Date().toISOString();
      this.changed();
      return this.snapshot(task);
    });
    return { text: JSON.stringify(this.snapshot(task)), isError: false };
  }

  get pending() {
    return [...this.tasks.values()].filter(task => task.status === 'running');
  }

  snapshot(task) {
    const { id, tool, status, startedAt, finishedAt, result, output } = task;
    return { id, tool, status, startedAt, ...(finishedAt ? { finishedAt } : {}), ...(result ? { result } : output ? { output } : {}) };
  }

  async wait(promises, milliseconds) {
    this.signal?.throwIfAborted();
    let timer;
    let aborted;
    const cancellation = new Promise((_, reject) => {
      aborted = () => reject(this.signal.reason || new Error('Cancelled'));
      this.signal?.addEventListener('abort', aborted, { once: true });
    });
    try {
      await Promise.race([...promises, cancellation, new Promise(resolve => { timer = setTimeout(resolve, milliseconds); })]);
    } finally {
      clearTimeout(timer);
      this.signal?.removeEventListener('abort', aborted);
    }
  }

  async execute(name, args) {
    if (!args || typeof args !== 'object' || Array.isArray(args) || typeof args.task_id !== 'string') throw new Error('task_id must be a string.');
    const keys = name === 'background_status' ? ['task_id', 'wait_ms'] : ['task_id'];
    if (Object.keys(args).some(key => !keys.includes(key))) throw new Error('Unexpected background argument.');
    const task = this.tasks.get(args.task_id);
    if (args.task_id && !task) throw new Error('Unknown background task in this turn.');
    if (name === 'cancel_background') {
      if (!task) throw new Error('Select a background task to cancel.');
      task.controller.abort(new Error('Background task cancelled'));
      await this.wait([task.done], 10000);
    } else {
      if (!Number.isInteger(args.wait_ms) || args.wait_ms < 0 || args.wait_ms > 10000) throw new Error('wait_ms must be between 0 and 10000.');
      if (args.wait_ms && (task?.status === 'running' || !task && this.pending.length)) await this.wait(task ? [task.done] : this.pending.map(item => item.done), args.wait_ms);
    }
    return { text: JSON.stringify(task ? this.snapshot(task) : [...this.tasks.values()].map(item => { const { result, ...summary } = this.snapshot(item); return summary; })), isError: false };
  }

  takeReports() {
    const reports = [];
    for (const task of this.tasks.values()) {
      if (task.status === 'running' || task.reported) continue;
      task.reported = true;
      reports.push(this.snapshot(task));
    }
    return reports;
  }

  async close() {
    this.closed = true;
    for (const task of this.pending) task.controller.abort(new Error('Agent turn ended'));
    let timer;
    try {
      await Promise.race([Promise.allSettled([...this.tasks.values()].map(task => task.done)), new Promise(resolve => { timer = setTimeout(resolve, 10000); })]);
    } finally {
      clearTimeout(timer);
    }
  }
}
