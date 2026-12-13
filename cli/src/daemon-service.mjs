import { createServer } from 'node:http';
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { atomicJson, VERSION, withRuntimeCredentials } from './config.mjs';
import { saveSession } from './session.mjs';
import { SessionLeases } from './session-lock.mjs';
import { runAgent } from './agent.mjs';
import { McpHub } from './mcp.mjs';
import { validateTaskMode } from './task-mode.mjs';
import { validateGoal } from './goals.mjs';
import { validatePlan } from './plan.mjs';
import { daemonPath, DAEMON_PROTOCOL, DAEMON_CAPABILITIES } from './daemon-client.mjs';
import { listenLoopback } from './loopback.mjs';

const daemonLeaseId = '00000000-0000-4000-8000-000000000009';
const leases = new SessionLeases(), tasks = new Map(), token = randomBytes(32).toString('hex');
const startingTasks = new Set();
const callbacks = ['onText', 'onThinking', 'onActivity', 'onTool', 'onResult', 'onDiagnostics', 'onPermissionStart', 'onPermissionEnd', 'onStep', 'onMcpStatus', 'onCompact', 'onContext', 'onSteering', 'onSkill', 'onHook', 'onGoal', 'onPlan', 'onSubagent', 'onBackground'];
let stopping = false, server;
const active = task => ['running', 'waiting'].includes(task.status);
const summary = task => ({ id: task.session.id, cwd: task.cwd, profile: task.session.profile, title: task.session.title || task.session.history.find(turn => turn.role === 'user')?.text?.slice(0, 70) || 'Rodas task', status: task.status, startedAt: task.startedAt, waiting: task.requests.size });
const state = task => ({ session: task.session, seq: task.seq, liveText: task.liveText || '', liveThinking: task.liveThinking || '', liveActivity: task.liveActivity || 'Waiting for provider', status: task.status, requests: [...task.requests.values()].map(item => item.request) });
function publish(task, name, args) {
  const event = { seq: ++task.seq, name, args }, text = JSON.stringify(event) + '\n';
  task.events.push({ seq: event.seq, text }); task.eventBytes += Buffer.byteLength(text);
  while (task.events.length > 2000 || task.eventBytes > 4_000_000 && task.events.length > 1) task.eventBytes -= Buffer.byteLength(task.events.shift().text);
  for (const stream of task.clients) { if (stream.writableLength > 8_000_000) stream.destroy(); else stream.write(text); }
}
function ask(task, kind, args) {
  task.controller.signal.throwIfAborted();
  return new Promise((resolveAnswer, reject) => {
    const request = { id: randomUUID(), kind, args, blocking: kind !== 'question' || args[0]?.wait !== false };
    task.requests.set(request.id, { request, resolve: resolveAnswer, reject });
    if (request.blocking) task.status = 'waiting';
    publish(task, 'request', [request]);
  });
}
async function runTask(task, options) {
  const mcp = new McpHub({ cwd: task.cwd }); let answer, failure;
  const persist = async session => { await saveSession(session); if (!session.streamDraft && session.history.at(-1)?.role === 'assistant') { task.liveText = ''; task.liveThinking = ''; } publish(task, 'state', [structuredClone(session)]); };
  try {
    let prompt = options.prompt;
    do {
      const callbacksForTask = Object.fromEntries(callbacks.map(name => [name, (...args) => publish(task, name, args)]));
      callbacksForTask.onText = text => { task.liveThinking = ''; task.liveText = (task.liveText || '') + text; publish(task, 'onText', [text]); };
      callbacksForTask.onThinking = text => { if (!task.liveText) task.liveThinking = ((task.liveThinking || '') + text).slice(-12000); publish(task, 'onThinking', [text]); };
      callbacksForTask.onActivity = label => {
        task.liveActivity = label;
        task.status = label === 'Waiting for your answer' || [...task.requests.values()].some(item => item.request.blocking) ? 'waiting' : 'running';
        publish(task, 'onActivity', [label]);
      };
      callbacksForTask.onDiagnostics = diagnostics => {
          if (diagnostics.resetOutput) { task.liveText = ''; task.liveThinking = ''; }
        if (diagnostics.retry) { const retry = diagnostics.retry; task.liveActivity = 'Retry ' + retry.attempt + '/' + retry.maxRetries + (retry.status ? ' after HTTP ' + retry.status : '') + ' in ' + (retry.delayMs / 1000).toFixed(1) + 's'; }
        publish(task, 'onDiagnostics', [diagnostics]);
      };
      callbacksForTask.onStep = step => { task.liveText = ''; task.liveThinking = ''; task.liveActivity = 'Waiting for provider'; publish(task, 'onStep', [step]); };
      answer = await runAgent({ ...options, prompt, ...callbacksForTask, session: task.session, cwd: task.cwd, mcp, persist, getMode: () => task.session.permission || options.mode || 'ask', signal: task.controller.signal,
        onSubagentHub: hub => { task.hub = hub; },
        approve: (...args) => ask(task, 'approve', args), onAsk: question => ask(task, 'question', [question]),
        takeSteering: () => { const messages = (task.session.pendingMessages || []).filter(item => item.timing === 'steer'); for (const item of messages) task.consumed.add(item.id); task.session.pendingMessages = (task.session.pendingMessages || []).filter(item => item.timing !== 'steer'); return messages; },
        hasSteering: () => (task.session.pendingMessages || []).some(item => item.timing === 'steer'),
      });
      if (options.compactOnly || task.controller.signal.aborted) break;
      const next = task.session.pendingMessages?.shift();
      if (!next) break; task.consumed.add(next.id); prompt = next.text;
      publish(task, 'onSteering', [next]);
    } while (true);
  } catch (error) { failure = error.message; }
  finally {
    for (const item of task.requests.values()) item.reject(new Error('Task ended.')); task.requests.clear();
    try { await mcp.close(); } catch (error) { failure ||= error.message; }
    try { await saveSession(task.session); } catch (error) { failure ||= 'Unable to save task: ' + error.message; }
    try { await leases.release(task.session.id); } catch (error) { failure ||= error.message; }
    task.status = task.controller.signal.aborted ? 'cancelled' : failure ? 'error' : 'complete';
    task.outcome = { session: structuredClone(task.session), answer, error: failure };
    publish(task, 'done', [task.outcome]);
    for (const stream of task.clients) stream.end(); task.clients.clear();
    const finished = [...tasks.values()].filter(item => !active(item));
    for (const old of finished.slice(0, Math.max(0, finished.length - 20))) tasks.delete(old.session.id);
  }
}
function cancel(task, reason = 'Cancelled by user') {
  task.controller.abort(new Error(reason));
  for (const item of task.requests.values()) item.reject(new Error(reason)); task.requests.clear();
}
async function patch(task, fields) {
  const allowed = ['permission', 'taskMode', 'subagentPermission', 'goal', 'plan', 'skills', 'disabledSkills', 'pendingMessages'];
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).some(key => !allowed.includes(key))) throw new Error('Invalid task control fields.');
  if (fields.pendingMessages === null) fields.pendingMessages = [];
  if ('permission' in fields && !['ask', 'read-only', 'auto-edit', 'full-access'].includes(fields.permission)) throw new Error('Invalid permission mode.');
  if ('taskMode' in fields) validateTaskMode(fields.taskMode);
  if ('subagentPermission' in fields && !['disabled', 'read-only', 'auto-edit'].includes(fields.subagentPermission)) throw new Error('Invalid subagent permission.');
  if ('goal' in fields) validateGoal(fields.goal || undefined);
  if ('plan' in fields) validatePlan(fields.plan || undefined);
  if ('pendingMessages' in fields && (!Array.isArray(fields.pendingMessages) || fields.pendingMessages.length > 100 || fields.pendingMessages.some(item => typeof item.id !== 'string' || typeof item.text !== 'string' || item.text.length > 100000 || !['steer', 'after'].includes(item.timing)))) throw new Error('Invalid message queue.');
  for (const key of ['skills', 'disabledSkills']) if (key in fields && fields[key] !== null && (!Array.isArray(fields[key]) || fields[key].some(item => typeof item !== 'string'))) throw new Error('Invalid skill selection.');
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete task.session[key];
    else task.session[key] = key === 'pendingMessages' ? value.filter(item => !task.consumed.has(item.id)) : value;
  }
  if (task.session.subagentPermission === 'disabled') await task.hub?.close({ cancel: true });
  await saveSession(task.session); publish(task, 'state', [structuredClone(task.session)]);
}
async function body(req) {
  let text = ''; for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > 12_000_000) throw new Error('Daemon request exceeds 12 MB.'); }
  return text ? JSON.parse(text) : {};
}
const json = (res, value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
async function shutdown() {
  if (stopping) return; stopping = true;
  const emergency = setTimeout(() => process.exit(1), 15000); emergency.unref();
  for (const task of tasks.values()) if (active(task)) cancel(task, 'Rodas daemon stopped by user');
  await Promise.allSettled([...tasks.values()].map(task => task.job));
  await leases.close();
  try { const current = JSON.parse(await readFile(daemonPath(), 'utf8')); if (current.token === token) await rm(daemonPath(), { force: true }); } catch {}
  server.closeAllConnections(); await new Promise(done => server.close(done)); clearTimeout(emergency); process.exit(0);
}
async function start() {
  await leases.acquire(daemonLeaseId);
  server = createServer(async (req, res) => {
    try {
      const provided = Buffer.from(req.headers.authorization || ''), expected = Buffer.from('Bearer ' + token);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return json(res, { error: 'Unauthorized' }, 401);
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') return json(res, { protocol: DAEMON_PROTOCOL, capabilities: DAEMON_CAPABILITIES, version: VERSION, pid: process.pid, active: [...tasks.values()].filter(active).length });
      if (req.method === 'GET' && url.pathname === '/tasks') return json(res, { tasks: [...tasks.values()].map(summary) });
      if (req.method === 'POST' && url.pathname === '/shutdown') { json(res, { stopping: true }); setImmediate(() => shutdown().catch(() => process.exit(1))); return; }
      if (req.method === 'POST' && url.pathname === '/start') {
        if (stopping) throw new Error('Rodas daemon is stopping.');
        const options = await body(req), session = options.session;
        options.profile = withRuntimeCredentials(options.profile, options.credentials); delete options.credentials;
        if (stopping) throw new Error('Rodas daemon is stopping.');
        if (!session || !/^[a-f0-9-]{36}$/.test(session.id) || !Array.isArray(session.history) || typeof options.cwd !== 'string' || !options.profile?.model || !Number.isInteger(options.maxSteps) || options.maxSteps < 1 || options.maxSteps > 1000) throw new Error('Invalid task initialization.');
        if (startingTasks.has(session.id) || active(tasks.get(session.id) || {})) throw new Error('This task is already running. Resume it instead.');
        if ([...tasks.values()].filter(active).length + startingTasks.size >= 8) throw new Error('Daemon limit reached (8 active tasks).');
        validateTaskMode(session.taskMode);
        startingTasks.add(session.id);
        try { await leases.acquire(session.id); } finally { startingTasks.delete(session.id); }
        if (stopping) { await leases.release(session.id); throw new Error('Rodas daemon is stopping.'); }
        const task = { session, cwd: resolve(options.cwd), status: 'running', startedAt: new Date().toISOString(), controller: new AbortController(), clients: new Set(), events: [], eventBytes: 0, seq: 0, requests: new Map(), consumed: new Set() };
        tasks.set(session.id, task); json(res, state(task));
        task.job = runTask(task, options); return;
      }
      const match = /^\/task\/([a-f0-9-]{36})(?:\/(events|control))?$/.exec(url.pathname), task = match && tasks.get(match[1]);
      if (!task) return json(res, { error: 'Task is unavailable in this daemon. Resume its saved conversation.' }, 404);
      if (!match[2] && req.method === 'GET') return json(res, state(task));
      if (match[2] === 'events' && req.method === 'GET') {
        const after = Number(url.searchParams.get('after') || 0); if (!Number.isInteger(after) || after < 0) throw new Error('Invalid event cursor.');
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' }); res.flushHeaders();
        if (task.events.length && after < task.events[0].seq - 1) {
          res.write(JSON.stringify({ seq: task.seq, name: 'resync', args: [task.session, task.liveText || '', task.liveThinking || '', task.liveActivity || 'Waiting for provider'] }) + '\n');
          for (const pending of task.requests.values()) res.write(JSON.stringify({ name: 'request', args: [pending.request] }) + '\n');
          if (task.outcome) res.write(JSON.stringify({ name: 'done', args: [task.outcome] }) + '\n');
        } else {
          for (const event of task.events) if (event.seq > after) res.write(event.text);

          for (const pending of task.requests.values()) res.write(JSON.stringify({ name: 'request', args: [pending.request] }) + '\n');
          if (task.outcome && after >= task.seq) res.write(JSON.stringify({ name: 'done', args: [task.outcome] }) + '\n');
        }
        if (!active(task)) { res.end(); return; }
        task.clients.add(res); res.on('close', () => task.clients.delete(res)); return;
      }
      if (match[2] === 'control' && req.method === 'POST') {
        const control = await body(req);
        if (!active(task)) throw new Error('Task has finished. Resume its saved conversation.');
        if (control.action === 'cancel') cancel(task);
        else if (control.action === 'patch') await patch(task, control.fields);
        else if (control.action === 'cancel-child') task.hub?.cancel(control.id);
        else if (control.action === 'cancel-children') await task.hub?.close({ cancel: true });
        else if (control.action === 'reply') {
          const pending = task.requests.get(control.id); if (!pending) throw new Error('Question is no longer pending.');
          if (pending.request.kind === 'approve' ? typeof control.value !== 'boolean' && !control.error : !control.error && control.value !== null && (typeof control.value !== 'string' || control.value.length > 20000)) throw new Error('Invalid answer.');
          task.requests.delete(control.id); task.status = [...task.requests.values()].some(item => item.request.blocking) ? 'waiting' : 'running';
          publish(task, 'request-resolved', [{ id: control.id, status: task.status }]);
          control.error ? pending.reject(new Error(control.error)) : pending.resolve(control.value);
        } else throw new Error('Unknown daemon control.');
        return json(res, state(task));
      }
      json(res, { error: 'Unknown daemon endpoint.' }, 404);
    } catch (error) { if (!res.headersSent) json(res, { error: error.message }, 400); else res.end(); }
  });
  await listenLoopback(server);
  const info = { port: server.address().port, token, pid: process.pid, protocol: DAEMON_PROTOCOL, capabilities: DAEMON_CAPABILITIES, version: VERSION };
  await atomicJson(daemonPath(), info);
  process.send?.(info); process.on('disconnect', () => {});
  process.on('SIGINT', () => shutdown().catch(() => process.exit(1))); process.on('SIGTERM', () => shutdown().catch(() => process.exit(1)));
  const heartbeat = setInterval(() => { for (const task of tasks.values()) for (const stream of task.clients) stream.write('\n'); }, 10000); heartbeat.unref();
}
start().catch(async error => { process.send?.({ error: error.message }); await leases.close().catch(() => {}); process.exit(1); });
