import { randomUUID } from 'node:crypto';
import { join, resolve, dirname, parse } from 'node:path';
import { readdir, writeFile, mkdir, copyFile, unlink, rm } from 'node:fs/promises';
import { atomicJson, readJson, dataDir } from './config.mjs';
import { WorkspaceTools } from './tools.mjs';
import { validateGoal } from './goals.mjs';
import { validatePlan } from './plan.mjs';
import { validateSubagents } from './subagents.mjs';
import { recoverSession } from './recovery.mjs';
import { validateTaskMode } from './task-mode.mjs';
import { answerForTurn } from './recovery.mjs';
import { validateSession } from './session-validation.mjs';
import { migrateDocument } from './migrations.mjs';
import { redact } from './diagnostics.mjs';

export function switchSessionProfile(session, profile) {
  const source = session.protocol;
  const translate = history => history.map(turn => {
    if (turn.role !== 'assistant') return structuredClone(turn);
    const answer = answerForTurn(source, turn);
    const text = turn.text || answer.text || (answer.calls.length ? '' : '[Previous assistant turn contained only model-specific reasoning.]');
    const calls = answer.calls;
    let native;
    if (profile.protocol === 'gemini') native = { role: 'model', parts: [...(text ? [{ text }] : []), ...calls.map(call => ({ functionCall: { id: call.id, name: call.name, args: call.arguments }, thoughtSignature: 'skip_thought_signature_validator' }))] };
    else if (profile.protocol === 'gemini-interactions') native = [...(text ? [{ type: 'model_output', content: [{ type: 'text', text }] }] : []), ...calls.map(call => ({ type: 'function_call', id: call.id, name: call.name, arguments: call.arguments }))];
    else if (profile.protocol === 'messages') native = [...(text ? [{ type: 'text', text }] : []), ...calls.map(call => ({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments }))];
    else if (profile.protocol === 'responses') native = [...(text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }] : []), ...calls.map(call => ({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) }))];
    else native = { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) };

    return { ...turn, text, native };
  });
  return { ...session, profile: profile.name, protocol: profile.protocol, model: profile.model, history: translate(session.history), context: undefined };
}
export function newSession(profile, cwd) { return { version: 1, id: randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cwd: resolve(cwd), profile: profile.name, protocol: profile.protocol, model: profile.model, history: [], usage: { input: 0, output: 0 } }; }
const pendingSaves = new Map();
export async function saveSession(session) {
  session.updatedAt = new Date().toISOString();
  const path = join(dataDir(), 'sessions', `${session.id}.json`), snapshot = structuredClone(session);
  const previous = pendingSaves.get(path) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => atomicJson(path, snapshot));
  pendingSaves.set(path, pending);
  try { await pending; } finally { if (pendingSaves.get(path) === pending) pendingSaves.delete(path); }
}
export async function listSessions() {
  let files; try { files = await readdir(join(dataDir(), 'sessions')); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const sessions = [];
  for (const file of files.filter(f => /^[a-f0-9-]{36}\.json$/.test(f))) {
    try { const session = await readJson(join(dataDir(), 'sessions', file)); sessions.push({ id: session.id, updatedAt: session.updatedAt, cwd: session.cwd, chatOnly: session.chatOnly === true, profile: session.profile, protocol: session.protocol, model: session.model, title: session.title || session.history.find(t => t.role === 'user')?.text?.slice(0, 70) || 'Empty session' }); } catch {}
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export async function deleteSession(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID.');
  const path = join(dataDir(), 'sessions', id + '.json');
  await pendingSaves.get(path);
  await unlink(path);
  await rm(join(dataDir(), 'checkpoints', id), { recursive: true, force: true });
}
export async function loadSession(id, profile, cwd, { leases } = {}) {
  const sessions = (await listSessions()).filter(s => s.cwd === resolve(cwd));
  const matches = id === 'latest' ? sessions.slice(0, 1) : sessions.filter(s => s.id.startsWith(id));
  if (matches.length !== 1) throw new Error('Session ID is missing or ambiguous for this workspace. Run rodas sessions.');
  await leases?.acquire(matches[0].id);
  const sessionPath = join(dataDir(), 'sessions', `${matches[0].id}.json`);
  const session = await migrateDocument(sessionPath, await readJson(sessionPath), validateSession);
  if (session.version !== 1 || !Array.isArray(session.history)) throw new Error('Invalid session format.');
  validateGoal(session.goal);
  validatePlan(session.plan); validateSubagents(session);
  validateTaskMode(session.taskMode);
  if (session.permission !== undefined && !['ask', 'read-only', 'auto-edit', 'full-access'].includes(session.permission)) throw new Error('Invalid saved session permission mode.');
  if (session.protocol !== profile.protocol || session.profile !== profile.name || session.model !== profile.model) throw new Error(`Resume with profile ${session.profile}, model ${session.model}, and protocol ${session.protocol}. Use /new to start with another configuration.`);
  if (recoverSession(session)) await saveSession(session);
  return session;
}
export async function forkSession(session, title) {
  const branch = { ...structuredClone(session), id: randomUUID(), parentId: session.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  branch.title = title || `${session.title || 'Conversation'} (fork)`;
  if (branch.checkpoints?.length) {
    if (!/^[a-f0-9-]{36}$/.test(session.id)) throw new Error('Invalid session ID.');
    const target = join(dataDir(), 'checkpoints', branch.id);
    await mkdir(target, { recursive: true, mode: 0o700 });
    for (const entry of branch.checkpoints) {
      if (!/^[a-f0-9-]{36}$/.test(entry.id)) throw new Error('Invalid checkpoint ID.');
      await copyFile(join(dataDir(), 'checkpoints', session.id, entry.id + '.json'), join(target, entry.id + '.json'));
    }
  }
  await saveSession(branch); return branch;
}
export function sessionMarkdown(session, { secrets = [] } = {}) {
  const lines = [`# ${session.title || 'Rodas conversation'}`, '', `Provider: ${session.profile} · Model: ${session.model}`, `Session: ${session.id}`, ''];
  const history = [...(session.compactions || []).flatMap(item => item.history), ...session.history].filter(turn => !turn.compacted);
  for (const turn of history) {
    if (turn.interruptedResponse) {
      lines.push('## Interrupted response saved', '', turn.interruptedResponse.text || '(No response text)', '', turn.interruptedResponse.reason || '', '');
      if (turn.interruptedResponse.thinking) lines.push('### Partial thinking', '', turn.interruptedResponse.thinking, '');
      continue;
    }
    const text = String(turn.text || '');
    if (turn.role === 'assistant' && !text) continue;
    lines.push(`## ${turn.role === 'user' ? 'You' : turn.role === 'assistant' ? 'Rodas' : `Tool: ${turn.name || 'result'}`}`, '');
    if (turn.role === 'tool') { const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(match => match[0].length + 1))); lines.push(fence + 'text', text, fence, ''); }
    else lines.push(text, '');
    if (turn.change) { const diff = turn.change.diff; const fence = '`'.repeat(Math.max(3, ...[...diff.matchAll(/`+/g)].map(match => match[0].length + 1))); lines.push(`${turn.change.path} (+${turn.change.added} -${turn.change.removed})`, '', fence + 'diff', diff, fence, ''); }
  }
  if (session.plan?.length) lines.push('## Plan', '', ...session.plan.map(step => '- [' + (step.status === 'complete' ? 'x' : ' ') + '] ' + step.title + ' (' + step.status + ')'), '');
  for (const child of session.subagents || []) {
    lines.push('## Subagent: ' + child.name, '', 'Status: ' + child.status, '', child.task, '', child.report || child.error || '', '');
  }
  return redact(lines.join('\n'), secrets);
}
export async function exportSession(session, cwd, file = `rodas-${session.id.slice(0, 8)}.md`, { allowOutsideWorkspace = false, secrets = [] } = {}) {
  if (!/\.md$/i.test(file)) throw new Error('Choose a Markdown file ending in .md.');
  const absolute = resolve(cwd, file);
  const path = await new WorkspaceTools({ cwd: allowOutsideWorkspace ? parse(absolute).root : cwd }).path(absolute, { writing: true });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, sessionMarkdown(session, { secrets }), { flag: 'wx', mode: 0o600 });
  return path;
}
