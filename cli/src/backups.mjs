import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { atomicJson, dataDir } from './config.mjs';
import { validateSession } from './session-validation.mjs';
import { recoverSession } from './recovery.mjs';
import { saveSession } from './session.mjs';
import { redact } from './diagnostics.mjs';

export const BACKUP_LIMIT = 64 * 1024 * 1024;
const digest = payload => createHash('sha256').update(JSON.stringify(payload)).digest('hex');

export async function conversationBackup(session, { secrets = [] } = {}) {
  validateSession(session);
  const checkpoints = [];
  for (const entry of session.checkpoints || []) {
    if (!/^[a-f0-9-]{36}$/.test(entry.id)) throw new Error('Invalid checkpoint ID.');
    const path = join(dataDir(), 'checkpoints', session.id, entry.id + '.json');
    if ((await stat(path)).size > BACKUP_LIMIT) throw new Error('Checkpoint exceeds backup size limit.');
    checkpoints.push({ id: entry.id, data: JSON.parse(await readFile(path, 'utf8')) });
  }
  const payload = redact({ session: structuredClone(session), checkpoints }, secrets);
  const backup = { format: 'rodas-conversation', version: 1, createdAt: new Date().toISOString(), digest: digest(payload), payload };
  if (Buffer.byteLength(JSON.stringify(backup)) > BACKUP_LIMIT) throw new Error('Conversation exceeds backup size limit (64 MB).');
  return backup;
}

export function validateBackup(backup) {
  if (!backup || backup.format !== 'rodas-conversation' || backup.version !== 1 || !backup.payload || backup.digest !== digest(backup.payload)) throw new Error('Invalid backup or checksum mismatch.');
  validateSession(backup.payload.session);
  const checkpoints = backup.payload.checkpoints;
  if (!Array.isArray(checkpoints) || checkpoints.some(item => !item || !/^[a-f0-9-]{36}$/.test(item.id) || !item.data || typeof item.data !== 'object' || item.data.version !== 1 || item.data.id !== item.id || typeof item.data.path !== 'string' || !(item.data.before === null || typeof item.data.before === 'string') || !(item.data.afterHash === null || /^[a-f0-9]{64}$/.test(item.data.afterHash)))) throw new Error('Invalid backup checkpoints.');
  if (new Set(checkpoints.map(item => item.id)).size !== checkpoints.length) throw new Error('Duplicate backup checkpoint.');
  for (const entry of backup.payload.session.checkpoints || []) if (!checkpoints.some(item => item.id === entry.id)) throw new Error('Backup is missing checkpoint data.');
  return backup.payload;
}

export async function readBackup(path) {
  if ((await stat(path)).size > BACKUP_LIMIT) throw new Error('Backup exceeds size limit (64 MB).');
  const source = await readFile(path, 'utf8');
  const backup = JSON.parse(source, (key, value) => {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Unsafe backup property.');
    return value;
  });
  validateBackup(backup);
  return backup;
}

export async function importBackup(backup, cwd) {
  const payload = structuredClone(validateBackup(backup));
  const session = payload.session;
  session.importedFrom = session.id;
  session.id = randomUUID();
  session.cwd = resolve(cwd);
  session.importedPermission = session.permission || 'ask';
  session.permission = 'ask';
  session.subagentPermission = 'disabled';
  session.pendingMessages = [];
  session.createdAt = new Date().toISOString();
  recoverSession(session);
  if (session.goal?.status === 'active') session.goal.status = 'paused';
  delete session.context;
  const directory = join(dataDir(), 'checkpoints', session.id);
  if (payload.checkpoints.length) await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const entry of payload.checkpoints) await atomicJson(join(directory, entry.id + '.json'), { ...entry.data, cwd: session.cwd });
  await saveSession(session);
  return session;
}
