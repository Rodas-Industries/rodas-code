import { app, BrowserWindow, ipcMain, dialog, safeStorage, Menu, shell } from 'electron';
import { DesktopUpdates, DESKTOP_UPDATE_INTERVAL_MS } from './updates.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { DesktopBackend } from './backend.mjs';
import { KeyVault } from './vault.mjs';
import { sessions } from './engine.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const page = pathToFileURL(join(root, '../dist/index.html')).href;
if (process.env.RODAS_DESKTOP_HOME) app.setPath('userData', process.env.RODAS_DESKTOP_HOME);
let window, backend, updater, updateTimer, quitting = false;
const ownInstance = app.requestSingleInstanceLock();
if (!ownInstance) app.quit();
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.show(); window?.focus(); });
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
  });
  await app.whenReady();
  Menu.setApplicationMenu(null);
  app.on('session-created', session => {
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
  });
  const userData = app.getPath('userData'); await mkdir(userData, { recursive: true });
  backend = new DesktopBackend({
    statePath: join(userData, 'desktop.json'), vault: new KeyVault(join(userData, 'keys.enc'), safeStorage),
    confirm: async (title, message) => (await dialog.showMessageBox(window, { type: 'warning', title, message, buttons: ['Cancel', title === 'Delete conversation' ? 'Delete' : 'Allow'], defaultId: 0, cancelId: 0, noLink: true })).response === 1,
  });
  let bootError;
  try { await backend.initialize(); } catch (error) { bootError = error; }
  function trusted(event) {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== page) throw new Error('Untrusted desktop request.');
  }
  ipcMain.handle('rodas:invoke', async (event, action, args) => {
    trusted(event);
    if (bootError) throw new Error('Unable to load Rodas configuration: ' + bootError.message);
    if (action === 'checkUpdates') { await updater.check({ force: true }); return backend.view(); }
    if (action === 'installUpdate') {
      const choice = await dialog.showMessageBox(window, { title: 'Update Rodas Desktop', message: 'Download the verified update and open its installer? Your saved conversations are preserved. Background tasks continue.', buttons: ['Cancel', 'Download and install'], defaultId: 0, cancelId: 0 });
      if (choice.response === 1) await updater.install();
      return backend.view();
    }
    if (action === 'chooseProject') {
      const choice = await dialog.showOpenDialog(window, { title: 'Open a project', properties: ['openDirectory'] });
      if (choice.canceled) return backend.view();
      return backend.enqueue(() => backend.addProject(choice.filePaths[0]));
    }
    if (action === 'selectProject') {
      if (!backend.preferences.projects.includes(args?.path)) throw new Error('Select a previously opened project.');
      return backend.enqueue(() => backend.addProject(args.path));
    }
    if (action === 'export') {
      if (!backend.session) throw new Error('Open a conversation first.');
      const snapshot = structuredClone(backend.session);
      const choice = await dialog.showSaveDialog(window, { title: 'Export conversation', defaultPath: join(snapshot.cwd, 'rodas-' + snapshot.id.slice(0, 8) + '.md'), filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (!choice.canceled) await writeFile(choice.filePath, sessions.sessionMarkdown(snapshot), { mode: 0o600 });
      return { path: choice.canceled ? null : choice.filePath };
    }
    return backend.dispatch(action, args);
  });
  backend.on('state', state => { if (window && !window.isDestroyed()) window.webContents.send('rodas:state', state); });
  function createWindow() {
    window = new BrowserWindow({
      width: 1440, height: 940, minWidth: 980, minHeight: 680, show: false,
      backgroundColor: '#191a1c', title: 'Rodas Desktop', autoHideMenuBar: true,
      icon: join(root, '../assets/icon.png'),
      titleBarStyle: 'hidden', titleBarOverlay: { color: '#191a1c', symbolColor: '#aeb8bf', height: 44 },
      webPreferences: { preload: join(root, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false },
    });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.once('ready-to-show', () => window.show());
    window.on('closed', () => { window = null; });
    window.loadURL(page);
  }
  updater = new DesktopUpdates({ home: userData, openInstaller: async path => { const error = await shell.openPath(path); if (error) throw new Error(error); app.quit(); }, onChange: state => { backend.update = state; backend.changed(); } });
  createWindow();
  if (app.isPackaged && !process.env.RODAS_DESKTOP_SMOKE && !process.env.RODAS_DESKTOP_HOME) {
    window.webContents.once('did-finish-load', () => { updater.check().catch(() => {}); });
    updateTimer = setInterval(() => { if (updater.state.status !== 'downloading' && updater.state.status !== 'installing') updater.check().catch(() => {}); }, DESKTOP_UPDATE_INTERVAL_MS);
    updateTimer.unref();
  }
  app.on('activate', () => { if (!window) createWindow(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault(); quitting = true; clearInterval(updateTimer);
    backend.close().finally(() => app.quit());
  });
}
export const runtime = () => ({ window, backend });
