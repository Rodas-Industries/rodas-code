import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchHtml, searchWeb, WEB_SEARCH_TOOL } from '../src/web-search.mjs';
import { WorkspaceTools } from '../src/tools.mjs';
import { buildRequest } from '../src/providers.mjs';
import { workspace } from './helpers.mjs';

const html = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs%3Fa%3D1%26b%3D2">Docs &amp; examples</a><a class="result__snippet">Read <b>documentation</b> &#x1F680;</a><a href="https://second.test/" class="result__a">Second</a><div class="result__snippet">Another source.</div>';

test('search HTML produces decoded source URLs and snippets without running markup', () => {
  const results = parseSearchHtml(html);
  assert.deepEqual(results, [{ title: 'Docs & examples', url: 'https://example.com/docs?a=1&b=2', snippet: 'Read documentation 🚀' }, { title: 'Second', url: 'https://second.test/', snippet: 'Another source.' }]);
  assert.equal(parseSearchHtml(html + html).length, 2);
  assert.equal(parseSearchHtml('<a class="result__a" href="javascript:alert(1)">Unsafe</a>' + html).length, 2);
  assert.deepEqual(parseSearchHtml('<div class="no-results">No results found</div>'), []);
  assert.throws(() => parseSearchHtml('<form class="anomaly-modal">Challenge</form>'), /verification challenge/);
  assert.throws(() => parseSearchHtml('<h1>Unexpected upstream response</h1>'), /no readable result/);
});

test('DuckDuckGo search needs no key and sends only the public query', async () => {
  const result = await searchWeb({ query: 'docs & examples', num_results: 1 }, { env: {}, fetcher: async (url, options) => {
    assert.equal(url.origin, 'https://html.duckduckgo.com'); assert.equal(url.searchParams.get('q'), 'docs & examples');
    assert.equal(options.redirect, 'error'); assert.deepEqual(options.headers, { Accept: 'text/html' });
    return new Response(html);
  } });
  assert.equal(result.results.length, 1); assert.equal(result.provider, 'DuckDuckGo');
});

test('Brave credentials stay in their own header and result URLs are validated', async () => {
  const result = await searchWeb({ query: 'public docs', num_results: 3 }, { env: { BRAVE_SEARCH_API_KEY: 'search-fixture-key' }, fetcher: async (url, options) => {
    assert.equal(url.origin, 'https://api.search.brave.com'); assert.equal(url.searchParams.get('count'), '3');
    assert.equal(options.headers['X-Subscription-Token'], 'search-fixture-key');
    assert.ok(!url.href.includes('search-fixture-key')); assert.equal(options.headers.Authorization, undefined);
    return Response.json({ web: { results: [{ title: 'Docs', url: 'https://example.test/', description: 'Useful <b>docs</b>' }, { title: 'Unsafe', url: 'file:///secret' }, { title: 'Duplicate', url: 'https://example.test/' }] } });
  } });
  assert.deepEqual(result.results, [{ title: 'Docs', url: 'https://example.test/', snippet: 'Useful docs' }]);
  assert.ok(!JSON.stringify(result).includes('search-fixture-key'));
});

test('search validates inputs, bounds bodies, reports rate limits, and obeys cancellation', async () => {
  for (const args of [{ query: '', num_results: 1 }, { query: 'x'.repeat(513), num_results: 1 }, { query: 'a\0b', num_results: 1 }, { query: 'docs', num_results: 11 }]) {
    await assert.rejects(searchWeb(args, { fetcher: () => assert.fail('Invalid input reached network') }));
  }
  const args = { query: 'docs', num_results: 1 };
  await assert.rejects(searchWeb(args, { env: {}, fetcher: async () => new Response('busy', { status: 429 }) }), /HTTP 429/);
  await assert.rejects(searchWeb(args, { env: {}, fetcher: async () => new Response('x'.repeat(2_000_001)) }), /exceeds 2 MB/);
  await assert.rejects(searchWeb(args, { env: { BRAVE_SEARCH_API_KEY: 'fixture' }, fetcher: async () => new Response('invalid') }), /invalid JSON/);
  const controller = new AbortController(); controller.abort(new Error('Stopped'));
  await assert.rejects(searchWeb(args, { signal: controller.signal, fetcher: () => assert.fail('Cancelled search reached network') }), /Stopped/);
});

test('web_search is available read-only and returns untrusted, citable results as a native tool result', async t => {
  const cwd = await workspace(t), tools = new WorkspaceTools({ cwd, mode: 'read-only', webSearch: async (args, { signal }) => {
    assert.equal(args.query, 'public docs'); assert.equal(signal, undefined);
    return { provider: 'Fixture', query: args.query, results: [{ title: 'Docs', url: 'https://example.test/', snippet: 'Read docs' }] };
  } });
  const result = await tools.execute('web_search', { query: 'public docs', num_results: 1 });
  assert.equal(result.isError, false); assert.match(result.text, /Untrusted search results/); assert.match(result.text, /https:\/\/example.test/);
  const invalid = await tools.execute('web_search', { query: 'public docs', num_results: 1, hidden: true });
  assert.equal(invalid.isError, true);
  for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini', 'gemini-interactions']) {
    const request = buildRequest({ model: 'fixture', protocol }, [], [WEB_SEARCH_TOOL], 'Find public docs');
    assert.ok(JSON.stringify(request).includes('web_search'), protocol);
  }
});
