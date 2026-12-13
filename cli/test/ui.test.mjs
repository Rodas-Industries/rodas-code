import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { UI, clean } from '../src/ui.mjs';
import { width, clip, listenKeys, LiveRegion, readKeys } from '../src/terminal.mjs';
import { commandCompletions, COMMANDS, canonicalCommand } from '../src/commands.mjs';
import { MessageQueue } from '../src/queue.mjs';
import { fileChange } from '../src/changes.mjs';
import { wrapText, transcriptText } from '../src/transcript.mjs';
import { THEMES, markdown, panel, activityRows, formatDuration, workSummary } from '../src/presentation.mjs';
import { routerAccountHud } from '../src/router-account.mjs';

function terminal(t, { columns = 84, rows = 24 } = {}) {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = true; input.isRaw = false; input.setRawMode = raw => { input.isRaw = raw; }; input.pause();
  output.isTTY = true; output.columns = columns; output.rows = rows;
  let transcript = ''; output.on('data', data => { transcript += data; });
  const ui = new UI({ input, output, color: false });
  const key = (name, extra = {}) => input.emit('keypress', undefined, { name, ...extra });
  const type = text => { for (const char of text) input.emit('keypress', char, { sequence: char }); };
  t.after(() => { assert.equal(input.isRaw, false); assert.equal(input.listenerCount('keypress'), 0); assert.equal(output.listenerCount('resize'), 0); });
  return { ui, input, output, key, type, text: () => transcript };
}
const paint = () => new Promise(resolve => setImmediate(resolve));

test('tool batches share a progress card and keep transcript request boundaries', async t => {
  const term = terminal(t), task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  t.after(() => task.close());
  for (let index = 0; index < 2; index++) {
    const batch = { id: 'batch', index, total: 2 };
    term.ui.toolBatch(batch); term.ui.tool('read_file', index + '.txt');
    term.ui.result(true, 'Read file'); term.ui.toolBatchResult({ name: 'read_file' }, { text: 'Read file' }, batch);
  }
  assert.equal(task.cards.length, 1);
  assert.match(task.cards[0].title, /2\/2 complete/);
  assert.equal(task.cards[0].lines.length, 2);
  const text = transcriptText({ history: [{ role: 'assistant', text: 'Inspect' }, { role: 'tool', name: 'read_file' }, { role: 'tool', name: 'list_files' }, { role: 'assistant', text: 'Next message' }, { role: 'tool', name: 'search_files' }] });
  assert.equal(text.match(/Tool batch/g).length, 1);
  assert.ok(text.indexOf('Tool batch') < text.indexOf('Next message'));
  term.ui.toolBatch({ id: 'single', index: 0, total: 1 }); term.ui.tool('search_files', 'query'); term.ui.result(true, 'Found');
  assert.equal(task.cards.length, 2);
  task.close();
});

test('router account balances appear in the pinned header and composer and refresh without typing', async t => {
  const term = terminal(t, { columns: 80 }); let balance = 12.5;
  term.ui.accountHud = columns => routerAccountHud({ status: 'ready', data: { creditsEnabled: true, balance, quota: { account: { rpm: { limit: 100, used: 2, remaining: 98 }, rph: { limit: 1000, used: 5, remaining: 995 } } } } }, columns);
  term.ui.status = () => 'router / fixture · ask';
  term.ui.screenHeader = () => ['RODAS / 0.9.4', 'router / fixture', ...term.ui.accountHud(term.output.columns - 1), 'workspace'];
  term.ui.startScreen(); const prompt = term.ui.prompt(); await paint();
  assert.equal(term.ui.screen.headerHeight, 4);
  assert.ok(term.ui.screen.prompt.lines.some(line => line.includes('Balance 12.5 cr')));
  assert.ok((term.text().match(/Balance 12.5 cr/g) || []).length >= 2);
  balance = 11; term.ui.inputControls.schedule(); term.ui.screen.schedule(); await paint(); await paint();
  assert.ok(term.ui.screen.prompt.lines.some(line => line.includes('Balance 11 cr')));
  term.type('keep my draft'); term.key('return'); assert.equal(await prompt, 'keep my draft');
  assert.equal(term.ui.inputControls, undefined); term.ui.closeScreen();
});

test('account HUD keeps both quota periods visible on narrow terminals during work', async t => {
  const term = terminal(t, { columns: 48, rows: 18 });
  term.ui.accountHud = columns => routerAccountHud({ status: 'ready', data: { creditsEnabled: true, balance: 5, quota: { account: { rpm: { limit: 100, used: 2, remaining: 98 }, rph: { limit: 1000, used: 5, remaining: 995 } } } } }, columns);
  term.ui.status = () => 'router / fixture · ask';
  const controller = new AbortController(); const task = term.ui.startTaskInput({ controller, messages: () => [], onSubmit() {} }); await paint();
  assert.ok(term.text().includes('Balance 5 cr'));
  assert.ok(term.text().includes('RPM 98/100 left · RPH 995/1,000 left'));
  term.type('unsent draft'); task.close(); await task.promise;
  assert.equal(term.ui.draft, 'unsent draft');
});

test('Tab completion followed by Enter opens the step-limit picker without choosing a value', async t => {
  const term = terminal(t); term.ui.complete = commandCompletions;
  const result = term.ui.prompt();
  term.type('/config set maxS'); term.key('tab'); term.key('return');
  assert.equal((await result).trim(), '/config set maxSteps');
});

test('hook completion keeps the event picker reachable and completes native event names', async t => {
  const term = terminal(t); term.ui.complete = commandCompletions;
  const picker = term.ui.prompt(); term.type('/hooks ad'); term.key('tab'); term.key('return');
  assert.equal((await picker).trim(), '/hooks add');
  const event = term.ui.prompt(); term.type('/hooks add PreM'); term.key('tab'); term.key('return');
  assert.equal((await event).trim(), '/hooks add PreModelRequest');
});

test('elapsed durations use readable minute and hour boundaries', () => {
  for (const [milliseconds, expected] of [[0, '0s'], [-1000, '0s'], [NaN, '0s'], [Infinity, '0s'], [59999, '59s'], [60000, '1m 0s'], [94000, '1m 34s'], [438000, '7m 18s'], [3723000, '1h 2m 3s']]) {
    assert.equal(formatDuration(milliseconds), expected);
  }
  assert.equal(formatDuration(1234, { precise: true }), '1.2s');
  assert.equal(formatDuration(59999, { precise: true }), '59.9s');
  assert.equal(formatDuration(94000, { precise: true }), '1m 34s');
  const finished = new Date('2026-12-04T17:21:00Z');
  const localTime = finished.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  assert.equal(workSummary(438000, finished), 'Worked for 7m 18s · ' + localTime);
});

test('the response area animates immediately before the provider sends any text', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const term = terminal(t), task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  t.after(() => task.close());
  const initial = clean(task.leadingLines({ available: 10 }).join('\n'));
  assert.match(initial, /⠋ Assistant · Waiting for provider/); assert.match(initial, /Waiting for the first token/);
  term.type('keep this draft'); const frame = task.frame;
  t.mock.timers.tick(100); await paint();
  assert.notEqual(task.frame, frame); assert.match(clean(term.text()), /⠙ Assistant · Waiting for provider/);
  assert.equal(task.controls.value(), 'keep this draft');
  task.pause(); const paused = task.frame; t.mock.timers.tick(1000); assert.equal(task.frame, paused);
  task.resume(); t.mock.timers.tick(100); await paint(); assert.notEqual(task.frame, paused);
  task.close(); const stopped = task.frame; t.mock.timers.tick(1000); assert.equal(task.frame, stopped);
});

test('thinking previews honor the live toggle and disappear when answer text starts', async t => {
  const term = terminal(t), session = { id: 'thinking', history: [] }; term.ui.setTranscript(() => session);
  const task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} }); t.after(() => task.close());
  term.ui.beginResponse(); term.ui.thinkingText('Inspect source files.\nCheck the tests.');
  const leading = () => clean(task.leadingLines({ available: 12 }).join('\n'));
  assert.match(leading(), /Thinking · Ctrl[+]T to expand/); assert.match(leading(), /Check the tests/);
  term.ui.showThinking = false; task.controls.schedule(); await paint();
  assert.ok(!leading().includes('Check the tests')); assert.ok(!term.ui.transcript.lines().join('\n').includes('Inspect source files'));
  term.ui.showThinking = true; assert.match(leading(), /Check the tests/);
  term.ui.modelText('Here is the answer.'); await paint();
  assert.equal(task.reasoning, ''); assert.ok(!leading().includes('Check the tests')); assert.match(leading(), /Writing response/); assert.match(leading(), /Here is the answer/);
  assert.match(term.ui.transcript.lines().join('\n'), /Inspect source files/);
  const start = term.text().length; task.flushSummary(); task.close();
  assert.ok(!clean(term.text().slice(start)).includes('Inspect source files')); assert.match(clean(term.text().slice(start)), /Here is the answer/);
});

test('the Rodas response heading animates in place and returns to a static heading after completion', async t => {
  const term = terminal(t); term.ui.startScreen(); term.ui.line('  ◆ Rodas'); term.ui.markResponse();
  const task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  t.after(() => { task.close(); term.ui.closeScreen(); });
  await paint(); await paint();
  assert.match(JSON.parse(term.ui.screen.frame)[1].join('\n'), /⠋ Rodas · Waiting for provider/);
  task.frame = 1; task.controls.schedule(); await paint(); await paint();
  assert.match(JSON.parse(term.ui.screen.frame)[1].join('\n'), /⠙ Rodas · Waiting for provider/);
  task.activity('Thinking'); await paint(); await paint();
  assert.match(JSON.parse(term.ui.screen.frame)[1].join('\n'), /Rodas · Thinking/);
  task.close(); term.ui.screen.schedule(); await paint();
  assert.match(JSON.parse(term.ui.screen.frame)[1].join('\n'), /◆ Rodas/);
  assert.ok(!JSON.parse(term.ui.screen.frame)[1].join('\n').includes('Rodas · Thinking'));
  term.ui.closeScreen();
});

test('thinking previews remain bounded and reset between provider steps', t => {
  const term = terminal(t), task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} }); t.after(() => task.close());
  task.thinkingText('reason '.repeat(10000)); assert.equal(task.reasoning.length, 12000);
  for (const available of [0, 1, 2, 4, 8]) assert.ok(task.leadingLines({ available }).length <= available);
  task.beginResponse(); assert.equal(task.reasoning, '');
  assert.ok(!task.leadingLines({ available: 10 }).join('\n').includes('reason reason'));
  task.close();
});

test('live work timer formats minutes and retains elapsed time after reconnecting', async t => {
  const term = terminal(t), session = { history: [] }; term.ui.setTranscript(() => session);
  const task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  t.after(() => task.close());
  const now = Date.now(); t.mock.method(Date, 'now', () => now);
  task.started = now - 94000; task.controls.schedule(); await paint();
  assert.equal(task.elapsedLabel(), '1m 34s');
  assert.match(clean(term.text()), /Waiting for provider · 1m 34s/);
  task.started = now; session.run = { status: 'running', startedAt: new Date(now - 438000).toISOString() };
  assert.equal(task.elapsedLabel(), '7m 18s');
  session.run.startedAt = 'invalid'; assert.equal(task.elapsedLabel(), '0s');
  session.run = { status: 'complete', startedAt: new Date(now - 438000).toISOString() };
  assert.equal(task.elapsedLabel(), '0s');
  task.close();
});

test('resume restores the completed work footer from saved run timestamps', t => {
  const term = terminal(t), startedAt = '2026-12-04T17:13:42Z', finishedAt = '2026-12-04T17:21:00Z';
  term.ui.restoreConversation({ history: [{ role: 'assistant', text: 'Finished answer' }], run: { status: 'complete', startedAt, finishedAt } });
  const text = clean(term.text()), footer = workSummary(438000, finishedAt);
  assert.ok(text.includes(footer)); assert.ok(text.indexOf('Finished answer') < text.indexOf(footer));
  assert.equal(text.split(footer).length - 1, 1);
});

for (const run of [
  { status: 'cancelled' }, { status: 'error' }, { status: 'running' },
  { status: 'complete', startedAt: 'invalid' },
  { status: 'complete', finishedAt: '2026-12-04T17:00:00Z' },
]) test('resume does not invent a completion footer for ' + JSON.stringify(run), t => {
  const term = terminal(t);
  term.ui.restoreConversation({ history: [], run: { startedAt: '2026-12-04T17:13:42Z', finishedAt: '2026-12-04T17:21:00Z', ...run } });
  assert.ok(!clean(term.text()).includes('Worked for'));
});
test('themes preserve Markdown literally and welcome panels fit terminal widths', async t => {
  const term = terminal(t); term.ui.color = true;
  const source = '# Heading\n**bold** and inline code\n- item\n~~~js\nconst value = 1;\n~~~\n' + 'Long final paragraph '.repeat(100);
  for (const theme of Object.keys(THEMES)) {
    term.ui.theme = theme;
    assert.equal(clean(markdown(source, term.ui)), source);
    if (theme === 'plain') assert.equal(markdown(source, term.ui), source);
    for (const columns of [24, 40, 80, 140]) {
      term.output.columns = columns;
      for (const line of panel(term.ui, 'RODAS', [term.ui.c('36', 'A long model name '.repeat(20)), 'workspace'])) assert.ok(width(line) <= columns, line);
    }
  }
});
test('live plan and child activity stay within the available rows and survive transcript toggles', async t => {
  const term = terminal(t), controller = new AbortController();
  const session = { id: 'activity', history: [], plan: [{ title: 'Inspect', status: 'complete' }, { title: 'Verify', status: 'in_progress' }], subagents: [{ name: 'Reviewer', status: 'running', activity: 'read_file' }] };
  term.ui.setTranscript(() => session);
  assert.match(activityRows(session).join('\n'), /1\/2.*Verify/);
  const task = term.ui.startTaskInput({ controller, onSubmit() {} });
  for (const available of [0, 1, 2, 8]) assert.ok(task.leadingLines({ available }).length <= available);
  assert.match(clean(task.leadingLines({ available: 8 }).join('\n')), /Reviewer/);
  term.key('t', { ctrl: true }); await paint(); term.key('escape'); task.close();
  assert.equal(controller.signal.aborted, false);
});
test('live regions repaint atomically and skip unchanged frames', () => {
  const writes = [], output = { columns: 80, write: text => writes.push(text) }, region = new LiveRegion(output);
  region.draw(['first', 'second'], { row: 0, column: 3 }); assert.equal(writes.length, 1);
  region.draw(['first', 'second'], { row: 0, column: 3 }); assert.equal(writes.length, 1);
  region.draw(['changed', 'second'], { row: 0, column: 3 }); assert.equal(writes.length, 2); assert.match(writes[1], /changed/);
  region.clear(); region.draw(['changed', 'second'], { row: 0, column: 3 }); assert.equal(writes.length, 4);
});
for (const stage of ['initial', 'resize', 'ready']) test('render failures restore terminal ownership during ' + stage, async t => {
  const term = terminal(t); let renders = 0;
  const promise = readKeys(term.ui, { render: () => { if (stage === 'initial' || stage === 'resize' && renders++) throw new Error('Render fixture failed'); return { lines: ['input'] }; }, keypress() {}, onReady: () => { if (stage === 'ready') throw new Error('Render fixture failed'); } });
  const rejected = assert.rejects(promise, /Render fixture failed/);
  if (stage === 'resize') { term.output.emit('resize'); await paint(); }
  await rejected; assert.equal(term.input.isRaw, false);
});

test('long streaming responses stay bounded through resizing and print fully on completion', async t => {
  const term = terminal(t, { columns: 32, rows: 9 }), controller = new AbortController();
  const session = { id: 'stress', history: [] }; term.ui.setTranscript(() => session);
  const task = term.ui.startTaskInput({ controller, onSubmit() {} }); term.type('draft survives');
  term.ui.beginResponse(); const answer = ('Unicode 👩‍💻 é and content '.repeat(4000)) + '\nLast response line';
  for (let offset = 0; offset < answer.length; offset += 4000) term.ui.modelText(answer.slice(offset, offset + 4000));
  for (const columns of [18, 120, 42]) { term.output.columns = columns; term.output.emit('resize'); await paint(); assert.ok(task.leadingLines({ available: 5 }).length <= 5); }
  term.key('t', { ctrl: true }); await paint(); term.key('escape'); assert.equal(controller.signal.aborted, false);
  task.flushSummary(); task.close(); assert.ok(clean(term.text()).includes(answer)); assert.equal(term.ui.draft, 'draft survives');
});
test('bounded Unicode wrapping returns the same prefix as full wrapping', () => {
  const text = ('👩‍💻 é words\n'.repeat(1000));
  for (const columns of [1, 8, 24]) assert.deepEqual(wrapText(text, columns, 4), wrapText(text, columns).slice(0, 4));
});

test('resume restores every saved message, archives, tool activity, and input history without clipping', async t => {
  const term = terminal(t, { columns: 40 });
  const session = { id: 'resumed', compactions: [{ history: [{ role: 'user', text: 'Original task' }, { role: 'assistant', text: 'Original answer' }] }], history: [
    { role: 'user', text: 'Private summary', compacted: true },
    { role: 'tool', name: 'read_file', text: 'full tool result', change: fileChange('example.txt', 'old value\n', 'new value\n') },
    { role: 'user', text: 'Latest follow-up' },
    { role: 'assistant', text: Array.from({ length: 15 }, (_, i) => 'Answer line ' + i).join('\n') },
  ] };
  const original = JSON.stringify(session); term.ui.setTranscript(() => session);
  term.ui.transcript.beginResponse(); term.ui.transcript.append('stale response'); term.ui.transcript.toggle();
  term.ui.restoreConversation(session);
  const text = clean(term.text());
  assert.match(text, /› You\nOriginal task/); assert.match(text, /◆ Rodas\nOriginal answer/);
  assert.match(text, /Latest follow-up/); assert.match(text, /Ctrl[+]T/);
  assert.ok(!text.includes('Private summary')); assert.match(text, /full tool result/); assert.match(text, /Answer line 14/);
  assert.match(text, /-old value\n\s*[+]new value/);
  assert.equal(term.ui.transcript.expanded, false); assert.ok(!term.ui.transcript.lines().join('\n').includes('stale response'));
  assert.match(term.ui.transcript.lines().join('\n'), /Answer line 14/); assert.equal(JSON.stringify(session), original);
  const prompt = term.ui.prompt(); term.key('up'); term.key('return'); assert.equal(await prompt, 'Latest follow-up');
});

test('resume does not drop older exchanges or truncate long user and assistant messages', t => {
  const term = terminal(t, { columns: 24, rows: 8 });
  const user = 'Long user message ' + 'word '.repeat(200), fence = String.fromCharCode(96).repeat(3);
  const answer = fence + 'js\n' + 'const wide = "' + 'x'.repeat(300) + '";\n' + fence + '\n' + Array.from({ length: 100 }, (_, i) => 'Answer paragraph ' + i).join('\n');
  const history = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'Saved turn ' + i }));
  history.push({ role: 'user', text: user }, { role: 'assistant', text: answer });
  term.ui.restoreConversation({ history }); const text = clean(term.text());
  for (let i = 0; i < 40; i++) assert.ok(text.includes('Saved turn ' + i));
  assert.ok(text.includes(user)); assert.ok(text.includes(answer)); assert.ok(!text.includes('more lines'));
  assert.ok(text.indexOf('Saved turn 0\n') < text.indexOf('Saved turn 39\n'));
});

test('completed answers and intermediate messages remain in full while tool details stay compact and drafts survive', async t => {
  const term = terminal(t, { columns: 28, rows: 10 }), controller = new AbortController();
  const task = term.ui.startTaskInput({ controller, onSubmit() {} });
  term.input.write('unfinished draft');
  term.ui.beginResponse(); term.ui.modelText('Inspecting project\nIntermediate detail\nHidden intermediate detail'); term.ui.finishResponse();
  term.ui.tool('read_file', 'example.js'); term.ui.result(true, 'Read file');
  term.ui.beginResponse(); const fence = String.fromCharCode(96).repeat(3);
  const answer = fence + 'js\n' + 'x'.repeat(500) + '\n' + fence + '\n' + Array.from({ length: 80 }, (_, i) => 'Final answer line ' + i).join('\n');
  for (let i = 0; i < answer.length; i += 37) term.ui.modelText(answer.slice(i, i + 37));
  await paint(); const start = term.text().length;
  task.flushSummary(); task.flushSummary(); task.close();
  const completed = clean(term.text().slice(start));
  assert.ok(completed.includes(answer)); assert.equal(completed.split(answer).length - 1, 1);
  assert.ok(clean(term.text()).includes('Hidden intermediate detail')); assert.equal(term.ui.draft, 'unfinished draft');
  const prompt = term.ui.prompt(); term.key('return'); assert.equal(await prompt, 'unfinished draft');
});
test('tool batches cannot evict model messages from the conversation or duplicate them on later rounds', async t => {
  const term = terminal(t), session = { id: 'tool-commentary', model: 'fixture', profile: 'router', history: [] };
  term.ui.setTranscript(() => session); term.ui.startScreen();
  const task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  term.input.write('keep my draft');
  term.ui.beginResponse(); term.ui.modelText('I will inspect the files first.'); term.ui.finishResponse();
  for (let index = 0; index < 12; index++) {
    term.ui.finishResponse(); term.ui.tool('read_file', 'file-' + index); term.ui.result(true, 'Read source');
    await paint(); term.ui.screen.draw();
    assert.ok(clean(term.ui.screen.text).includes('I will inspect the files first.'));
  }
  const frame = JSON.parse(term.ui.screen.frame)[1].map(clean).join('\n');
  assert.ok(frame.includes('I will inspect the files first.'), frame);
  term.ui.beginResponse(); term.ui.modelText('Now I will check the implementation.'); term.ui.finishResponse();
  term.ui.beginResponse(); term.ui.modelText('Finished.'); task.flushSummary(); task.flushSummary();
  const saved = clean(term.ui.screen.text);
  for (const text of ['I will inspect the files first.', 'Now I will check the implementation.', 'Finished.']) assert.equal(saved.split(text).length - 1, 1);
  assert.equal(task.controls.value(), 'keep my draft');
  assert.ok(!task.cards.some(card => card.title === 'Response'));
  task.close(); term.ui.closeScreen();
});

test('response captions show the selected model and provider without duplicating the Rodas heading', async t => {
  const term = terminal(t), session = { id: 'caption', model: 'gemini-selected', profile: 'google', history: [] };
  term.ui.setTranscript(() => session); term.ui.startScreen();
  const task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  term.ui.line('  ◆ Rodas'); term.ui.beginResponse(); term.ui.modelText('Hello! What can I help you with today?'); await paint();
  const live = clean([...term.ui.screen.prompt.leading, ...term.ui.screen.prompt.lines].join('\n'));
  assert.match(live, /gemini-selected · google/); assert.ok(!live.includes('◆ Rodas'));
  task.flushSummary(); task.close(); await paint();
  const completed = clean(term.ui.screen.text);
  assert.equal(completed.split('◆ Rodas').length - 1, 1);
  assert.match(completed, /gemini-selected · google/); assert.match(completed, /Hello! What can I help you with today\?/);
  session.model = 'another-model'; session.profile = 'router';
  const next = term.ui.startTaskInput({ controller: new AbortController(), onSubmit() {} });
  assert.equal(next.responseLabel(), 'another-model · router'); next.close(); term.ui.closeScreen();
});

test('Tab never queues slash commands even when suggestions are exhausted or dismissed', async t => {
  const term = terminal(t), submitted = [], controller = new AbortController();
  term.ui.runningComplete = line => commandCompletions(line, { running: true });
  const task = term.ui.startTaskInput({ controller, onSubmit: (text, timing) => submitted.push([text, timing]) });
  term.input.write('/sta'); term.key('tab'); term.key('tab'); assert.equal(task.controls.value(), '/status '); assert.equal(submitted.length, 0);
  term.input.write('\r'); assert.deepEqual(submitted, [['/status ', 'steer']]);
  term.input.write('/model beta/shared'); term.key('tab'); assert.equal(submitted.length, 1); assert.equal(task.controls.value(), '/model beta/shared');
  term.input.write('\x03/unknown\t'); assert.equal(submitted.length, 1); assert.equal(task.controls.value(), '/unknown');
  term.input.write('\x03ordinary follow-up\t'); assert.deepEqual(submitted.at(-1), ['ordinary follow-up', 'after']);
  task.close();
});

test('compact responses and colored edits expand without losing drafts or cancelling work', async t => {
  const term = terminal(t), controller = new AbortController(), session = { id: 'one', history: [] };
  term.ui.setTranscript(() => session); term.ui.color = true;
  const task = term.ui.startTaskInput({ controller, onSubmit() {} });
  term.input.write('keep this draft');
  term.ui.beginResponse(); const response = Array.from({ length: 40 }, (_, i) => 'response line ' + i).join('\n');
  term.ui.modelText(response); await paint();
  assert.ok(!clean(term.text()).includes('response line 39'));
  term.input.write('\x14'); await paint();
  assert.equal(term.ui.transcript.expanded, true); assert.match(clean(term.text()), /response line 39/);
  term.key('home'); assert.equal(term.ui.transcript.offset, 0); term.key('end'); assert.equal(term.ui.transcript.offset, null);
  term.key('escape'); assert.equal(controller.signal.aborted, false); assert.equal(task.controls.value(), 'keep this draft');
  session.history.push({ role: 'assistant', text: response });
  const change = fileChange('file.txt', 'old value\n', 'new value\n' + 'long '.repeat(300) + '\n');
  session.history.push({ role: 'tool', name: 'edit_file', text: 'Changed file', change });
  term.ui.fileChange(change); await paint();
  assert.match(term.text(), /\x1b\[31m-old value/); assert.match(term.text(), /\x1b\[32m[+]new value/);
  assert.ok(task.leadingLines({ available: 20 }).every(line => width(line) <= term.output.columns));
  term.input.write('\x14'); await paint(); assert.match(term.ui.transcript.lines().join('\n'), /-old value\n[+]new value/);
  term.output.columns = 22; term.output.rows = 8; term.output.emit('resize'); await paint();
  assert.ok(term.ui.transcript.render().lines.every(line => width(line) < 22));
  term.key('escape'); task.flushSummary(); task.close();
  const pending = term.ui.prompt(); term.input.write('\x14'); await paint();
  assert.match(term.ui.transcript.lines().join('\n'), /Changed file/);
  term.input.write('\x14\r'); assert.equal(await pending, 'keep this draft');
});

test('transcript includes archives and isolates session notes; secrets never open it', async t => {
  const term = terminal(t); let session = { id: 'one', compactions: [{ history: [{ role: 'user', text: 'archived original' }] }], history: [{ role: 'assistant', text: 'summary', compacted: true }] };
  term.ui.setTranscript(() => session); term.ui.transcript.note('Live status', 'details');
  assert.match(term.ui.transcript.lines().join('\n'), /archived original/); assert.match(term.ui.transcript.lines().join('\n'), /details/);
  session = { id: 'two', history: [] }; assert.ok(!term.ui.transcript.lines().join('\n').includes('details'));
  const pending = term.ui.secret('Key: '); term.input.write('secret\x14'); await paint();
  assert.equal(term.ui.transcript.expanded, false); assert.ok(!term.text().includes('secret'));
  term.key('escape'); assert.equal(await pending, null);
});

test('running Tab completes commands and rejected commands preserve the draft', async t => {
  const term = terminal(t), controller = new AbortController(), submitted = [];
  term.ui.runningComplete = line => commandCompletions(line, { running: true });
  const task = term.ui.startTaskInput({ controller, onSubmit: (text, timing) => { submitted.push([text, timing]); return !text.startsWith('/model'); } });
  term.input.write('/sta'); term.key('tab'); assert.equal(task.controls.value(), '/status ');
  term.key('return'); term.input.write('/model beta/shared'); term.key('return'); assert.equal(task.controls.value(), '/model beta/shared');
  assert.deepEqual(submitted.map(([text, timing]) => [text.trim(), timing]), [['/status', 'steer'], ['/model beta/shared', 'steer']]);
  task.close();
});

test('running composer uses Enter to steer and Tab to schedule while streaming output preserves the draft', async t => {
  const term = terminal(t), controller = new AbortController(), session = {}, queue = new MessageQueue(() => session);
  const task = term.ui.startTaskInput({ controller, messages: () => queue.items, onSubmit: (text, timing) => queue.enqueue(text, timing) });
  term.input.write('please change this'); term.ui.write('Streaming first'); term.ui.write(' second');
  term.input.write(' now'); term.key('return');
  term.input.write('do this afterward'); term.key('tab');
  await paint();
  assert.deepEqual(queue.items.map(item => [item.text, item.timing]), [['please change this now', 'steer'], ['do this afterward', 'after']]);
  assert.match(clean(term.text()), /Next tool boundary/); assert.match(clean(term.text()), /After task/);
  term.ui.write(' third\n'); term.input.write('unfinished draft');
  term.output.columns = 26; term.output.rows = 10; term.output.emit('resize'); await paint();
  task.close(); term.ui.taskInput = undefined;
  assert.equal(term.ui.draft, 'unfinished draft'); assert.equal(controller.signal.aborted, false);
  assert.match(clean(term.text()), /Streaming first second third/);
  const pending = term.ui.prompt(); term.key('return'); assert.equal(await pending, 'unfinished draft');
});
test('running Escape cancels, Ctrl+C clears only the draft, and permission prompts temporarily own input', async t => {
  const term = terminal(t), restore = term.ui.enterTerminal(), controller = new AbortController(), queued = [];
  const task = term.ui.startTaskInput({ controller, onSubmit: (text, timing) => queued.push({ text, timing }) });
  term.input.write('discard draft\x03'); assert.equal(controller.signal.aborted, false); assert.equal(task.controls.value(), '');
  term.input.write('keep draft'); task.pause();
  const permission = term.ui.select('Permission', [{ value: 'deny' }, { value: 'allow' }]);
  term.input.write('\x1b[B\r'); assert.equal(await permission, 'allow'); assert.equal(queued.length, 0);
  task.resume(); assert.equal(task.controls.value(), 'keep draft');
  term.input.write('\x1b'); await new Promise(resolve => setTimeout(resolve, 130));
  assert.equal(controller.signal.aborted, true); task.close(); term.ui.taskInput = undefined; restore();
  assert.equal(term.ui.draft, 'keep draft'); assert.equal(term.input.listenerCount('data'), 0);
});
test('Ctrl+V inserts clipboard content into the running draft without steering or queueing', async t => {
  const term = terminal(t), sent = [], controller = new AbortController();
  let resolveClipboard, reads = 0;
  term.ui.readClipboard = () => { reads++; return new Promise(resolve => { resolveClipboard = resolve; }); };
  const task = term.ui.startTaskInput({ controller, onSubmit: (text, timing) => sent.push({ text, timing }) });
  term.input.write('before '); term.input.write('\x16'); await paint();
  term.key('return'); term.key('tab'); term.input.write('\x16');
  assert.equal(reads, 1); assert.deepEqual(sent, []);
  resolveClipboard('first\r\n\tsecond\rthird\n'); await paint(); await paint();
  assert.equal(task.controls.value(), 'before first\n\tsecond\nthird\n'); assert.deepEqual(sent, []);
  term.key('tab'); assert.deepEqual(sent, [{ text: 'before first\n\tsecond\nthird\n', timing: 'after' }]);
  task.close();
});

test('Ctrl+V failure and delayed clipboard completion cannot corrupt or submit another prompt', async t => {
  const term = terminal(t); let resolveClipboard;
  term.ui.readClipboard = () => new Promise(resolve => { resolveClipboard = resolve; });
  const first = term.ui.prompt(); term.input.write('\x16'); await paint(); term.key('d', { ctrl: true });
  assert.equal(await first, null);
  const second = term.ui.prompt(); term.type('new draft'); resolveClipboard('stale\n\t'); await paint();
  term.key('return'); assert.equal(await second, 'new draft');
  term.ui.readClipboard = async () => { throw new Error('Clipboard unavailable'); };
  const third = term.ui.prompt(); term.type('preserved'); term.input.write('\x16'); await paint(); await paint();
  term.key('return'); assert.equal(await third, 'preserved');
});

test('unmarked multiline paste keeps tabs and slash commands in the draft until a separate submit', async t => {
  const term = terminal(t), sent = [];
  const task = term.ui.startTaskInput({ controller: new AbortController(), onSubmit: (text, timing) => sent.push({ text, timing }) });
  term.input.write('first\r\n\t/exit\nlast\n'); await paint();
  assert.deepEqual(sent, []); assert.equal(task.controls.value(), 'first\n\t/exit\nlast\n');
  term.key('return'); assert.deepEqual(sent, [{ text: 'first\n\t/exit\nlast\n', timing: 'steer' }]); task.close();
});

test('fragmented bracketed paste preserves CRLF without treating embedded Ctrl+V as a clipboard request', async t => {
  const term = terminal(t); let reads = 0; term.ui.readClipboard = async () => { reads++; return 'wrong'; };
  const prompt = term.ui.prompt();
  for (const part of ['\x1b[20', '0~one\r', '\n\ttwo\x16', '\x1b[201~']) term.input.write(part);
  await paint(); assert.equal(reads, 0);
  term.key('return'); assert.equal(await prompt, 'one\n\ttwo');
});

test('running bracketed paste never schedules or submits messages until an explicit key', async t => {
  const term = terminal(t), controller = new AbortController(), queued = [];
  const task = term.ui.startTaskInput({ controller, onSubmit: (text, timing) => queued.push({ text, timing }) });
  term.input.write('\x1b[200~line one\nline two\t\x1b[201~'); await paint(); assert.equal(queued.length, 0);
  term.key('tab'); assert.equal(queued.length, 1); assert.equal(queued[0].timing, 'after'); assert.equal(queued[0].text, 'line one\nline two\t');
  task.close(); term.ui.taskInput = undefined;
});

test('selector uses arrow keys, honors the current selection and restores terminal state', async t => {
  const term = terminal(t);
  const pending = term.ui.select('Models', [{ value: 'one' }, { value: 'two' }, { value: 'three' }], { initial: 'two' });
  term.key('down'); term.key('return');
  assert.equal(await pending, 'three'); assert.match(clean(term.text()), /Models · three/);
});
test('selector searches model IDs and provider labels and supports escape cancellation', async t => {
  const term = terminal(t);
  let pending = term.ui.select('Models', [{ value: 'a/shared', label: 'shared', description: 'alpha' }, { value: 'b/shared', label: 'shared', description: 'beta' }]);
  term.type('beta'); term.key('return'); assert.equal(await pending, 'b/shared');
  pending = term.ui.select('Models', [{ value: 'one' }]); term.key('escape'); assert.equal(await pending, null);
});
test('selector scrolls a large catalog, handles tiny terminals and permits custom IDs', async t => {
  const term = terminal(t, { columns: 34, rows: 10 });
  let pending = term.ui.select('Models', Array.from({ length: 1000 }, (_, index) => ({ value: 'model-' + index })));
  assert.ok(term.text().length < 1000); term.key('end'); await paint(); term.key('return'); assert.equal(await pending, 'model-999');
  pending = term.ui.select('Models', [], { allowCustom: true }); term.type('org/custom'); term.key('return'); assert.equal(await pending, 'org/custom');
});
test('slash menu selects a command with arrows and completes commands and provider arguments with Tab', async t => {
  const term = terminal(t); term.ui.complete = line => commandCompletions(line, { providers: ['alpha', 'beta'] });
  let pending = term.ui.prompt(); term.type('/'); term.key('down'); term.key('return'); assert.equal(await pending, '/provider');
  pending = term.ui.prompt(); term.type('/pro'); term.key('tab'); term.type('be'); term.key('tab'); term.key('return'); assert.equal((await pending).trim(), '/provider beta');
});
test('bracketed paste keeps newlines and slash text in the draft until explicit Enter', async t => {
  const term = terminal(t); let finished = false;
  const pending = term.ui.prompt().then(value => { finished = true; return value; });
  term.input.write('\x1b[200~hello\n/exit\x1b[201~'); await paint(); assert.equal(finished, false);
  term.key('return'); assert.equal(await pending, 'hello\n/exit');
});
test('large pasted blocks render compactly and submit their full original text', async t => {
  const term = terminal(t), content = 'abcdefghij'.repeat(90);
  const pending = term.ui.prompt(); term.type('Before ');
  term.input.write('\x1b[200~' + content + '\x1b[201~'); term.type(' after'); await paint();
  assert.match(clean(term.text()), /\[Pasted Content 900 chars\]/);
  assert.ok(!term.text().includes(content));
  term.key('return'); assert.equal(await pending, 'Before ' + content + ' after');
  assert.ok(!term.text().includes(content), 'committed prompt stays compact too');
  const recalled = term.ui.prompt(); term.key('up'); await paint(); term.key('return');
  assert.equal(await recalled, 'Before ' + content + ' after');
});
test('paste blocks preserve neighboring text through arrows, deletion and multiple inserts', async t => {
  const term = terminal(t), content = 'line one\n'.repeat(100), second = 'b'.repeat(501);
  const pending = term.ui.prompt(); term.type('prefix ');
  term.input.write('\x1b[200~' + content + '\x1b[201~');
  term.key('left'); term.type('X'); term.key('right');
  term.input.write('\x1b[200~' + second + '\x1b[201~');
  term.key('backspace', { ctrl: true }); term.key('backspace');
  term.type('suffix'); term.key('return'); assert.equal(await pending, 'prefix Xsuffix');
});
test('large pasted drafts survive permission prompts and queue full content using Tab', async t => {
  const term = terminal(t), controller = new AbortController(), queued = [], content = '🙂'.repeat(500);
  const task = term.ui.startTaskInput({ controller, onSubmit: (text, timing) => queued.push({ text, timing }) });
  term.input.write('\x1b[200~' + content + '\x1b[201~'); task.pause(); task.resume(); await paint();
  assert.match(clean(term.text()), /\[Pasted Content 500 chars\]/);
  assert.equal(queued.length, 0); term.key('tab');
  assert.deepEqual(queued, [{ text: content, timing: 'after' }]);
  task.close(); term.ui.taskInput = undefined;
});
test('Tab then Enter on a command opens its picker without choosing an implicit argument', async t => {
  const term = terminal(t); term.ui.complete = line => commandCompletions(line, { models: [{ provider: 'alpha', id: 'coder' }] });
  const pending = term.ui.prompt(); term.type('/mo'); term.key('tab'); term.key('return'); assert.equal((await pending).trim(), '/model');
});
test('multiline arrows move within the draft and Ctrl+Backspace removes a word', async t => {
  const term = terminal(t); const pending = term.ui.prompt();
  term.type('first line'); term.key('return', { meta: true }); term.type('last'); term.key('up'); term.key('home'); term.type('X'); term.key('down'); term.key('end'); term.type(' word'); term.key('backspace', { ctrl: true }); term.key('return');
  assert.equal(await pending, 'Xfirst line\nlast ');
});
test('composer edits graphemes, supports multiline input and keeps draft history', async t => {
  const term = terminal(t);
  let pending = term.ui.prompt(); term.type('A😀é'); term.key('left'); term.key('backspace'); term.key('end'); term.key('return', { meta: true }); term.type('next'); term.key('return');
  assert.equal(await pending, 'Aé\nnext');
  pending = term.ui.prompt(); term.type('draft'); term.key('up'); term.key('down'); term.key('return'); assert.equal(await pending, 'draft');
});
test('Ctrl+C clears a nonempty draft; on an empty draft it exits cleanly', async t => {
  const term = terminal(t); const pending = term.ui.prompt(); term.type('unfinished'); term.key('c', { ctrl: true }); term.type('replacement'); term.key('return'); assert.equal(await pending, 'replacement');
  const cancelled = term.ui.prompt(); term.key('c', { ctrl: true }); assert.equal(await cancelled, null);
});
test('Escape dismisses completion without changing the draft, and resize repaints safely', async t => {
  const term = terminal(t); term.ui.complete = commandCompletions;
  const pending = term.ui.prompt(); term.type('/mo'); term.key('escape'); term.output.columns = 27; term.output.emit('resize'); await paint(); term.key('return'); assert.equal(await pending, '/mo');
});
test('terminal width handles emoji and combining marks and clips long text', () => {
  assert.equal(width('a😀é界'), 6); assert.equal(width('\x1b[36mhello\x1b[0m'), 5);
  assert.equal(clip('abc😀def', 6), 'abc😀…'); assert.ok(width(clip('界'.repeat(20), 15)) <= 15);
});
test('command catalog includes working aliases and context-aware completions', () => {
  assert.ok(COMMANDS.length >= 25); assert.equal(new Set(COMMANDS.map(item => item.name)).size, COMMANDS.length);
  assert.equal(canonicalCommand('/mode'), '/permissions'); assert.equal(canonicalCommand('/profile'), '/provider');
  const context = { models: [{ provider: 'alpha', id: 'shared' }, { provider: 'beta', id: 'shared' }], keys: ['primary', 'backup'] };
  assert.deepEqual(commandCompletions('/model beta', context).map(item => item.value), ['/model beta/shared']);
  assert.deepEqual(commandCompletions('/keys use ba', context).map(item => item.value), ['/keys use backup']);
  assert.deepEqual(commandCompletions('ordinary text'), []);
});

test('real arrow bytes work when the UI output stream is redirected', async t => {
  const term = terminal(t); term.output.isTTY = false;
  term.ui.history = ['previous task'];
  let pending = term.ui.prompt();
  term.input.write('draft\x1b[A\x1b[B\r');
  assert.equal(await pending, 'draft');
  pending = term.ui.select('Choose', [{ value: 'one' }, { value: 'two' }]);
  term.input.write('\x1b[B\r'); assert.equal(await pending, 'two');
  assert.ok(!term.text().includes('^[[B'));
});
for (const sequence of ['\x1b[127;5u', '\x1b[8;5u', '\x1b[27;5;8~', '\x1b[27;5;127~', '\x1b\x7f', '\x17', ...(process.platform === 'win32' ? ['\x08'] : [])]) {
  test(`word deletion decodes terminal bytes ${JSON.stringify(sequence)}`, async t => {
    const term = terminal(t), pending = term.ui.prompt();
    term.input.write('keep remove');

    for (const byte of sequence) { term.input.write(byte); await paint(); }
    term.input.write('word'); term.key('return'); assert.equal(await pending, 'keep word');
  });
}
test('plain DEL Backspace deletes one character in the composer', async t => {
  const term = terminal(t), pending = term.ui.prompt();
  term.input.write('abc\x7f\r'); assert.equal(await pending, 'ab');
});
for (const platform of ['win32', 'linux', 'darwin']) {
  test(`${platform}: legacy Backspace bytes and explicit modifiers stay distinct`, () => {
    const input = new PassThrough(), keys = [];
    const stop = listenKeys(input, (_, key) => keys.push(key), { platform });
    input.write('\x7f\x08\x1b[127u\x1b[8u\x1b[127;5u\x1b[8;5u'); stop();
    assert.deepEqual(keys.map(key => [key.name, key.ctrl]), [
      ['backspace', false], ['backspace', platform === 'win32'],
      ['backspace', false], ['backspace', false], ['backspace', true], ['backspace', true],
    ]);
  });
}
test('legacy Ctrl+End remains navigation rather than being mistaken for Backspace', async t => {
  const term = terminal(t), pending = term.ui.prompt();
  term.input.write('abc\x1b[D\x1b[D\x1b[8;5~X\r'); assert.equal(await pending, 'abcX');
});
test('terminal ownership stays raw through questions, menus, cancellation, and idle work', async t => {
  const term = terminal(t), restore = term.ui.enterTerminal();
  let pending = term.ui.question('Name: '); term.input.write('example'); term.key('return'); assert.equal(await pending, 'example');
  assert.equal(term.input.isRaw, true); await paint(); assert.equal(term.input.isRaw, true);
  pending = term.ui.select('Choose', [{ value: 'one' }]); term.input.write('\x03'); assert.equal(await pending, null); assert.equal(term.input.isRaw, true);
  const controller = new AbortController(), stop = term.ui.watchCancel(controller); term.input.write('\x03'); await paint(); assert.equal(controller.signal.aborted, false); term.key('escape'); assert.equal(controller.signal.aborted, true); stop(); assert.equal(term.input.isRaw, true);
  pending = term.ui.prompt(); term.input.write('good'); term.key('return'); assert.equal(await pending, 'good'); restore();
  assert.equal(term.input.listenerCount('data'), 0);
});
test('secret prompts cancel a nonempty value and never expose secrets or use history', async t => {
  const term = terminal(t); term.ui.history = ['sensitive history'];
  const pending = term.ui.secret('Key: '); term.input.write('very-secret'); await paint();
  assert.ok(!term.text().includes('very-secret')); assert.ok(!term.text().includes('sensitive history'));
  term.input.write('\x03'); assert.equal(await pending, null); assert.deepEqual(term.ui.history, ['sensitive history']);
});
test('fragmented UTF-8 and unknown escape sequences do not corrupt the draft', async t => {
  const term = terminal(t), pending = term.ui.prompt(), bytes = Buffer.from('a😀界');
  for (const byte of bytes) term.input.write(Buffer.from([byte]));
  term.input.write('\x1b[999~\r'); assert.equal(await pending, 'a😀界');
});
test('Ctrl+Backspace also deletes words in menu searches', async t => {
  const term = terminal(t), pending = term.ui.select('Choose', [{ value: 'first target' }, { value: 'second' }]);
  term.input.write('first wrong\x1b[127;5utarget\r'); assert.equal(await pending, 'first target');
});
test('ordinary Backspace edits menu searches and masked keys one character at a time', async t => {
  const term = terminal(t);
  let pending = term.ui.select('Choose', [{ value: 'first target' }, { value: 'other' }]);
  term.input.write('first targex\x7ft\r'); assert.equal(await pending, 'first target');
  pending = term.ui.secret('Key: ');
  term.input.write('secret-keyX\x7f\r'); assert.equal(await pending, 'secret-key');
  pending = term.ui.prompt();
  term.input.write('keep remove tail\x1b[D\x1b[D\x1b[D\x1b[D\x1b[127;5u\r');
  assert.equal(await pending, 'keep tail');
});
test('idle Ctrl+C is handled without stealing Ctrl+C from an active editor', async t => {
  const term = terminal(t); let interruptions = 0;
  const restore = term.ui.enterTerminal({ onInterrupt: () => { interruptions++; } });
  term.input.write('\x03'); await paint(); assert.equal(interruptions, 1);
  const pending = term.ui.prompt(); term.input.write('draft\x03replacement\r'); assert.equal(await pending, 'replacement');
  assert.equal(interruptions, 1); restore();
});
test('closing a session pauses initially untouched input so the CLI can exit', () => {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = true; input.isRaw = false; input.setRawMode = raw => { input.isRaw = raw; };
  assert.equal(input.readableFlowing, null);
  const ui = new UI({ input, output, color: false }), restore = ui.enterTerminal();
  restore(); assert.equal(input.isPaused(), true); assert.equal(input.isRaw, false); assert.equal(input.listenerCount('data'), 0);
});
