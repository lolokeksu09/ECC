// Fixed public observations only. Never accept a URL, method, headers or credentials from the caller.
const targets = new Map([
  ['site_health', ['https://ventrylab.top/healthz', 200, 'health']],
  ['site_revision', ['https://ventrylab.top/version.json', 200, 'revision']],
  ['license_public_root', ['https://license.ventrylab.top/', 404, 'status']],
  ['engineering_dashboard', ['https://lolokeksu09.github.io/ventry-engineering-architecture/', 200, 'dashboard']],
  ['engineering_snapshot', ['https://lolokeksu09.github.io/ventry-engineering-architecture/github-snapshot.json', 200, 'snapshot']],
]);
const limit = 2 * 1024 * 1024;
const tool = {
  name: 'read', title: 'Read public Ventry status',
  description: 'Read one fixed public HTTPS observation. No private service, entitlement or deployment acceptance.',
  inputSchema: { type: 'object', properties: { target: { type: 'string', enum: [...targets.keys()] } }, required: ['target'], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

async function boundedBody(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) throw new Error('Response too large');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

function parse(kind, text) {
  if (kind === 'health' && text.trim() === 'ok') return { health: 'ok' };
  if (kind === 'dashboard' && text.includes('Эффективность CI')) return { ci_panel_marker: true };
  if (kind === 'revision' || kind === 'snapshot') {
    const value = JSON.parse(text);
    if (kind === 'revision' && typeof value?.commit === 'string' && /^[a-f0-9]{40}$/.test(value.commit)) return { commit: value.commit };
    const keys = ['total', 'available', 'archived', 'unverified'];
    const summary = value?.summary;
    const at = value?.collected_at;
    if (kind === 'snapshot' && typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(at) &&
        Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at.replace('Z', '.000Z') &&
        keys.every(key => Number.isInteger(summary?.[key]) && summary[key] >= 0 && summary[key] <= 200) &&
        summary.total === summary.available + summary.archived + summary.unverified) {
      return { collected_at: at, ...Object.fromEntries(keys.map(key => [key, summary[key]])) };
    }
  }
  throw new Error('Invalid public observation');
}

function result(value, isError = false) {
  return { isError, content: [{ type: 'text', text: JSON.stringify(value) }] };
}

export function createPublicBackend(fetchImpl = fetch) {
  let active = 0;
  return {
    tools: new Set(['read']),
    list: async () => [tool],
    close: async () => {},
    call: async (params, callerSignal) => {
      const args = params?.arguments;
      if (params?.name !== 'read' || !args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).length !== 1 || !Object.hasOwn(args, 'target') || !targets.has(args.target)) {
        return result({ error: 'invalid_target' }, true);
      }
      if (callerSignal?.aborted || active >= 2) return result({ error: 'cancelled_or_busy' }, true);
      const [url, expected, kind] = targets.get(args.target);
      const observation = { target: args.target, url, expected_status: expected, observed_at: new Date().toISOString() };
      active++;
      try {
        const deadline = AbortSignal.timeout(10_000);
        const signal = callerSignal ? AbortSignal.any([deadline, callerSignal]) : deadline;
        const response = await fetchImpl(url, { method: 'GET', redirect: 'error', credentials: 'omit', signal,
          headers: { 'User-Agent': 'Ventry-Public-HTTPS-Check/1', 'Accept-Encoding': 'identity' } });
        observation.http_status = response.status;
        if (response.status !== expected) {
          await response.body?.cancel();
          return result({ ...observation, error: 'unexpected_status' }, true);
        }
        if (kind === 'status') await response.body?.cancel();
        else Object.assign(observation, parse(kind, await boundedBody(response)));
        return result({ ...observation, result: 'PASS' });
      } catch {
        return result({ ...observation, error: 'transport_or_content_invalid' }, true);
      } finally { active--; }
    },
  };
}
