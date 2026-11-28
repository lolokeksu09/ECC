// Read-only, opt-in acceptance. Never prints URLs, credentials or backend payloads.
import { pathToFileURL } from 'node:url';
import { loadBackends } from './backends.mjs';
import { fetchOperatorStatus, statusEndpoint } from './operator-status.mjs';

const result = (id, status, code) => ({ id, status, code });
async function httpStatus(fetchImpl, url, init = {}) {
  const response = await fetchImpl(url, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  const status = response.status;
  await response.body?.cancel();
  return status;
}
async function check(id, fn) {
  try {
    return await fn();
  } catch {
    return result(id, 'FAIL', 'request-or-validation-failed');
  }
}
function compare(id, actual, expected) {
  return result(id, actual === expected ? 'PASS' : 'FAIL', 'http-' + actual);
}
export async function acceptEcc(env, fetchImpl, backendFactory) {
  const keys = ['ecc-config', 'ecc-health-deny', 'ecc-health-allow', 'ecc-catalog', 'ecc-doctor'];
  if (!env.VENTRY_ECC_URL && !env.VENTRY_ECC_TOKEN)
    return keys.map(id => result(id, 'NOT RUN', 'not-configured'));
  let backends, health;
  try {
    backends = backendFactory({
      VENTRY_ECC_URL: env.VENTRY_ECC_URL, VENTRY_ECC_TOKEN: env.VENTRY_ECC_TOKEN,
    });
    health = new URL('/healthz', env.VENTRY_ECC_URL);
    if (health.protocol !== 'http:' || health.hostname !== '127.0.0.1' || !health.port ||
        health.username || health.password) throw Error('Expected loopback');
  } catch {
    return [result(keys[0], 'FAIL', 'invalid-loopback-config'),
      ...keys.slice(1).map(id => result(id, 'NOT RUN', 'config-failed'))];
  }
  const backend = backends.get('ecc');
  const rows = [result(keys[0], 'PASS', 'valid-loopback-config')];
  try {
    rows.push(await check(keys[1], async () => compare(keys[1], await httpStatus(fetchImpl, health), 401)));
    rows.push(await check(keys[2], async () => compare(keys[2], await httpStatus(fetchImpl, health, {
      headers: { Authorization: 'Bearer ' + env.VENTRY_ECC_TOKEN },
    }), 200)));
    if (rows.slice(1).some(r => r.status !== 'PASS')) {
      return [...rows, ...keys.slice(3).map(id => result(id, 'NOT RUN', 'health-gate-failed'))];
    }
    rows.push(await check(keys[3], async () => {
      const tools = await backend.list();
      const names = new Set(tools.map(t => t.name));
      return result(keys[3], [...backend.tools].every(n => names.has(n)) ? 'PASS' : 'FAIL', 'allowlisted-catalog');
    }));
    if (rows.at(-1).status !== 'PASS') return [...rows, result(keys[4], 'NOT RUN', 'catalog-gate-failed')];
    rows.push(await check(keys[4], async () => {
      const report = await backend.call({ name: 'memory_doctor', arguments: { scopes: ['project'] } }, AbortSignal.timeout(20_000));
      // A transport-success result is not proof that the vault has no findings.
      const content = report?.content;
      const parsed = report?.structuredContent ?? (Array.isArray(content) && content[0]?.type === 'text' ? JSON.parse(content[0].text) : null);
      if (report?.isError || typeof parsed?.ok !== 'boolean')
        return result(keys[4], 'FAIL', 'tool-error-or-invalid-report');
      return result(keys[4], parsed.ok && !parsed.truncated && !parsed.diagnosticsTruncated ? 'PASS' : 'FAIL',
        parsed.ok && !parsed.truncated && !parsed.diagnosticsTruncated ? 'doctor-clean' : 'doctor-findings-or-truncation');
    }));
    return rows;
  } finally {
    await Promise.allSettled([...backends.values()].map(b => b.close()));
  }
}
export async function acceptIngress(env, fetchImpl) {
  const ids = ['ingress-anonymous', 'ingress-status-token', 'ingress-mcp-deny', 'ingress-catalog'];
  if (!env.VENTRY_MCP_RESOURCE || !env.VENTRY_OPERATOR_ACCESS_TOKEN)
    return ids.map(id => result(id, 'NOT RUN', 'missing-resource-or-status-token'));
  let endpoint;
  const token = env.VENTRY_OPERATOR_ACCESS_TOKEN;
  try {
    endpoint = statusEndpoint(env.VENTRY_MCP_RESOURCE);
    if (token.length > 6000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
      throw Error('Invalid JWT format');
  } catch {
    return [result(ids[0], 'FAIL', 'invalid-https-config'), ...ids.slice(1).map(id => result(id, 'NOT RUN', 'config-failed'))];
  }
  const rows = [await check(ids[0], async () => compare(ids[0], await httpStatus(fetchImpl, endpoint), 401))];
  if (rows[0].status !== 'PASS') return [...rows, ...ids.slice(1).map(id => result(id, 'NOT RUN', 'anonymous-gate-failed'))];
  let report;
  rows.push(await check(ids[1], async () => {
    report = await fetchOperatorStatus({ resource: env.VENTRY_MCP_RESOURCE, token, fetchImpl });
    return result(ids[1], 'PASS', 'validated-status-report');
  }));
  if (!report) return [...rows, ...ids.slice(2).map(id => result(id, 'NOT RUN', 'status-gate-failed'))];
  rows.push(await check(ids[2], async () => compare(ids[2], await httpStatus(fetchImpl, new URL('/mcp', endpoint), {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), 403)));
  const configured = report.engines.filter(r => r.state !== 'not-configured');
  rows.push({ ...result(ids[3], configured.length && configured.every(r => r.state === 'available') ? 'PASS' : 'FAIL',
    'configured-catalogs-only'), engines: report.engines.map(({id,state,expected,discovered}) => ({id,state,expected,discovered})) });
  return rows;
}
export async function runAcceptance(env, fetchImpl = fetch, backendFactory = loadBackends) {
  const checks = [...await acceptEcc(env, fetchImpl, backendFactory), ...await acceptIngress(env, fetchImpl)];
  return { version: 1, mode: 'read-only-acceptance', checks,
    status: checks.some(r => r.status === 'FAIL') ? 'FAIL' : checks.every(r => r.status === 'PASS') ? 'PASS' : 'NOT RUN' };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await runAcceptance(process.env);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    process.exitCode = report.status === 'PASS' ? 0 : report.status === 'FAIL' ? 1 : 2;
  } catch {
    process.stderr.write('Acceptance could not complete; no upstream data printed.\n');
    process.exitCode = 1;
  }
}
