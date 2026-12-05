import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { atomicJson, dataDir, readJson } from './config.mjs';

export const HOOK_CATALOG = [
  { name: 'SessionStart', description: 'When a conversation is opened or resumed', aliases: ['session.start'] },
  { name: 'SessionEnd', description: 'Before leaving or disconnecting from a conversation', aliases: ['session.end'] },
  { name: 'UserPromptSubmit', description: 'Before a submitted message reaches the model', aliases: ['prompt.submit'] },
  { name: 'PreToolUse', description: 'Before a tool executes', aliases: ['tool.before'] },
  { name: 'PermissionRequest', description: 'Before asking the user for tool approval', aliases: ['permission.request'] },
  { name: 'PostToolUse', description: 'After a tool result has been saved', aliases: ['tool.after'] },
  { name: 'PreModelRequest', description: 'Before a model request, including compaction', aliases: ['model.before'] },
  { name: 'PostModelRequest', description: 'After a model request succeeds or fails', aliases: ['model.after'] },
  { name: 'PreCompact', description: 'Before context compaction', aliases: ['compact.before'] },
  { name: 'PostCompact', description: 'After compacted context has been saved', aliases: ['compact.after'] },
  { name: 'SubagentStart', description: 'Before an authorized subagent begins work', aliases: ['subagent.start'] },
  { name: 'SubagentStop', description: 'After a subagent finishes, fails, or is cancelled', aliases: ['subagent.stop'] },
  { name: 'Stop', description: 'Before a task finishes successfully', aliases: ['task.end'] },
  { name: 'Interrupt', description: 'When the user cancels a running task', aliases: ['task.interrupt'] },
  { name: 'TaskStart', description: 'When a task starts, including continuation', aliases: ['task.start'] },
  { name: 'TaskError', description: 'When a task fails, excluding cancellation', aliases: ['task.error'] },
];
export const HOOK_EVENTS = HOOK_CATALOG.flatMap(item => [item.name, ...item.aliases]);
export const HOOK_CLEANUP_TIMEOUT_MS = process.platform === 'win32' ? 5000 : 2000;
export const canonicalHookEvent = event => HOOK_CATALOG.find(item => item.name === event || item.aliases.includes(event))?.name;
export function hookSummary(hooks = []) {
  const rows = HOOK_CATALOG.map(item => {
    const installed = hooks.filter(hook => canonicalHookEvent(hook.event) === item.name);
    return [item.name, String(installed.length), String(installed.filter(hook => hook.enabled).length), item.description];
  });
  return [['Event', 'Installed', 'Active', 'Description'], ...rows].map(row => row.map((cell, index) => index < 3 ? cell.padEnd([22, 11, 8][index]) : cell).join('')).join('\n');
}
export const hooksPath = () => join(dataDir(), 'hooks.json');
export async function loadHooks() {
  const config = await readJson(hooksPath(), { version: 1, hooks: [] });
  if (!config || config.version !== 1 || !Array.isArray(config.hooks) || config.hooks.length > 100 || config.hooks.some(hook => !hook || !HOOK_EVENTS.includes(hook.event) || typeof hook.command !== 'string' || !hook.command.trim() || hook.command.length > 8000 || typeof hook.enabled !== 'boolean' || !Number.isInteger(hook.timeoutMs) || hook.timeoutMs < 100 || hook.timeoutMs > 120000)) throw new Error('Invalid hooks configuration.');
  return config;
}
export async function manageHooks(value = '', { ui } = {}) {
  const config = await loadHooks();
  let [action = 'list', argument, ...rest] = value.trim().split(/\s+/).filter(Boolean);
  if (action === 'add' && ui) {
    if (!argument && ui.select) {
      argument = await ui.select('Hook event', HOOK_CATALOG.map(item => ({ value: item.name, label: item.name, description: item.description })));
      if (argument == null) return 'Hook setup cancelled.';
    }
    if (HOOK_EVENTS.includes(argument) && !rest.length && ui.question) {
      const command = await ui.question('Shell command to run in the workspace: ');
      if (command == null || !command.trim()) return 'Hook setup cancelled.';
      value = 'add ' + argument + ' ' + command.trim(); rest = [command.trim()];
    }
  }
  if (action === 'list' || action === 'events') {
    if (argument || rest.length) throw new Error('Use /hooks list or /hooks events.');
    return 'Hooks: ' + hooksPath() + '\n\n' + hookSummary(config.hooks) + '\n\n' + (action === 'events' ? '' : (config.hooks.map((hook, index) => (index + 1) + '. ' + (hook.enabled ? 'on' : 'off') + ' · ' + canonicalHookEvent(hook.event) + ' · ' + hook.command).join('\n') || 'No hooks installed.') + '\n') + 'Use /hooks add <event> <shell command>. Active counts mean enabled; permission mode still applies.';
  }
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
  } else throw new Error('Use /hooks [list|events|add|enable|disable|remove].');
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
  async emit(event, payload, { signal = this.signal, permit = this.permit } = {}) {
    const name = canonicalHookEvent(event);
    if (!name) throw new Error('Unknown hook event: ' + event);
    for (const hook of this.hooks.filter(hook => hook.enabled && canonicalHookEvent(hook.event) === name)) {
      signal?.throwIfAborted();
      try {
        await permit('shell', 'Hook ' + name + ': ' + hook.command);
        const output = await runHook(hook.command, { ...payload, event: hook.event, hookEventName: name, cwd: this.cwd }, { cwd: this.cwd, signal, timeoutMs: hook.timeoutMs });
        this.onHook({ event: hook.event, hookEventName: name, output });
      } catch (error) { this.onHook({ event: hook.event, hookEventName: name, error: error.message }); throw error; }
    }
  }
}
