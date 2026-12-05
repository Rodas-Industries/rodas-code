import { readFile } from 'node:fs/promises';
import { VERSION } from '../../cli/src/config.mjs';
const read = path => readFile(new URL(path, import.meta.url), 'utf8').then(JSON.parse);
const cli = await read('../../cli/package.json');
const desktop = await read('../package.json');
const lock = await read('../package-lock.json');
const tag = process.env.RELEASE_TAG || 'v' + VERSION;
if (cli.name !== 'rodas-cli' || desktop.name !== 'rodas-desktop' || cli.version !== VERSION || desktop.version !== VERSION || lock.version !== VERSION || lock.packages[''].version !== VERSION || tag !== 'v' + VERSION) throw new Error('The release tag, CLI engine, CLI package, Desktop package, and Desktop lockfile must use the same version.');
console.log('Verified shared CLI and Desktop release ' + tag + '.');
