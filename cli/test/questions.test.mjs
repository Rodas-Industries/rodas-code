import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeferredQuestions, askUser } from '../src/questions.mjs';

test('deferred questions return immediately and deliver answers only when drained at a boundary', async () => {
  let answer;
  const deferred = new DeferredQuestions();
  const result = await askUser({ question: 'Color?', options: ['Blue'], wait: false }, () => new Promise(resolve => { answer = resolve; }), undefined, deferred);
  assert.match(result.text, /pending/);
  assert.equal(deferred.pending.size, 1);
  assert.deepEqual(deferred.takeAnswers(), []);
  answer('Blue'); await deferred.wait();
  assert.match(deferred.takeAnswers()[0].text, /Color\?.*\nBlue/s);
  assert.equal(deferred.pending.size, 0);
});

test('questions block by default and reject invalid wait values before presentation', async () => {
  let answer, shown = 0;
  const pending = askUser({ question: 'Required?', options: [] }, () => { shown++; return new Promise(resolve => { answer = resolve; }); });
  assert.equal(shown, 1); answer('Yes'); assert.equal((await pending).text, 'Yes');
  assert.equal((await askUser({ question: 'Invalid?', options: [], wait: 'false' }, () => { shown++; })).isError, true);
  assert.equal(shown, 1);
});

test('cancellation interrupts waiting without delivering late answers', async () => {
  const controller = new AbortController(), deferred = new DeferredQuestions(controller.signal);
  let answer;
  await askUser({ question: 'Optional?', options: [], wait: false }, () => new Promise(resolve => { answer = resolve; }), controller.signal, deferred);
  const waiting = deferred.wait(); controller.abort(new Error('Stopped'));
  await assert.rejects(waiting, /Stopped/); deferred.close(); answer('Late');
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(deferred.takeAnswers(), []);
});
