import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, parseCommand } from '../src/commands.mjs';

test('desktop commands resolve locally with skill and configuration arguments intact', () => {
  for (const [name, , action] of commands) assert.deepEqual(parseCommand(name), { action, argument: '' });
  assert.deepEqual(parseCommand('/skills use javascript'), { action: 'skills', argument: 'use javascript' });
  assert.deepEqual(parseCommand('/skills add "C:\\My Skills\\workflow"'), { action: 'skills', argument: 'add "C:\\My Skills\\workflow"' });
  assert.deepEqual(parseCommand('/config set maxRetries 8'), { action: 'config', argument: 'set maxRetries 8' });
  assert.deepEqual(parseCommand('/protocol messages'), { action: 'protocol', argument: 'messages' });
  assert.equal(parseCommand('/skillz'), null);
  assert.ok(parseCommand('/retry unexpected').error);
  assert.equal(parseCommand('/continue').action, parseCommand('/retry').action);
  assert.deepEqual(parseCommand('/compact'), { action: 'compact', argument: '' });
  assert.ok(parseCommand('/compact unexpected').error);
});
