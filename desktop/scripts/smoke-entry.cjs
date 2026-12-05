const { app } = require('electron');
app.disableHardwareAcceleration();
const fs = require('node:fs');
const path = require('node:path');
const output = process.env.RODAS_SMOKE_OUTPUT;
fs.mkdirSync(output, { recursive: true });
const log = text => fs.appendFileSync(path.join(output, 'desktop-smoke.log'), text + '\n');
log('Electron entry: ' + process.versions.electron);
process.on('uncaughtException', error => { log(error.stack); app.exit(1); });
process.on('unhandledRejection', error => { log(error?.stack || String(error)); app.exit(1); });
app.whenReady().then(async () => {
  log('Electron ready');
  try { await import('./smoke-app.mjs'); }
  catch (error) { log(error.stack); app.exit(1); }
});
