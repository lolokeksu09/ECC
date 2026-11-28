import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { createGateway, loadAuthorization } from './server.mjs';
import { collectOperatorStatus, fetchOperatorStatus, statusEndpoint } from './operator-status.mjs';

const resource = 'https://engineering.example.invalid/mcp';
const issuer = 'https://id.example.invalid';
const owner = 'synthetic-owner';
const authorization = loadAuthorization({
  VENTRY_MCP_RESOURCE: resource,
  VENTRY_OAUTH_ISSUER: issuer,
  VENTRY_OAUTH_JWKS: issuer + '/jwks',
  VENTRY_OAUTH_SUBJECT: owner,
});
async function fixture(t, operatorEnabled) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const mint = (claims = {}) => new SignJWT({
    sub: owner, aud: resource, iss: issuer, scope: 'ventry:status', ...claims,
  }).setProtectedHeader({ alg: 'RS256' }).setIssuedAt()
    .setExpirationTime(claims.exp ?? '5m').sign(privateKey);
  let discovery = 0;
  let calls = 0;
  const backends = new Map([
    ['ecc', {
      tools: new Set(['memory_doctor', 'memory_read']),
      list: async () => {
        discovery++;
        return [{ name: 'memory_doctor', description: 'PRIVATE_FIXTURE', inputSchema: {} },
          { name: 'not_allowed' }];
      },
      call: async () => { calls++; throw Error('unexpected tool call'); },
    }],
    ['repomix', {
      tools: new Set(['pack_repository']),
      list: async () => { throw Error('PRIVATE_BACKEND_ERROR'); },
      call: async () => { calls++; throw Error('unexpected tool call'); },
    }],
  ]);
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const bindPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const gateway = createGateway({ authorization, backends, bindPort, keySource: publicKey, operatorEnabled });
  gateway.listen(bindPort, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => { gateway.close(resolve); gateway.closeAllConnections(); }));
  const addr = 'http://127.0.0.1:' + bindPort;
  const request = (path, token, options = {}) => fetch(addr + path, {
    ...options,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...options.headers },
  });
  return { request, mint, counts: () => ({ discovery, calls }) };
}

test('operator route is disabled by default', async t => {
  const f = await fixture(t, undefined);
  assert.equal((await f.request('/operator/status', await f.mint())).status, 404);
  assert.deepEqual(f.counts(), { discovery: 0, calls: 0 });
});

test('operator status is owner-bound, separately scoped, read-only and sanitized', async t => {
  const f = await fixture(t, true);
  const token = await f.mint();
  for (const [claims, expected] of [
    [{ sub: 'other' }, 401], [{ aud: 'https://other.invalid/mcp' }, 401],
    [{ iss: 'https://other.invalid' }, 401], [{ exp: 1 }, 401],
    [{ scope: 'ventry:tools' }, 403], [{ scope: 'unrelated' }, 403],
  ]) assert.equal((await f.request('/operator/status', await f.mint(claims))).status, expected);
  assert.equal((await f.request('/operator/status')).status, 401);
  assert.equal((await f.request('/operator/status', token, { headers: { Origin: 'https://chatgpt.com' } })).status, 403);
  assert.equal((await f.request('/operator/status?backend=ecc', token)).status, 404);
  assert.equal((await f.request('/operator/status', token, { method: 'POST' })).status, 405);
  const deniedMcp = await f.request('/mcp', token, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(deniedMcp.status, 403);
  assert.deepEqual(f.counts(), { discovery: 0, calls: 0 });

  const response = await f.request('/operator/status', token);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  const body = await response.json();
  assert.equal(body.version, 1);
  assert.equal(body.mode, 'catalog-discovery');
  assert.deepEqual(body.engines, [
    { id: 'ecc', state: 'partial', expected: 2, discovered: 1 },
    { id: 'repomix', state: 'unavailable', expected: 1, discovered: null },
    { id: 'playwright', state: 'not-configured', expected: null, discovered: null },
    { id: 'maestro', state: 'not-configured', expected: null, discovered: null },
    { id: 'sentry', state: 'not-configured', expected: null, discovered: null },
  ]);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE_|memory_doctor|not_allowed|synthetic-owner/);
  assert.deepEqual(f.counts(), { discovery: 1, calls: 0 });
});

test('catalog deadline and unique allowlisted counts', async () => {
  const rows = new Map([
    ['ecc', { tools: new Set(['doctor']) }],
    ['repomix', { tools: new Set(['pack']) }],
  ]);
  const value = await collectOperatorStatus(rows, id => id === 'ecc' ?
    Promise.resolve([{ name: 'doctor' }, { name: 'doctor' }, { name: 'other' }]) :
    new Promise(resolve => setTimeout(() => resolve([]), 100)), 10);
  assert.deepEqual(value.engines.slice(0, 2), [
    { id: 'ecc', state: 'available', expected: 1, discovered: 1 },
    { id: 'repomix', state: 'unavailable', expected: 1, discovered: null },
  ]);
});

test('operator client restricts endpoint and strips unexpected response fields', async () => {
  for (const invalid of ['http://example.invalid/mcp','https://user@example.invalid/mcp',
    'https://example.invalid/mcp?token=bad','https://example.invalid/other']) {
    assert.throws(() => statusEndpoint(invalid));
  }
  const value = await collectOperatorStatus(new Map(), () => { throw Error('unexpected'); });
  const result = await fetchOperatorStatus({ resource, token: 'header.payload.signature',
    fetchImpl: async (url, init) => {
      assert.equal(url.href, 'https://engineering.example.invalid/operator/status');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer header.payload.signature');
      return Response.json({ ...value, private: 'PRIVATE_FIXTURE', engines: value.engines.map(row => ({...row, extra:'PRIVATE_FIXTURE'})) });
    } });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FIXTURE/);
  await assert.rejects(fetchOperatorStatus({ resource, token: 'header.payload.signature',
    fetchImpl: async () => Response.json({ ...value, engines: [] }) }), /Invalid status response/);
  await assert.rejects(fetchOperatorStatus({ resource, token: 'header.payload.signature',
    fetchImpl: async () => new Response('private response body', { status: 403 }) }), /request rejected/);
});
