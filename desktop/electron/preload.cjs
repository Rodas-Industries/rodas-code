const { contextBridge, ipcRenderer } = require('electron');
const actions = new Set(['bootstrap', 'chooseProject', 'selectProject', 'models', 'openSession', 'newSession', 'deleteSession', 'deleteFailedMessage', 'send', 'continueTask', 'skills', 'configure', 'mcp', 'useChatWorkspace', 'cancel', 'reply', 'setMode', 'setPermission', 'setSubagents', 'switchModel', 'setReasoning', 'setProtocol', 'saveProvider', 'refreshAccount', 'clearQueue', 'export']);
for (const action of ['backup', 'importBackup']) actions.add(action);
actions.add('checkUpdates'); actions.add('installUpdate');
actions.add('recap');
actions.add('compact');
actions.add('deleteProvider');
actions.add('saveDesktopSettings'); actions.add('saveAgentSettings');
for (const action of ['workspaceFiles', 'previewFile', 'gitReview', 'restoreCheckpoint', 'terminalOpen', 'terminalInput', 'terminalStop']) actions.add(action);
contextBridge.exposeInMainWorld('rodas', Object.freeze({
  invoke(action, args = {}) {
    if (!actions.has(action)) return Promise.reject(new Error('Unknown desktop action.'));
    return ipcRenderer.invoke('rodas:invoke', action, args);
  },
  subscribe(callback) {
    if (typeof callback !== 'function') throw new Error('Expected a state listener.');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('rodas:state', listener);
    return () => ipcRenderer.removeListener('rodas:state', listener);
  },
}));
