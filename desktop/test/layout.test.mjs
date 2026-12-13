import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { spawnSync } from 'node:child_process';
const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const json = async path => JSON.parse(await read(path));

test('Desktop tests load runtime modules from the staged engine, without CLI dependencies', async () => {
  const directory = new URL('desktop/test/', root);
  for (const filename of await readdir(directory)) {
    if (!filename.endsWith('.mjs')) continue;
    const source = await readFile(new URL(filename, directory), 'utf8');
    assert.doesNotMatch(source, /(?:from\s*|import\s*\()\s*['"][^'"]*cli\/src\//, filename + ' must use electron/engine.mjs for shared runtime imports');
  }
});

test('CLI remains a standalone publishable package with all executable aliases', async () => {
  const cli = await json('cli/package.json'), workspace = await json('package.json');
  assert.equal(cli.name, 'rodas-cli'); assert.equal(workspace.private, true);
  assert.deepEqual(Object.keys(cli.bin).sort(), ['rodas', 'rodas-cli', 'rodas-code']);
  for (const bin of Object.values(cli.bin)) await access(new URL('cli/' + bin, root));
  assert.ok(cli.files.includes('LICENSE')); await access(new URL('cli/LICENSE', root));
  assert.equal(cli.dependencies.electron, undefined); assert.match(workspace.scripts.cli, /--prefix cli/);
});
test('CLI and Desktop releases share versions, runtime dependency and repository layout', async () => {
  const cli = await json('cli/package.json'), desktop = await json('desktop/package.json');
  assert.equal(desktop.version, cli.version);
  assert.equal(desktop.dependencies['@modelcontextprotocol/sdk'], cli.dependencies['@modelcontextprotocol/sdk']);
  for (const path of ['cli/package-lock.json', 'desktop/package-lock.json']) {
    const lock = await json(path); assert.equal(lock.version, cli.version); assert.equal(lock.packages[''].version, cli.version);
  }
  const script = fileURLToPath(new URL('../scripts/validate-release.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, RELEASE_TAG: 'v' + cli.version } });
  assert.equal(result.status, 0, result.stderr);
  const invalid = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, RELEASE_TAG: 'v999.0.0' } });
  assert.notEqual(invalid.status, 0);
});
test('release uploads both verified apps together and preserves CLI updater asset names', async () => {
  const workflow = parse(await read('.github/workflows/release.yml'));
  assert.deepEqual(workflow.on.release.types, ['published']);
  assert.equal(workflow.jobs.package.defaults.run['working-directory'], 'cli');
  assert.equal(workflow.jobs.desktop.defaults.run['working-directory'], 'desktop');
  assert.equal(workflow.jobs.desktop['runs-on'], 'windows-latest');
  assert.deepEqual(workflow.jobs.publish.needs, ['package', 'desktop']);
  for (const id of ['package', 'desktop']) {
    const steps = workflow.jobs[id].steps;
    const checkout = steps.find(step => step.uses?.startsWith('actions/checkout'));
    assert.equal(checkout.with.ref, '${{ github.event.release.tag_name }}');
    assert.ok(steps.some(step => step.run?.includes('validate-release.mjs')));
    const artifact = steps.find(step => step.uses?.startsWith('actions/upload-artifact'));
    assert.equal(artifact.with['if-no-files-found'], 'error');
  }
  const upload = workflow.jobs.publish.steps.find(step => step.run?.includes('gh release upload'));
  assert.match(upload.run, /sha256sum rodas-cli-[*][.]tgz > SHA256SUMS/);
  assert.match(upload.run, /sha256sum Rodas-Desktop-[*][.]exe > SHA256SUMS-desktop[.]txt/);
  assert.equal(workflow.jobs.publish.permissions.contents, 'write');
  assert.ok(!JSON.stringify(workflow).includes('npm publish'));
});
test('Desktop CI targets Windows and all workflow jobs have bounded execution', async () => {
  const checks = parse(await read('.github/workflows/ci.yml'));
  assert.equal(checks.jobs.desktop['runs-on'], 'windows-latest');
  assert.equal(checks.jobs.desktop.strategy, undefined);
  assert.ok(!checks.jobs.desktop.steps.some(step => step.run?.includes('xvfb')));
  for (const path of ['.github/workflows/ci.yml', '.github/workflows/desktop.yml', '.github/workflows/release.yml']) {
    const workflow = parse(await read(path));
    for (const job of Object.values(workflow.jobs)) {
      assert.ok(job['timeout-minutes'] > 0 && job['timeout-minutes'] <= 30, path);
      for (const step of job.steps.filter(step => /^npm (?:test|run (?:smoke(?::packaged|:installer)?|dist))$/.test(step.run || '') && job.defaults?.run?.['working-directory'] === 'desktop')) assert.ok(step['timeout-minutes'] > 0, step.run);
    }
  }
});

test('CI and manual desktop workflows install each app from its own committed lockfile', async () => {
  for (const path of ['.github/workflows/ci.yml', '.github/workflows/desktop.yml']) {
    const workflow = parse(await read(path));
    for (const job of Object.values(workflow.jobs)) {
      const directory = job.defaults.run['working-directory']; assert.ok(['cli', 'desktop'].includes(directory));
      assert.ok(job.steps.some(step => step.run?.includes('npm ci')));
      const setup = job.steps.find(step => step.uses?.startsWith('actions/setup-node'));
      await access(new URL(setup.with['cache-dependency-path'], root));
    }
  }
});
test('packaged daemon engine is unpacked and renderer runs behind a constrained bridge', async () => {
  const desktop = await json('desktop/package.json');
  assert.ok(desktop.build.asarUnpack.includes('engine/**'));
  assert.ok(desktop.build.files.includes('assets/**')); await access(new URL('desktop/assets/icon.ico', root));
  const main = await read('desktop/electron/main.mjs');
  assert.match(main, /contextIsolation: true/); assert.match(main, /nodeIntegration: false/); assert.match(main, /sandbox: true/);
  assert.match(main, /event[.]senderFrame !== window[.]webContents[.]mainFrame/);
  const html = await read('desktop/index.html'); assert.match(html, /connect-src 'none'/); assert.match(html, /object-src 'none'/);
});
