import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const root = fileURLToPath(new URL('../../', import.meta.url));
const destination = fileURLToPath(new URL('../../.artifacts/packages/', import.meta.url));
await mkdir(destination, { recursive: true });
const args = ['pack', './cli', '--pack-destination', destination];
const child = process.env.npm_execpath
  ? spawn(process.execPath, [process.env.npm_execpath, ...args], { cwd: root, stdio: 'inherit', windowsHide: true })
  : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: root, stdio: 'inherit', windowsHide: true, shell: process.platform === 'win32' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
