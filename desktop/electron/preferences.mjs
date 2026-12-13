export const DESKTOP_DEFAULTS = Object.freeze({
  theme: 'dark',
  accent: 'mint',
  chatFontSize: 14,
  codeFontSize: 12,
  density: 'comfortable',
  reducedMotion: false,
  wrapCode: false,
  showThinking: true,
  showInspector: true,
  sendShortcut: 'enter',
  pasteThreshold: 800,
  restoreConversation: true,
  completionNotifications: false,
  attentionNotifications: false,
  notifyOnlyUnfocused: true,
  automaticUpdateChecks: true,
  updateIntervalMinutes: 15,
  defaultMode: 'edit',
  defaultPermission: 'ask',
});

const choices = {
  theme: ['dark', 'dim', 'light', 'system'],
  accent: ['mint', 'blue', 'violet', 'amber'],
  density: ['comfortable', 'compact'],
  sendShortcut: ['enter', 'ctrl-enter'],
  updateIntervalMinutes: [5, 15, 30, 60],
  defaultMode: ['edit', 'plan'],
  defaultPermission: ['ask', 'read-only', 'auto-edit'],
};
const ranges = { chatFontSize: [12, 22], codeFontSize: [10, 20], pasteThreshold: [200, 20000] };

export function validateDesktopSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid Desktop settings.');
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DESKTOP_DEFAULTS, key)) throw new Error('Unknown Desktop setting: ' + key);
    if (choices[key]) {
      if (!choices[key].includes(value)) throw new Error('Invalid ' + key + '.');
    } else if (ranges[key]) {
      const [min, max] = ranges[key];
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(key + ' must be an integer from ' + min + ' to ' + max + '.');
    } else if (typeof value !== 'boolean') throw new Error(key + ' must be true or false.');
  }
  return { ...patch };
}

export function desktopSettings(saved) {
  const result = { ...DESKTOP_DEFAULTS };
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return result;
  for (const key of Object.keys(DESKTOP_DEFAULTS)) {
    if (!Object.hasOwn(saved, key)) continue;
    try { Object.assign(result, validateDesktopSettings({ [key]: saved[key] })); } catch {}
  }
  return result;
}
