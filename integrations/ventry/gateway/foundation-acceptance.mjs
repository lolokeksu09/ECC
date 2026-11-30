import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const repository = 'octocat/Hello-World';
const revision = '7fd1a60b01f91b314f59955a4e4d4e80d8edf11d';
const catalog = [
  'ecc_memory_doctor', 'ecc_memory_read', 'ecc_memory_save', 'ecc_memory_search',
  'playwright_browser_click', 'playwright_browser_close', 'playwright_browser_navigate', 'playwright_browser_snapshot',
  'repomix_pack_repository', 'repomix_read_pack', 'repomix_search_pack',
];

function textOf(result) {
  return result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args }, { timeout: 125_000 });
  assert.ok(!result.isError, name + ' failed');
  return result;
}

async function verifyBrowser(client, fixture) {
  await call(client, 'playwright_browser_navigate', { url: fixture.href });
  try {
    const before = textOf(await call(client, 'playwright_browser_snapshot'));
    const button = before.split('\n').find(line => /button "Run check"/.test(line));
    const ref = button?.match(/\[ref=(e\d+)\]/)?.[1];
    assert.ok(ref, 'Fixture button missing');
    await call(client, 'playwright_browser_click', { element: 'Run check', target: ref });
    const after = textOf(await call(client, 'playwright_browser_snapshot'));
    assert.ok(/button "Passed"/.test(after), 'Fixture did not change after click');
  } finally {
    await call(client, 'playwright_browser_close');
  }
}

async function verifyRepomix(client) {
  const denied = await client.callTool({ name: 'repomix_pack_repository',
    arguments: { repository: 'octocat/Spoon-Knife', revision } });
  assert.ok(denied.isError && /not allowlisted/i.test(textOf(denied)), 'Expected repository policy rejection');
  const pack = JSON.parse(textOf(await call(client, 'repomix_pack_repository', { repository, revision })));
  assert.equal(pack.revision, revision);
  assert.equal(pack.repository, repository);
  const page = JSON.parse(textOf(await call(client, 'repomix_read_pack', { outputId: pack.outputId, limit: 12000 })));
  assert.ok(/Hello World/i.test(page.content), 'Fixture content missing');
  const search = JSON.parse(textOf(await call(client, 'repomix_search_pack', { outputId: pack.outputId, query: 'Hello World' })));
  assert.ok(search.matches.length > 0, 'Fixture search found no matches');
  return { revision, bytes: pack.bytes, matches: search.matches.length };
}

async function verifyMemory(client) {
  const marker = randomUUID();
  const body = 'Foundation QA ' + marker;
  const saved = JSON.parse(textOf(await call(client, 'ecc_memory_save', { scope: 'project', title: marker, body })));
  const found = await call(client, 'ecc_memory_search', { query: marker, scopes: ['project'] });
  assert.ok(textOf(found).includes(marker), 'Fresh note missing from search');
  const read = JSON.parse(textOf(await call(client, 'ecc_memory_read', { scope: 'project', id: saved.memory.id })));
  assert.ok(read.memory.body === body, 'Fresh note did not round-trip');
  const doctor = JSON.parse(textOf(await call(client, 'ecc_memory_doctor', { scopes: ['project'] })));
  assert.equal(doctor.ok, true);
}

export async function verifyFoundation(client, fixture) {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), catalog, 'Unexpected QA tool catalog');
  await verifyBrowser(client, fixture);
  const repomix = await verifyRepomix(client);
  await verifyMemory(client);
  return { tools: tools.length, browser: 'passed', repomix, memory: 'passed' };
}

async function main() {
  const endpoint = new URL(process.env.VENTRY_MCP_RESOURCE);
  const fixture = new URL(process.env.VENTRY_QA_FIXTURE_URL);
  const token = process.env.VENTRY_QA_ACCESS_TOKEN;
  assert.ok(endpoint.protocol === 'https:' && endpoint.pathname === '/mcp' &&
    !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash, 'Expected HTTPS MCP resource');
  assert.ok(['http:', 'https:'].includes(fixture.protocol) && !fixture.username && !fixture.password, 'Expected QA fixture URL');
  assert.ok(token, 'Set VENTRY_QA_ACCESS_TOKEN');
  const client = new Client({ name: 'ventry-foundation-qa', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { authorization: 'Bearer ' + token }, redirect: 'error' },
    }));
    console.log(JSON.stringify(await verifyFoundation(client, fixture)));
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Foundation acceptance failed:', error.message);
    process.exitCode = 1;
  });
}
