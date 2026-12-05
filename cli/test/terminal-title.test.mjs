import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ownTerminalTitle } from '../src/terminal-title.mjs';

function terminal(overrides = {}) {
  return { input: { isTTY: true }, output: { isTTY: true }, runtime: Object.assign(new EventEmitter(), { platform: 'win32', title: 'PowerShell - Project' }), ...overrides };
}

test('interactive Windows sessions set a clean title and restore the previous title once', () => {
  const options = terminal();
  const restore = ownTerminalTitle(options);
  assert.equal(options.runtime.title, 'Rodas CLI');
  assert.equal(options.runtime.listenerCount('exit'), 1);
  restore();
  assert.equal(options.runtime.title, 'PowerShell - Project');
  assert.equal(options.runtime.listenerCount('exit'), 0);
  options.runtime.title = 'Next command';
  restore();
  assert.equal(options.runtime.title, 'Next command');
});

test('process exit restores the shell title even without normal UI cleanup', () => {
  const options = terminal();
  ownTerminalTitle(options);
  options.runtime.emit('exit', 1);
  assert.equal(options.runtime.title, 'PowerShell - Project');
  assert.equal(options.runtime.listenerCount('exit'), 0);
});

test('redirected streams and other platforms leave titles and output untouched', () => {
  for (const overrides of [{ input: { isTTY: false } }, { output: { isTTY: false } }, { input: {} }, { output: {} }]) {
    const options = terminal(overrides);
    ownTerminalTitle(options)();
    assert.equal(options.runtime.title, 'PowerShell - Project');
    assert.equal(options.runtime.listenerCount('exit'), 0);
  }
  const options = terminal();
  options.runtime.platform = 'linux';
  ownTerminalTitle(options)();
  assert.equal(options.runtime.title, 'PowerShell - Project');
});

test('a host that rejects title changes does not prevent startup or cleanup', () => {
  const options = terminal();
  Object.defineProperty(options.runtime, 'title', { get: () => 'Shell', set: () => { throw new Error('No console'); } });
  assert.doesNotThrow(() => ownTerminalTitle(options)());
  assert.equal(options.runtime.listenerCount('exit'), 0);
  const supported = terminal();
  const restore = ownTerminalTitle(supported);
  Object.defineProperty(supported.runtime, 'title', { set: () => { throw new Error('Console closed'); } });
  assert.doesNotThrow(restore);
  assert.equal(supported.runtime.listenerCount('exit'), 0);
});
