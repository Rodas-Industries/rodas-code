import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { atomicJson, dataDir, readJson } from './config.mjs';

export const HOOK_EVENTS = ['task.start', 'tool.before', 'tool.after', 'task.end', 'task.error'];
export const hooksPath = () => join(dataDir(), 'hooks.json');
export async function loadHooks() {
  const config = await readJson(hooksPath(), { version: 1, hooks: [] });
  if (config.version !== 1 || !Array.isArray(config.hooks) || config.hooks.length > 100 || config.hooks.some(hook => !HOOK_EVENTS.includes(hook.event) || typeof hook.command !== 'string' || !hook.command.trim() || hook.command.length > 8000 || typeof hook.enabled !== 'boolean' || !Number.isInteger(hook.timeoutMs) || hook.timeoutMs < 100 || hook.timeoutMs > 120000)) throw new Error('Invalid hooks configuration.');
  return config;
}
export async function manageHooks(value = '') {
  const config = await loadHooks();
  const [action = 'list', argument, ...rest] = value.trim().split(/\s+/).filter(Boolean);
  if (action === 'list') return 'Hooks: ' + hooksPath() + '\n' + (config.hooks.map((hook, index) => (index + 1) + '. ' + (hook.enabled ? 'on' : 'off') + ' · ' + hook.event + ' · ' + hook.command).join('\n') || 'No hooks. Use /hooks add <event> <shell command>.');
  if (action === 'add') {
    if (!HOOK_EVENTS.includes(argument) || !rest.length) throw new Error('Use /hooks add <' + HOOK_EVENTS.join('|') + '> <shell command>.');
    if (config.hooks.length >= 100) throw new Error('Maximum 100 hooks.');
    const command = value.trim().match(/^add\s+\S+\s+([\s\S]+)$/)[1];
    if (command.length > 8000) throw new Error('Hook command exceeds 8000 characters.');
    config.hooks.push({ event: argument, command, enabled: true, timeoutMs: 10000 });
  } else if (['enable', 'disable', 'remove'].includes(action)) {
    const index = Number(argument) - 1;
    if (!Number.isInteger(index) || !config.hooks[index] || rest.length) throw new Error('Choose a hook number from /hooks list.');
    if (action === 'remove') config.hooks.splice(index, 1); else config.hooks[index].enabled = action === 'enable';
  } else throw new Error('Use /hooks [list|add|enable|disable|remove].');
  await atomicJson(hooksPath(), config); return 'Hooks saved. Changes apply to the next task.';
}
export function runHook(command, payload, { cwd, signal, timeoutMs = 10000 } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '', failure;
    const stop = error => {
      if (failure) return;
      failure = error;
      if (!child.pid) return;
      if (process.platform === 'win32') { const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }); killer.on('error', () => child.kill()); killer.on('close', code => { if (code) child.kill(); }); }
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); } }
    };
    const abort = () => stop(signal.reason || new Error('Hook cancelled'));
    const timer = setTimeout(() => stop(new Error('Hook timed out after ' + timeoutMs + 'ms')), timeoutMs);
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', chunk => { if (failure) return; output += chunk; if (Buffer.byteLength(output) > 64000) stop(new Error('Hook output exceeded 64 KB')); }); }
    child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(payload) + '\n');
    child.on('error', error => { cleanup(); reject(error); });
    child.on('close', (code, termination) => { cleanup(); if (failure) reject(failure); else if (code !== 0) reject(new Error('Hook exited ' + (termination || code) + ': ' + output.slice(0, 2000))); else resolve(output.slice(0, 64000)); });
  });
}
export class HookRunner {
  constructor({ cwd, hooks = [], permit, signal, onHook = () => {} }) { Object.assign(this, { cwd, hooks, permit, signal, onHook }); }
  async emit(event, payload) {
    for (const hook of this.hooks.filter(hook => hook.enabled && hook.event === event)) {
      this.signal?.throwIfAborted();
      try {
        await this.permit('shell', 'Hook ' + event + ': ' + hook.command);
        const output = await runHook(hook.command, { ...payload, event, cwd: this.cwd }, { cwd: this.cwd, signal: this.signal, timeoutMs: hook.timeoutMs });
        this.onHook({ event, output });
      } catch (error) { this.onHook({ event, error: error.message }); throw error; }
    }
  }
}
