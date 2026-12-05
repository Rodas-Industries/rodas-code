import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicJson } from '../src/config.mjs';
import { workspace } from './helpers.mjs';

test('overlapping config writes commit snapshots in order without Windows rename conflicts', async t => {
  const root = await workspace(t), path = join(root, 'config.json'), config = { showThinking: true, revision: 0 }, writes = [];
  await atomicJson(path, config);
  for (let revision = 1; revision <= 64; revision++) {
    config.showThinking = revision % 2 === 0; config.revision = revision;
    writes.push(atomicJson(path, config).then(async () => {
      const saved = JSON.parse(await readFile(path, 'utf8'));
      assert.ok(saved.revision >= revision);
    }));
  }
  config.revision = 999;
  await Promise.all(writes);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { showThinking: true, revision: 64 });
  assert.deepEqual(await readdir(root), ['config.json']);
});

test('failed atomic config writes clean temporary files and allow subsequent saves', async t => {
  const root = await workspace(t), path = join(root, 'config.json');
  await mkdir(path);
  await assert.rejects(atomicJson(path, { revision: 1 }));
  assert.deepEqual(await readdir(root), ['config.json']);
  await rmdir(path);
  await atomicJson(path, { revision: 2 });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { revision: 2 });
});
