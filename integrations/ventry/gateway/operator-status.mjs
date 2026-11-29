// Read-only catalog diagnostics. No tools/call, arbitrary target, schema or secret disclosure.
export const operatorPath = '/operator/status';
export const operatorScope = 'ventry:status';
export const engineIds = Object.freeze(['ecc', 'repomix', 'playwright', 'maestro', 'sentry']);
const probeTimeoutMs = 12_000;
const maxReportBytes = 16 * 1024;

async function withinProbeDeadline(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Catalog deadline exceeded')), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function collectOperatorStatus(backends, discover, timeoutMs = probeTimeoutMs) {
  const engines = await Promise.all(engineIds.map(async id => {
    const backend = backends.get(id);
    if (!backend) return { id, state: 'not-configured', expected: null, discovered: null };
    const expected = backend.tools.size;
    try {
      const tools = await withinProbeDeadline(Promise.resolve().then(() => discover(id, backend)), timeoutMs);
      const discovered = new Set(tools.filter(tool => backend.tools.has(tool.name)).map(tool => tool.name)).size;
      return { id, state: discovered === expected && expected > 0 ? 'available' : 'partial', expected, discovered };
    } catch {
      return { id, state: 'unavailable', expected, discovered: null };
    }
  }));
  return { version: 1, mode: 'catalog-discovery', generatedAt: new Date().toISOString(), engines };
}

export function statusEndpoint(resource) {
  const url = new URL(resource);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/mcp') {
    throw new Error('Expected configured HTTPS /mcp resource');
  }
  return new URL(operatorPath, url);
}

function validateStatus(value) {
  if (value?.version !== 1 || value.mode !== 'catalog-discovery' ||
      typeof value.generatedAt !== 'string' || !Number.isFinite(Date.parse(value.generatedAt)) ||
      !Array.isArray(value.engines) || value.engines.length !== engineIds.length) throw new Error('Invalid status response');
  const engines = engineIds.map((id, index) => {
    const row = value.engines[index];
    const count = v => Number.isSafeInteger(v) && v >= 0 && v <= 1000;
    if (row?.id !== id) throw new Error('Invalid engine identity');
    const { state, expected, discovered } = row;
    const valid = state === 'not-configured' ? expected === null && discovered === null :
      state === 'unavailable' ? count(expected) && discovered === null :
      state === 'available' ? count(expected) && expected > 0 && discovered === expected :
      state === 'partial' ? count(expected) && count(discovered) && discovered <= expected && (discovered < expected || expected === 0) : false;
    if (!valid) throw new Error('Invalid engine status');
    return { id, state, expected, discovered };
  });
  return { version: 1, mode: 'catalog-discovery', generatedAt: new Date(value.generatedAt).toISOString(), engines };
}

export async function fetchOperatorStatus({ resource, token, fetchImpl = fetch }) {
  const endpoint = statusEndpoint(resource);
  if (typeof token !== 'string' || token.length > 6000 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('Expected a short-lived access JWT');
  const response = await fetchImpl(endpoint, {
    method: 'GET', headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
    redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw new Error('Operator status request rejected');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxReportBytes) throw new Error('Operator status response exceeds limit');
    chunks.push(chunk);
  }
  return validateStatus(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}
