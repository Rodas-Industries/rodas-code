import { copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { atomicJson } from './config.mjs';

export async function migrateDocument(path, original, validate) {
  const next = structuredClone(original);
  if (next && next.version === undefined) next.version = 1;
  validate(next);
  if (JSON.stringify(next) === JSON.stringify(original)) return next;
  try { await copyFile(path, path + '.pre-migration.bak', constants.COPYFILE_EXCL); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  await atomicJson(path, next);
  return next;
}
