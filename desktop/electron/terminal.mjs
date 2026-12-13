import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export class DesktopTerminal {
  constructor(onChange) {
    this.onChange = onChange;
    this.state = { id: null, output: '', running: false, cwd: null };
  }

  open(cwd) {
    if (this.child && this.state.cwd === cwd) return this.state;
    this.stop();
    const windows = process.platform === 'win32';
    const child = this.child = spawn(windows ? 'powershell.exe' : '/bin/sh', windows ? ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'] : ['-i'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.state = { id: randomUUID(), output: '', running: true, cwd };
    const append = value => {
      if (this.child !== child) return;
      this.state.output = (this.state.output + value.toString()).slice(-100000);
      this.onChange();
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.stdin.on('error', error => append(error.message));
    child.on('error', error => append(error.message));
    child.on('close', code => {
      if (this.child !== child) return;
      this.child = null;
      this.state.running = false;
      this.state.output += '\nShell exited (' + code + ').';
      this.onChange();
    });
    this.onChange();
    return this.state;
  }

  input(id, text) {
    if (id !== this.state.id || !this.child) throw new Error('Terminal is no longer running.');
    if (typeof text !== 'string' || text.length > 20000 || text.includes('\0')) throw new Error('Invalid terminal input.');
    this.child.stdin.write(text + '\n');
  }

  stop() {
    const child = this.child;
    const stopped = child ? new Promise(resolve => child.once('close', resolve)) : Promise.resolve();
    child?.kill();
    this.child = null;
    this.state.running = false;
    this.onChange();
    return stopped;
  }
}
