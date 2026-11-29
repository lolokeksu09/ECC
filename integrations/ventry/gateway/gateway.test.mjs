import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { generateKeyPair, SignJWT } from 'jose';
import { createGateway, loadAuthorization } from './server.mjs';
import { loadBackends } from './backends.mjs';
import { createSitesRelay } from './sites-relay.mjs';
import { createPublicBackend } from './public-read.mjs';

const resource = 'https://engineering.example.invalid/mcp';
const issuer = 'https://id.example.invalid';
const metadata = '/.well-known/oauth-protected-resource/mcp';
const owner = 'synthetic-owner';
const env = {
  VENTRY_MCP_RESOURCE: resource,
  VENTRY_OAUTH_ISSUER: issuer,
  VENTRY_OAUTH_SUBJECT: owner,
  VENTRY_OAUTH_JWKS: issuer + '/jwks',
};
const backendToken = randomBytes(32).toString('hex');
const memoryBridge = fileURLToPath(new URL('../memory-http.mjs', import.meta.url));

async function listen(server, t, preferred = 0) {
  server.listen(preferred, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function connect(url, token, mode, t) {
  const client = new Client({ name: 'ventry-integration-test', version: '1.0.0' }, {
    versionNegotiation: { mode },
  });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  }));
  return client;
}

test('OAuth isolation, both MCP eras and real ECC memory round trip', async t => {
  const vault = await mkdtemp(join(tmpdir(), 'ventry-gateway-test-'));
  const eccPort = await freePort();
  const startEcc = () => spawn(process.execPath, [memoryBridge], {
    env: { ...process.env, ECC_BRIDGE_TOKEN: backendToken, ECC_BRIDGE_PORT: String(eccPort),
      ECC_MEMORY_PROJECT_ROOT: vault, ECC_MEMORY_ALLOW_USER_SCOPE: '1' },
  });
  let ecc = startEcc();
  let backends;
  async function stopEcc() {
    if (ecc.exitCode !== null || ecc.signalCode !== null) return;
    ecc.kill();
    await once(ecc, 'exit');
  }
  async function ensureEccReady() {
    for (let index = 0; index < 100 && ecc.exitCode === null; index++) {
      try {
        const response = await fetch('http://127.0.0.1:' + eccPort + '/mcp', { signal: AbortSignal.timeout(250) });
        await response.body?.cancel();
        if (response.status === 401) return;
      } catch {
        // The child may still be loading the native memory service.
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('native ECC bridge did not start');
  }
  t.after(async () => {
    await Promise.allSettled([...(backends?.values() ?? [])].map(backend => backend.close()));
    await stopEcc();
    await rm(vault, { recursive: true, force: true });
  });
  await ensureEccReady();

  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const authorization = loadAuthorization(env);
  const mint = (fields = {}) => new SignJWT({
    sub: owner, aud: resource, iss: issuer, scope: 'ventry:tools', ...fields,
  }).setProtectedHeader({ alg: 'RS256' }).setIssuedAt().setExpirationTime(fields.exp ?? '5m').sign(privateKey);

  backends = loadBackends({
    VENTRY_ECC_URL: 'http://127.0.0.1:' + eccPort + '/mcp',
    VENTRY_ECC_TOKEN: backendToken,
  });
  const gatewayPort = await freePort();
  const gateway = createGateway({ authorization, backends, bindPort: gatewayPort, keySource: publicKey });
  const address = 'http://127.0.0.1:' + await listen(gateway, t, gatewayPort);
  const headers = { Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json' };
  const probe = (token, overrides = {}, method = 'POST') => fetch(address + '/mcp', {
    method, headers: { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...overrides },
    body: method === 'POST' ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) : undefined,
  });
  const token = await mint();
  const metadataResponse = await fetch(address + metadata);
  assert.deepEqual(await metadataResponse.json(), {
    resource, authorization_servers: [issuer], scopes_supported: ['ventry:tools'],
  });
  const anonymous = await probe();
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
  assert.equal((await probe(backendToken)).status, 401);
  assert.equal((await probe(await mint({ sub: 'someone-else' }))).status, 401);
  assert.equal((await probe(await mint({ aud: 'https://other.example.invalid/mcp' }))).status, 401);
  assert.equal((await probe(await mint({ iss: 'https://other.example.invalid' }))).status, 401);
  assert.equal((await probe(await mint({ exp: 1 }))).status, 401);
  assert.equal((await probe(await mint({ scope: 'unrelated' }))).status, 403);
  const signatureOffset = token.lastIndexOf('.') + 1;
  const tampered = token.slice(0, signatureOffset) + (token[signatureOffset] === 'a' ? 'b' : 'a') +
    token.slice(signatureOffset + 1);
  assert.equal((await probe(tampered)).status, 401);
  assert.equal((await probe(token, { Origin: 'https://other.example.invalid' })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const req = request(address + metadata, { headers: { Host: 'unexpected.example.invalid' } }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(badHost, 403);
  assert.equal((await probe(token, {}, 'GET')).status, 405);
  const oversized = await fetch(address + '/mcp', {
    method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + token }, body: 'x'.repeat(65 * 1024),
  });
  assert.equal(oversized.status, 413);

  const legacy = await connect(address + '/mcp', token, 'legacy', t);
  const expected = ['ecc_memory_doctor', 'ecc_memory_read', 'ecc_memory_save', 'ecc_memory_search'];
  assert.deepEqual((await legacy.listTools()).tools.map(tool => tool.name).sort(), expected);
  const saved = await legacy.callTool({
    name: 'ecc_memory_save', arguments: { scope: 'project', title: 'Gateway fixture', body: 'Synthetic iris note.' },
  });
  assert.notEqual(saved.isError, true);
  const modern = await connect(address + '/mcp', token, 'auto', t);
  assert.equal(modern.getProtocolEra(), 'modern');
  assert.deepEqual((await modern.listTools()).tools.map(tool => tool.name).sort(), expected);
  const found = await modern.callTool({ name: 'ecc_memory_search', arguments: { query: 'iris' } });
  assert.match(JSON.stringify(found), /Gateway fixture/);
  const privateScope = await modern.callTool({
    name: 'ecc_memory_search', arguments: { query: 'iris', scopes: ['user'] },
  });
  assert.equal(privateScope.isError, true);
  await assert.rejects(modern.callTool({ name: 'ecc_execute', arguments: {} }), /Tool is not available|Invalid params/);
  await stopEcc();
  ecc = startEcc();
  await ensureEccReady();
  const search = () => modern.callTool({ name: 'ecc_memory_search', arguments: { query: 'iris' } });
  assert.equal((await search()).isError, true, 'a lost session fails the current call');
  assert.match(JSON.stringify(await search()), /Gateway fixture/, 'the next call connects to the restarted backend');

  const siteSettings = {
    VENTRY_SITE_OWNER_EMAIL: 'owner@example.invalid',
    VENTRY_SITE_TOKEN_ENDPOINT: issuer + '/token',
    VENTRY_SITE_CLIENT_ID: 'synthetic-relay',
    VENTRY_SITE_CLIENT_SECRET: 'synthetic-client-secret',
    VENTRY_SITE_GATEWAY_URL: resource,
  };
  let tokenRequests = 0;
  let relayCalls = 0;
  const relay = createSitesRelay(async (url, init) => {
    assert.equal(init.redirect, 'manual');
    if (url.href === siteSettings.VENTRY_SITE_TOKEN_ENDPOINT) {
      tokenRequests++;
      assert.equal(init.headers.Authorization, 'Basic ' + btoa('synthetic-relay:synthetic-client-secret'));
      assert.equal(init.body.get('resource'), resource);
      assert.equal(init.body.get('grant_type'), 'client_credentials');
      assert.equal(init.body.get('scope'), 'ventry:tools');
      return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 300 });
    }
    relayCalls++;
    assert.equal(url.href, resource);
    assert.equal(init.headers.get('authorization'), 'Bearer ' + token);
    assert.equal(init.headers.has('oai-authenticated-user-email'), false);
    assert.equal(init.headers.has('oai-authenticated-user-id'), false);
    return fetch(address + '/mcp', init);
  });
  const deniedSite = await relay.fetch(new Request('https://site.example.invalid/mcp', {
    method: 'POST', headers: { 'oai-authenticated-user-email': 'other@example.invalid', 'oai-authenticated-user-id': 'other' },
  }), siteSettings);
  assert.equal(deniedSite.status, 403);
  assert.equal(tokenRequests, 0);
  assert.equal(relayCalls, 0);

  const siteClient = new Client({ name: 'sites-fixture', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  t.after(() => siteClient.close());
  await siteClient.connect(new StreamableHTTPClientTransport(new URL('https://site.example.invalid/mcp'), {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('oai-authenticated-user-email', 'owner@example.invalid');
      headers.set('oai-authenticated-user-id', 'synthetic-site-owner');
      headers.set('authorization', 'Bearer ignored-caller-authorization');
      return relay.fetch(new Request(input, { ...init, headers }), siteSettings);
    },
  }));
  assert.equal(siteClient.getProtocolEra(), 'modern');
  assert.deepEqual((await siteClient.listTools()).tools.map(tool => tool.name).sort(), expected);
  const readViaSitesRelay = await siteClient.callTool({ name: 'ecc_memory_search', arguments: { query: 'iris' } });
  assert.match(JSON.stringify(readViaSitesRelay), /Gateway fixture/);
  const roundTripBody = 'A synthetic project note written through the Sites relay.';
  const savedViaSitesRelay = await siteClient.callTool({
    name: 'ecc_memory_save',
    arguments: { scope: 'project', title: 'Sites write fixture', body: roundTripBody },
  });
  assert.notEqual(savedViaSitesRelay.isError, true);
  const id = JSON.parse(savedViaSitesRelay.content[0].text).memory.id;
  const recovered = await siteClient.callTool({
    name: 'ecc_memory_read', arguments: { id, scope: 'project' },
  });
  assert.equal(JSON.parse(recovered.content[0].text).memory.body, roundTripBody);
  assert.equal(tokenRequests, 1);
  assert.equal(relayCalls, 5);
});

test('backend configuration requires distinct credentials and loopback destinations', () => {
  const valid = { VENTRY_ECC_URL: 'http://127.0.0.1:18084/mcp', VENTRY_ECC_TOKEN: backendToken };
  assert.throws(() => loadBackends({ ...valid, VENTRY_ECC_URL: 'https://external.example.invalid/mcp' }), /loopback/);
  assert.throws(() => loadBackends({
    ...valid, VENTRY_MAESTRO_URL: 'http://127.0.0.1:18083/mcp', VENTRY_MAESTRO_TOKEN: backendToken,
  }), /distinct/);
  assert.throws(() => loadBackends({ ...valid, VENTRY_SENTRY_TOKEN: backendToken }), /fixed organization and project/);
});

test('operator can narrow the admitted tools without expanding the built-in list', () => {
  const valid = { VENTRY_ECC_URL: 'http://127.0.0.1:18084/mcp', VENTRY_ECC_TOKEN: backendToken };
  const restricted = loadBackends({ ...valid, VENTRY_ECC_TOOLS: 'memory_doctor,memory_read' });
  assert.deepEqual([...restricted.get('ecc').tools], ['memory_doctor', 'memory_read']);
  for (const value of ['', 'memory_doctor,memory_doctor', 'memory_doctor,arbitrary_shell']) {
    assert.throws(() => loadBackends({ ...valid, VENTRY_ECC_TOOLS: value }), /VENTRY_ECC_TOOLS/);
  }
  assert.throws(() => loadBackends({ ...valid, VENTRY_MAESTRO_TOOLS: 'inspect_test_screen' }), /VENTRY_MAESTRO_TOOLS/);
});

test('Sites relay denies HTTP redirects before a signed request can reach a second host', async () => {
  const env = {
    VENTRY_SITE_OWNER_EMAIL: 'owner@example.invalid',
    VENTRY_SITE_GATEWAY_URL: resource,
    VENTRY_SITE_TOKEN_ENDPOINT: issuer + '/token',
    VENTRY_SITE_CLIENT_ID: 'relay',
    VENTRY_SITE_CLIENT_SECRET: 'synthetic-client-secret',
  };
  const requests = [];
  const relay = createSitesRelay(async (url, options) => {
    assert.equal(options.redirect, 'manual');
    requests.push(url.href);
    if (url.href === env.VENTRY_SITE_TOKEN_ENDPOINT)
      return Response.json({access_token: 'token.payload.signature', token_type: 'Bearer', expires_in: 60});
    return new Response(null, {status: 302, headers: {location: 'https://redirect.example.invalid/mcp'}});
  });
  const response = await relay.fetch(new Request('https://site.example.invalid/mcp', {
    method: 'POST',
    headers: {'content-type': 'application/json', 'oai-authenticated-user-email': env.VENTRY_SITE_OWNER_EMAIL,
      'oai-authenticated-user-id': 'owner'},
    body: JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/list'}),
  }), env);
  assert.equal(response.status, 502);
  assert.deepEqual(requests, [env.VENTRY_SITE_TOKEN_ENDPOINT, resource]);
  assert.equal(response.headers.has('location'), false);
});

test('public read is opt-in and remains behind owner OAuth in both MCP eras', async t => {
  const valid = { VENTRY_ECC_URL: 'http://127.0.0.1:18084/mcp', VENTRY_ECC_TOKEN: backendToken };
  assert.equal(loadBackends(valid).has('public'), false);
  assert.equal(loadBackends({ ...valid, VENTRY_PUBLIC_READ_ENABLED: '1' }).has('public'), true);
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const mint = (sub, scope) => new SignJWT({ sub, aud: resource, iss: issuer, scope })
    .setProtectedHeader({ alg: 'RS256' }).setIssuedAt().setExpirationTime('5m').sign(privateKey);
  let calls = 0;
  const publicReader = createPublicBackend(async () => { calls++; return new Response('ok'); });
  const bindPort = await freePort();
  const server = createGateway({ authorization: loadAuthorization(env), backends: new Map([['public', publicReader]]), bindPort, keySource: publicKey });
  const address = 'http://127.0.0.1:' + await listen(server, t, bindPort) + '/mcp';
  const probe = token => fetch(address, { method: 'POST', headers: {
    Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'public_read', arguments: { target: 'site_health' } } }) });
  assert.equal((await probe()).status, 401);
  assert.equal((await probe(await mint('other-owner', 'ventry:tools'))).status, 401);
  assert.equal((await probe(await mint(owner, 'ventry:status'))).status, 403);
  assert.equal(calls, 0);
  const token = await mint(owner, 'ventry:tools');
  for (const mode of ['legacy', 'auto']) {
    const client = await connect(address, token, mode, t);
    assert.deepEqual((await client.listTools()).tools.map(x => x.name), ['public_read']);
    const result = await client.callTool({ name: 'public_read', arguments: { target: 'site_health' } });
    assert.notEqual(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).health, 'ok');
  }
  assert.equal(calls, 2);
});
