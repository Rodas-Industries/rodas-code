import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupTranscript, toolBatches } from '../src/transcript.mjs';

test('tool rounds form one response while real user and steering messages retain boundaries', () => {
  const history = [{ role: 'user', text: 'Build it' }, { role: 'assistant', text: 'Inspecting' }, { role: 'tool', text: 'file one' }, { role: 'tool', text: 'file two' }, { role: 'assistant', text: 'Editing' }, { role: 'tool', text: 'diff' }, { role: 'user', source: 'harness', text: 'Continue goal' }, { role: 'assistant', text: 'Done' }, { role: 'user', text: 'Now test' }, { role: 'assistant', text: 'Tests passed' }];
  const groups = groupTranscript(history);
  assert.deepEqual(groups.map(group => group.type), ['user', 'response', 'user', 'response']);
  assert.equal(groups[1].turns.length, 7); assert.equal(groups[3].turns[0].text, 'Tests passed');
  assert.deepEqual(history.map(turn => turn.role), ['user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'user', 'assistant', 'user', 'assistant']);
});

test('empty, legacy tool-first, and compaction-restored transcripts remain readable', () => {
  assert.deepEqual(groupTranscript(), []);
  assert.equal(groupTranscript([{ role: 'tool', text: 'restored output' }])[0].type, 'response');
  assert.equal(groupTranscript([{ role: 'user', text: 'one' }, { role: 'user', text: 'two' }]).length, 2);
});

test('tool batches retain request boundaries and separate single calls', () => {
  const turns = [{ role: 'assistant', text: 'Read' }, { role: 'tool', callId: 'a' }, { role: 'tool', callId: 'b' }, { role: 'assistant', text: '' }, { role: 'tool', callId: 'c' }];
  assert.deepEqual(toolBatches(turns).map(batch => batch.turns.map(turn => turn.callId)), [['a', 'b'], ['c']]);
  assert.deepEqual(toolBatches([]), []);
});
