#!/usr/bin/env node
import { main } from '../src/cli.mjs';
import { spawn } from 'node:child_process';
main().then(result => {
  if (!result?.restart) return;
  const child = spawn(process.execPath, [result.restart, ...(process.argv[2] === 'update' ? [] : process.argv.slice(2))], { stdio: 'inherit', env: { ...process.env, RODAS_UPDATE_RESTARTED: '1' } });
  child.on('error', error => { process.stderr.write('Update installed. Reopen Rodas: ' + error.message + '\n'); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
}).catch(error => {
  process.stderr.write(`\n  Error: ${error.message}\n`);
  process.exitCode = 1;
});
