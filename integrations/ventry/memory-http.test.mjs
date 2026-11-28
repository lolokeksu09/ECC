import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('real ECC memory service through private HTTP transport', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ecc-http-'));
  const token = randomBytes(32).toString('hex');
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, [fileURLToPath(new URL('./memory-http.mjs', import.meta.url))], {
    env: { ...process.env, ECC_BRIDGE_TOKEN: token, ECC_BRIDGE_PORT: String(port), ECC_MEMORY_PROJECT_ROOT: root, ECC_MEMORY_ALLOW_USER_SCOPE: '1' },
    stdio: 'inherit'
  });
  const base = 'http://127.0.0.1:' + port;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  let seq = 0;
  const post = (method, params, notification = false, override = {}) => fetch(base + '/mcp', {
    method: 'POST', headers: { ...headers, ...override }, signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id: ++seq }), method, params })
  });
  const rpc = async (method, params) => {
    const r = await post(method, params);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.error, undefined, JSON.stringify(body));
    assert.notEqual(body.result?.isError, true, JSON.stringify(body));
    return body.result;
  };
  const call = (name, args) => rpc('tools/call', { name, arguments: args });
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { ready = (await fetch(base + '/healthz', { headers, signal: AbortSignal.timeout(1000) })).ok; } catch { ready = false; }
      if (ready || child.exitCode !== null) break;
      await delay(100);
    }
    assert.ok(ready, 'bridge did not start');
    assert.equal((await post('tools/list', {}, false, { authorization: 'Bearer wrong' })).status, 401);
    assert.equal((await post('tools/list', {}, false, { origin: 'https://example.invalid' })).status, 403);
    assert.equal((await post('tools/list', {})).status, 404);
    const init = await post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'integration-test', version: '1' } });
    assert.equal(init.status, 200);
    headers['mcp-session-id'] = init.headers.get('mcp-session-id');
    assert.ok(headers['mcp-session-id']);
    headers['mcp-protocol-version'] = (await init.json()).result.protocolVersion;
    assert.equal((await post('notifications/initialized', {}, true)).status, 202);
    const list = await rpc('tools/list', {});
    assert.deepEqual(list.tools.map(t => t.name).sort(), ['memory_doctor', 'memory_read', 'memory_save', 'memory_search']);
    const saved = await call('memory_save', { title: 'Synthetic QA note', body: 'A unique orchid integration fixture.', scope: 'project' });
    const id = JSON.parse(saved.content[0].text).memory.id;
    assert.ok(id);
    const search = await call('memory_search', { query: 'orchid' });
    assert.ok(JSON.parse(search.content[0].text).results.some(r => r.memory.id === id));
    const read = await call('memory_read', { id });
    assert.match(JSON.parse(read.content[0].text).memory.body, /orchid/);
    const doctor = await call('memory_doctor', {});
    assert.equal(JSON.parse(doctor.content[0].text).ok, true);
    const forbidden = await post('tools/call', { name: 'memory_search', arguments: { scopes: ['user'] } });
    assert.equal(forbidden.status, 200);
    assert.equal((await forbidden.json()).error.code, -32602);
    const unknown = await post('tools/call', { name: 'shell', arguments: {} });
    assert.equal((await unknown.json()).error.code, -32602);
    assert.equal((await fetch(base + '/mcp', { method: 'DELETE', headers })).status, 204);
    assert.equal((await post('tools/list', {})).status, 404);
  } finally {
    if (child.exitCode === null) {
      await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
    }
    await rm(root, { recursive: true, force: true });
  }
});
