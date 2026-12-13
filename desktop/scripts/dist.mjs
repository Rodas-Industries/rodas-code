import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const project = resolve('.');
const artifacts = resolve('../.artifacts');
const metadata = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
const buildId = Date.now() + '-' + process.pid;
const output = join(artifacts, 'desktop-dist-' + buildId);
const configPath = join(artifacts, 'desktop-build-' + buildId + '.json');
const manifestPath = join(artifacts, 'desktop-dist-latest.json');
const config = { ...metadata.build, directories: { ...metadata.build.directories, output } };
await mkdir(artifacts, { recursive: true });
await writeFile(configPath, JSON.stringify(config));
try {
  await new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [join(project, 'node_modules/electron-builder/cli.js'), '--win', 'nsis', '--publish', 'never', '--config', configPath], { cwd: project, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolveRun() : reject(new Error('Windows installer packaging failed (' + code + ').')));
  });
  const name = metadata.build.win.artifactName.replaceAll(String.fromCharCode(36) + '{ext}', 'exe');
  const release = join(project, metadata.build.directories.output);
  await mkdir(release, { recursive: true });
  await copyFile(join(output, name), join(release, name));
  await copyFile(join(output, name + '.blockmap'), join(release, name + '.blockmap'));
  await writeFile(manifestPath, JSON.stringify({ version: metadata.displayVersion, output }, null, 2) + '\n'.replace('\\n', '\n'));
} catch (error) {
  await rm(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  throw error;
} finally {
  await rm(configPath, { force: true });
}
