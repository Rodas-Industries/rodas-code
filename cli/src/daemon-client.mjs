import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { dataDir, runtimeCredentials } from './config.mjs';
import { loadSession } from './session.mjs';

export const DAEMON_PROTOCOL = 1;
export const DAEMON_CAPABILITIES = ['runtime-credentials', 'gemini', 'thinking-events', 'client-identity', 'lifecycle-hooks', 'reply-attribution', 'rtk-shell', 'tool-batches', 'skill-activation', 'configurable-retries', 'deferred-questions', 'background-tools', 'model-context-defaults', 'stream-checkpoints', 'background-events'];
export const daemonPath = () => join(dataDir(), 'daemon.json');
const mutable = ['permission', 'taskMode', 'subagentPermission', 'goal', 'plan', 'skills', 'disabledSkills', 'pendingMessages'];
export async function daemonRequest(info, route, body, { signal, timeout = 10000 } = {}) {
  const response = await fetch('http://127.0.0.1:' + info.port + route, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + info.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal || AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || 'Daemon returned HTTP ' + response.status); }
  return response;
}
export async function discoverDaemon({ allowIncompatible = false } = {}) {
  try {
    const info = JSON.parse(await readFile(daemonPath(), 'utf8'));
    if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535 || typeof info.token !== 'string' || info.token.length < 32) return null;
    const health = await (await daemonRequest(info, '/health', undefined, { timeout: 1000 })).json();
    if (health.protocol !== DAEMON_PROTOCOL && !allowIncompatible) throw new Error('Rodas daemon protocol differs from this CLI. Run rodas daemon restart.');
    return { ...info, ...health };
  } catch (error) { if (error.message.includes('protocol differs')) throw error; return null; }
}
export async function ensureDaemon() {
  const existing = await discoverDaemon();
  if (existing) {
    if (DAEMON_CAPABILITIES.every(capability => existing.capabilities?.includes(capability))) return existing;
    if (existing.active) throw new Error('The running Rodas daemon needs an update. Existing tasks are still running; finish them before running rodas daemon restart.');
    await manageDaemon('stop');
  }
  return await new Promise((resolveReady, reject) => {
    const child = fork(new URL('./daemon-service.mjs', import.meta.url), [], { detached: true, windowsHide: true, execArgv: [], env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const timer = setTimeout(() => { cleanup(); reject(new Error('Rodas daemon did not start within 15 seconds.')); }, 15000);
    const cleanup = () => { clearTimeout(timer); child.removeAllListeners(); if (child.connected) child.disconnect(); child.unref(); };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('exit', async () => { cleanup(); const winner = await discoverDaemon(); winner ? resolveReady(winner) : reject(new Error('Rodas daemon exited during startup.')); });
    child.once('message', async message => { cleanup(); if (message.error) { const winner = await discoverDaemon(); winner ? resolveReady(winner) : reject(new Error(message.error)); } else resolveReady(message); });
  });
}
export async function activeTasks() {
  const info = await discoverDaemon(); if (!info) return [];
  return (await (await daemonRequest(info, '/tasks')).json()).tasks;
}
export async function findActiveTask(id, cwd) {
  if (!id) return null;
  const info = await discoverDaemon(); if (!info) return null;
  const tasks = (await (await daemonRequest(info, '/tasks')).json()).tasks.filter(task => task.cwd === resolve(cwd) && ['running', 'waiting'].includes(task.status));
  const matches = id === 'latest' ? tasks.slice(-1) : tasks.filter(task => task.id.startsWith(id));
  if (matches.length > 1) throw new Error('Task ID is ambiguous. Run rodas tasks.');
  if (!matches.length) return null;
  const state = await (await daemonRequest(info, '/task/' + matches[0].id)).json();
  return { info, ...state };
}
export async function stopTask(id) {
  const info = await discoverDaemon(); if (!info) throw new Error('Rodas daemon is not running.');
  const tasks = (await (await daemonRequest(info, '/tasks')).json()).tasks.filter(task => task.id.startsWith(id || '') && ['running', 'waiting'].includes(task.status));
  if (!id || tasks.length !== 1) throw new Error('Choose a unique active task ID from rodas tasks.');
  await daemonRequest(info, '/task/' + tasks[0].id + '/control', { action: 'cancel' }); return tasks[0];
}
export async function manageDaemon(action = 'status') {
  if (!['start', 'stop', 'restart', 'status'].includes(action)) throw new Error('Use rodas daemon start|status|stop|restart.');
  let info = await discoverDaemon({ allowIncompatible: ['stop', 'restart'].includes(action) });
  if (action === 'status') return info ? 'Rodas daemon running · PID ' + info.pid + ' · ' + info.active + ' active tasks' : 'Rodas daemon is stopped.';
  if (info && ['stop', 'restart'].includes(action)) {
    await daemonRequest(info, '/shutdown', {});
    for (let attempt = 0; attempt < 150; attempt++) {
      await new Promise(done => setTimeout(done, 100));
      if (!(await discoverDaemon())) { info = null; break; }
    }
    if (info) throw new Error('Daemon is still stopping. Run rodas daemon status before starting another instance.');
  }
  if (action === 'stop') return 'Rodas daemon stopped. Active turns were cancelled and saved.';
  info = await ensureDaemon(); return 'Rodas daemon running · PID ' + info.pid;
}

export class DaemonTask {
  constructor(options, { existing, leases } = {}) {
    this.options = options; this.session = options.session; this.existing = existing; this.leases = leases;
    this.baseline = structuredClone(this.session); this.pending = []; this.responded = new Set(); this.updates = Promise.resolve();
    this.ready = this.initialize();
  }
  async initialize() {
    this.info = this.existing?.info || await ensureDaemon();
    if (!this.existing) {
      await this.leases?.release(this.session.id);
      try {
        const state = await (await daemonRequest(this.info, '/start', { profile: this.options.profile, credentials: runtimeCredentials(this.options.profile), session: this.session, cwd: this.options.cwd, prompt: this.options.prompt, mode: this.options.mode, maxSteps: this.options.maxSteps, noTools: this.options.noTools, compactOnly: this.options.compactOnly })).json();
        this.apply(state.session); this.seq = 0;
      } catch (error) { await this.leases?.acquire(this.session.id); throw error; }
    } else {
      this.seq = this.existing.seq;
      this.baseline = structuredClone(this.existing.session);
      const desired = structuredClone(this.session);
      const fields = {};
      for (const key of mutable) if (JSON.stringify(desired[key]) !== JSON.stringify(this.baseline[key])) fields[key] = desired[key] ?? null;
      this.pending.push(fields); this.apply(this.existing.session); this.pending.pop();
      if (Object.keys(fields).length) {
        const result = await (await daemonRequest(this.info, '/task/' + this.session.id + '/control', { action: 'patch', fields })).json(); this.apply(result.session);
      }
      if (this.existing.liveActivity) this.options.onActivity?.(this.existing.liveActivity);
      if (this.existing.liveThinking) this.options.onThinking?.(this.existing.liveThinking);
      if (this.existing.liveText) this.options.onText?.(this.existing.liveText);
    }
  }
  apply(snapshot) {
    this.baseline = structuredClone(snapshot);
    for (const key of mutable) if (!(key in snapshot)) delete this.session[key];
    Object.assign(this.session, snapshot);
    for (const fields of this.pending) for (const [key, value] of Object.entries(fields)) { if (value === null && ['goal', 'plan'].includes(key)) delete this.session[key]; else this.session[key] = structuredClone(value); }
    this.options.onSession?.(this.session);
  }
  async control(action, fields = {}) {
    await this.ready; return await (await daemonRequest(this.info, '/task/' + this.session.id + '/control', { action, ...fields })).json();
  }
  updateState(state) {
    const fields = {};
    for (const key of mutable) if (JSON.stringify(state[key]) !== JSON.stringify(this.baseline[key])) fields[key] = state[key] === undefined ? null : structuredClone(state[key]);
    if (!Object.keys(fields).length) return this.updates;
    this.pending.push(fields);
    const pending = this.updates.catch(() => {}).then(async () => {
      const result = await this.control('patch', { fields });
      this.pending.splice(this.pending.indexOf(fields), 1); this.apply(result.session);
    }).catch(error => { const index = this.pending.indexOf(fields); if (index >= 0) this.pending.splice(index, 1); throw error; });
    this.updates = pending; return pending;
  }
  detach() { this.detached = true; this.connection?.abort(); }
  async event(event) {
    if (event.seq) this.seq = event.seq;
    if (event.name === 'state') { this.apply(event.args[0]); return; }
    if (event.name === 'resync') { this.apply(event.args[0]); this.options.onResync?.(); if (event.args[3]) this.options.onActivity?.(event.args[3]); if (event.args[2]) this.options.onThinking?.(event.args[2]); if (event.args[1]) this.options.onText?.(event.args[1]); return; }
    if (event.name === 'done') { this.outcome = event.args[0]; return; }
    if (event.name === 'request') {
      const request = event.args[0]; if (this.responded.has(request.id) || this.detached) return;
      this.responded.add(request.id);
      const respond = async () => {
        if (this.detached || this.outcome) return;
        try {
          const value = request.kind === 'approve' ? await this.options.approve?.(...request.args) : await this.options.onAsk?.(request.args[0]);
          if (!this.detached && !this.outcome) await this.control('reply', { id: request.id, value: value ?? null });
        } catch (error) {
          if (this.detached || this.outcome) return;
          try { await this.control('reply', { id: request.id, error: error.message }); }
          catch (failure) { this.responded.delete(request.id); this.options.onConnection?.('Unable to submit answer: ' + failure.message); }
        }
      };
      this.questionJobs = (this.questionJobs || Promise.resolve()).then(respond);
      return;
    }
    if (event.name === 'request-resolved') return;
    this.options[event.name]?.(...event.args);
  }
  async run() {
    await this.ready;
    const abort = () => { this.control('cancel').catch(error => this.options.onConnection?.('Unable to request cancellation: ' + error.message)); };
    this.options.signal?.addEventListener('abort', abort, { once: true }); if (this.options.signal?.aborted) abort();
    this.options.onSubagentHub?.({ cancel: id => this.control('cancel-child', { id }).catch(() => {}), close: async ({ cancel } = {}) => { if (cancel) await this.control('cancel-children'); } });
    if (this.existing && this.options.prompt) {
      this.session.pendingMessages = [...(this.session.pendingMessages || []), { id: randomUUID(), text: this.options.prompt, timing: 'steer' }]; await this.updateState(this.session);
    }
    let disconnected = false, attempts = 0;
    try {
      while (!this.outcome && !this.detached) {
        try {
          this.connection = new AbortController();
          const response = await daemonRequest(this.info, '/task/' + this.session.id + '/events?after=' + (this.seq || 0), undefined, { signal: this.connection.signal });
          if (disconnected) { this.options.onConnection?.('Reconnected to the Rodas daemon. The task is still running.'); disconnected = false; }
          attempts = 0;
          const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
          try {
            while (!this.detached && !this.outcome) {
              const { value, done } = await reader.read(); if (done) break;
              buffer += decoder.decode(value, { stream: true }); let end;
              while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (line) await this.event(JSON.parse(line)); if (this.detached || this.outcome) break; }
            }
          } finally { await reader.cancel().catch(() => {}); }
          if (!this.outcome && !this.detached) throw new Error('Daemon event stream ended.');
        } catch (error) {
          if (this.detached) break;
          if (!disconnected) { this.options.onConnection?.('Disconnected from the Rodas daemon. Reconnecting; the task may still be running.'); disconnected = true; }
          if (++attempts > 30) throw new Error('Unable to reconnect to the daemon. Use rodas tasks or rodas --resume ' + this.session.id + '.');
          await new Promise(done => setTimeout(done, 500));
          const next = await discoverDaemon();
          if (next && next.token !== this.info.token) throw new Error('The Rodas daemon restarted. This turn was interrupted; use /retry to continue from saved context.');
        }
      }
      await this.updates;
      if (this.detached) return { detached: true };
      this.apply(this.outcome.session);
      if (this.outcome.error) throw new Error(this.outcome.error);
      return this.outcome.answer || {};
    } finally {
      this.options.signal?.removeEventListener('abort', abort); this.options.onSubagentHub?.(undefined);
      if (!this.detached) {
        await this.leases?.acquire(this.session.id);

        if (!this.outcome) { try { this.apply(await loadSession(this.session.id, this.options.profile, this.options.cwd)); } catch {} }
      }
    }
  }
}
