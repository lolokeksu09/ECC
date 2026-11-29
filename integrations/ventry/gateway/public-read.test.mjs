import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicBackend } from './public-read.mjs';

const invoke = (backend, target) => backend.call({ name: 'read', arguments: { target } });
const read = result => JSON.parse(result.content[0].text);

test('fixed GET targets, no credentials or redirects, typed output only', async () => {
  const backend = createPublicBackend(async (url, init) => {
    assert.equal(url, 'https://ventrylab.top/version.json');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(init.signal instanceof AbortSignal, true);
    return Response.json({ commit: 'a'.repeat(40), secret: 'DO_NOT_RETURN' });
  });
  assert.deepEqual([...backend.tools], ['read']);
  const [tool] = await backend.list();
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.inputSchema.additionalProperties, false);
  const result = await invoke(backend, 'site_revision');
  assert.equal(result.isError, false);
  assert.equal(read(result).commit, 'a'.repeat(40));
  assert.equal(JSON.stringify(result).includes('DO_NOT_RETURN'), false);
});

test('unknown targets, URLs, extra keys and methods fail before network', async () => {
  let calls = 0;
  const backend = createPublicBackend(async () => { calls++; throw Error('unexpected'); });
  for (const target of ['http://127.0.0.1/', 'https://169.254.169.254/', '__proto__', 'constructor', null]) {
    assert.equal((await invoke(backend, target)).isError, true);
  }
  for (const args of [{ target: 'site_health', method: 'POST' }, { target: 'site_health', url: 'https://example.com' }, {}, []]) {
    assert.equal((await backend.call({ name: 'read', arguments: args })).isError, true);
  }
  assert.equal((await backend.call({ name: 'write', arguments: { target: 'site_health' } })).isError, true);
  assert.equal(calls, 0);
});

test('expected public denial is not an entitlement test', async () => {
  const backend = createPublicBackend(async () => new Response('private response ignored', { status: 404 }));
  const result = await invoke(backend, 'license_public_root');
  assert.equal(result.isError, false);
  assert.equal(read(result).http_status, 404);
  assert.equal(JSON.stringify(result).includes('private response'), false);
});

test('reject redirects, bad content, oversized body and transport errors', async () => {
  for (const fetcher of [
    async () => new Response('', { status: 302, headers: { Location: 'http://127.0.0.1/' } }),
    async () => new Response('not ok'),
    async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
    async () => { throw Error('DO_NOT_RETURN'); },
  ]) {
    const result = await invoke(createPublicBackend(fetcher), 'site_health');
    assert.equal(result.isError, true);
    assert.equal(JSON.stringify(result).includes('DO_NOT_RETURN'), false);
  }
});

test('dashboard and snapshot only expose validated markers and aggregate counts', async () => {
  const snapshot = { collected_at: '2026-11-29T12:08:15Z', summary: { total: 82, available: 82, archived: 0, unverified: 0 }, repos: { secret: 'DO_NOT_RETURN' } };
  const backend = createPublicBackend(async url => url.endsWith('.json') ? Response.json(snapshot) : new Response('Эффективность CI'));
  const result = await invoke(backend, 'engineering_snapshot');
  assert.equal(read(result).total, 82);
  assert.equal(JSON.stringify(result).includes('DO_NOT_RETURN'), false);
  assert.equal(read(await invoke(backend, 'engineering_dashboard')).ci_panel_marker, true);
  snapshot.summary.available = 81;
  assert.equal((await invoke(backend, 'engineering_snapshot')).isError, true);
});

test('abort and concurrency are bounded', async () => {
  const controller = new AbortController();
  controller.abort();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const backend = createPublicBackend(async () => { calls++; await pending; return new Response('ok'); });
  assert.equal((await backend.call({ name: 'read', arguments: { target: 'site_health' } }, controller.signal)).isError, true);
  const first = invoke(backend, 'site_health');
  const second = invoke(backend, 'site_health');
  assert.equal((await invoke(backend, 'site_health')).isError, true);
  assert.equal(calls, 2);
  release();
  assert.equal((await first).isError, false);
  assert.equal((await second).isError, false);
});
