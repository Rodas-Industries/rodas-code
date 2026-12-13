import { readdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tools } from './engine.mjs';

export class Workspace {
  constructor(cwd) {
    this.cwd = cwd;
    this.files = new tools.WorkspaceTools({ cwd, mode: 'read-only' });
  }

  async list(path = '.') {
    const directory = await this.files.path(path);
    const entries = await readdir(directory, { withFileTypes: true });
    const visible = [];
    for (const entry of entries) {
      if (['node_modules', '.git', '.rodas', 'dist', 'build', 'coverage'].includes(entry.name)) continue;
      const child = path === '.' ? entry.name : path + '/' + entry.name;
      try {
        await this.files.path(child);
        if (!entry.isDirectory() && !entry.isFile()) continue;
        visible.push({ path: child, name: entry.name, directory: entry.isDirectory() });
      } catch {}
    }
    return visible.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name)).slice(0, 500);
  }

  async preview(path) {
    const { text } = await this.files.text(path);
    return { path, text: text.slice(0, 100000), truncated: text.length > 100000 };
  }

  async attachment(path) {
    const file = await this.files.path(path);
    if (!(await stat(file)).isFile()) throw new Error('Attach a file, not a directory.');
    return { path, absolutePath: file };
  }

  git(args) {
    return new Promise((resolve, reject) => {
      const child = spawn('git', ['--no-pager', ...args], { cwd: this.cwd, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', error = '';
      const timer = setTimeout(() => child.kill(), 15000);
      child.stdout.on('data', value => { output += value; if (output.length > 1000000) child.kill(); });
      child.stderr.on('data', value => { error = (error + value).slice(-4000); });
      child.on('error', failure => { clearTimeout(timer); reject(failure); });
      child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(error || 'Git review failed.')); });
    });
  }

  async review() {
    const [status, unstaged, staged] = await Promise.all([
      this.git(['status', '--short']),
      this.git(['diff', '--no-ext-diff', '--no-textconv']),
      this.git(['diff', '--cached', '--no-ext-diff', '--no-textconv']),
    ]);
    return { status, unstaged, staged };
  }
}
