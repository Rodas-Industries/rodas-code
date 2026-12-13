import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, mkdir, access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { getMakeNsisPath } from 'app-builder-lib/out/toolsets/windows.js';

if (process.platform !== 'win32') throw new Error('Installer UI smoke requires Windows.');
const root = await mkdtemp(join(tmpdir(), 'rodas-setup-'));
const output = resolve('../.artifacts');
const executable = join(root, 'fixture.exe');
const metadata = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const tool = await getMakeNsisPath();
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 120000, ...options });
  if (result.status !== 0) throw new Error([result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'));
  if (result.stdout.trim()) console.log(result.stdout.trim());
};
try {
  await mkdir(output, { recursive: true });
  run(tool.path, ['/WX', '/V2', '/INPUTCHARSET', 'UTF8', '/DVERSION=' + metadata.version, '/DRODAS_INCLUDE=' + resolve('installer/rodas.nsh'), '/DRODAS_FIXTURE_OUT=' + executable, resolve('test/fixtures/installer.nsi')], { env: { ...process.env, ...tool.env } });
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/smoke-installer.ps1'), '-Executable', executable, '-Root', root, '-Output', output]);
  const installer = resolve('release/Rodas-Desktop-' + metadata.displayVersion + '-Setup.exe');
  await access(installer);
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts/smoke-installer.ps1'), '-Executable', installer, '-Root', root, '-Output', output, '-PreviewOnly']);
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
