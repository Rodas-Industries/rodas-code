import { randomUUID, createHash } from 'node:crypto';
import { readFile, mkdir, rename, writeFile, rm, stat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { atomicJson, dataDir, readJson } from './config.mjs';
const digest = text => text === null ? null : createHash('sha256').update(text).digest('hex');
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
export async function atomicText(file, content) {
  const temporary = join(dirname(file), '.rodas-' + randomUUID() + '.tmp');
  let mode = 0o600; try { mode = (await stat(file)).mode & 0o777; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { await writeFile(temporary, content, { encoding: 'utf8', mode, flag: 'wx' }); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }); }
}
export class CheckpointStore {
  constructor({ session, cwd, persist }) { Object.assign(this, { session, cwd, persist }); }
  file(id) { if (!validId(this.session.id) || !validId(id)) throw new Error('Invalid checkpoint ID.'); return join(dataDir(), 'checkpoints', this.session.id, id + '.json'); }
  async capture(path, before, after) {
    const id = randomUUID(), record = { version: 1, id, cwd: await realpath(this.cwd), path, before, afterHash: digest(after), status: 'pending', at: new Date().toISOString() };
    await atomicJson(this.file(id), record);
    (this.session.checkpoints ||= []).push({ id, path, status: 'pending', at: record.at });
    await this.persist(this.session);
    return id;
  }
  async committed(id) { const entry = this.session.checkpoints.find(item => item.id === id); if (entry) { entry.status = 'applied'; await this.persist(this.session); } }
  list() { return (this.session.checkpoints || []).slice(-20).reverse().map(item => item.id.slice(0, 8) + ' · ' + item.path + ' · ' + item.status).join('\n') || 'No file checkpoints. Built-in writes and edits create checkpoints automatically.'; }
  async undo(tools, id) {
    const available = (this.session.checkpoints || []).filter(item => ['applied', 'pending'].includes(item.status));
    const matches = id ? available.filter(item => item.id.startsWith(id)) : available.slice(-1);
    if (matches.length !== 1) throw new Error('Choose a unique checkpoint ID from /checkpoints.');
    const entry = matches[0], record = await readJson(this.file(entry.id));
    if (record.version !== 1 || typeof record.cwd !== 'string' || record.path !== entry.path || !(record.before === null || typeof record.before === 'string')) throw new Error('Invalid checkpoint.');
    if (await realpath(record.cwd) !== await realpath(this.cwd)) throw new Error('Invalid checkpoint.');
    const file = await tools.path(record.path, { writing: true });
    let current = null; try { current = (await tools.text(record.path)).text; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (digest(current) !== record.afterHash) throw new Error('File changed since this checkpoint. Undo refused to preserve newer work.');
    await tools.permit('write', 'Undo Rodas edit: ' + record.path);
    await tools.path(record.path, { writing: true });
    let recheck = null; try { recheck = await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (digest(recheck) !== record.afterHash) throw new Error('File changed while awaiting approval. Undo refused.');
    if (record.before === null) await rm(file); else { await mkdir(dirname(file), { recursive: true }); await atomicText(file, record.before); }
    entry.status = 'undone'; await this.persist(this.session);
    return 'Restored ' + record.path + '. Conversation retained; tell Rodas about the undo before continuing.';
  }
}
