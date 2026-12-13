import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP_DEFAULTS, desktopSettings, validateDesktopSettings } from '../electron/preferences.mjs';

test('Desktop settings reject unknown, malformed, unsafe and out-of-range values', () => {
  for (const value of [null, [], 'dark', { theme: 'invalid' }, { chatFontSize: 23 }, { codeFontSize: 9 }, { pasteThreshold: 199 }, { reducedMotion: 1 }, { updateIntervalMinutes: 1 }, { defaultPermission: 'full-access' }, { defaultMode: 'unknown' }, { apiKey: 'secret' }]) {
    assert.throws(() => validateDesktopSettings(value));
  }
  assert.deepEqual(validateDesktopSettings({ theme: 'system', defaultPermission: 'auto-edit' }), { theme: 'system', defaultPermission: 'auto-edit' });
});

test('saved settings recover valid preferences while ignoring corrupt fields', () => {
  const saved = { theme: 'light', chatFontSize: 18, showThinking: false, codeFontSize: -1, defaultPermission: 'full-access', unknown: true };
  const normalized = desktopSettings(saved);
  assert.equal(normalized.theme, 'light');
  assert.equal(normalized.chatFontSize, 18);
  assert.equal(normalized.showThinking, false);
  assert.equal(normalized.codeFontSize, DESKTOP_DEFAULTS.codeFontSize);
  assert.equal(normalized.defaultPermission, 'ask');
  assert.equal(Object.hasOwn(normalized, 'unknown'), false);
  assert.deepEqual(desktopSettings(null), DESKTOP_DEFAULTS);
  assert.deepEqual(saved, { theme: 'light', chatFontSize: 18, showThinking: false, codeFontSize: -1, defaultPermission: 'full-access', unknown: true });
});
