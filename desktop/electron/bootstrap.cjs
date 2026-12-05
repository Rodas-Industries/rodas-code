const { app, dialog } = require('electron');
if (process.env.RODAS_DESKTOP_HOME) app.setPath('userData', process.env.RODAS_DESKTOP_HOME);
app.whenReady().then(() => import('./main.mjs')).catch(error => {
  dialog.showErrorBox('Rodas Desktop could not start', error.message);
  app.exit(1);
});
