import { open, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDir } from './config.mjs';
export class SessionLeases {
  constructor() { this.held = new Map(); }
  async acquire(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID.');
    if (this.held.has(id)) return;
    const directory = join(dataDir(), 'locks'); await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, id + '.lock'), token = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      try { const handle = await open(file, 'wx', 0o600); try { await handle.writeFile(JSON.stringify({ pid: process.pid, token })); } finally { await handle.close(); } this.held.set(id, { file, token }); return; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let lock; try { lock = JSON.parse(await readFile(file, 'utf8')); } catch { throw new Error('Session lock is unreadable. Another Rodas process may be opening it.'); }
        if (!Number.isInteger(lock.pid) || lock.pid < 1) throw new Error('Invalid session lock.');
        let alive = true; try { process.kill(lock.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; else if (error.code !== 'EPERM') throw error; }
        if (alive) throw new Error('This conversation is already open in another Rodas process (PID ' + lock.pid + '). Close it or fork a separate session.');

        const recovery = file + '.recovery';
        let guard;
        try { guard = await open(recovery, 'wx', 0o600); }
        catch (error) { if (error.code === 'EEXIST') throw new Error('Session lock recovery is in progress. Retry shortly; if it persists after all Rodas processes exit, remove ' + recovery); throw error; }
        try {
          let latest;
          try { latest = JSON.parse(await readFile(file, 'utf8')); }
          catch (error) { if (error.code === 'ENOENT') continue; throw error; }
          if (latest.token !== lock.token || latest.pid !== lock.pid) continue;
          await rm(file);
        } finally { await guard.close(); await rm(recovery, { force: true }); }
      }
    }
    throw new Error('Unable to acquire session lock.');
  }
  async release(id) {
    const lease = this.held.get(id); if (!lease) return;
    try { const lock = JSON.parse(await readFile(lease.file, 'utf8')); if (lock.token === lease.token) await rm(lease.file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.held.delete(id);
  }
  async close() { for (const id of [...this.held.keys()]) await this.release(id); }
}
