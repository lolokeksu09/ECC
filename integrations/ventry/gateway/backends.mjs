import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createPublicBackend } from './public-read.mjs';

const definitions = {
  ecc: ['memory_save', 'memory_search', 'memory_read', 'memory_doctor'],
  repomix: ['pack_repository', 'read_pack', 'search_pack'],
  playwright: ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type',
    'browser_press_key', 'browser_wait_for', 'browser_select_option', 'browser_hover', 'browser_close'],
  maestro: ['list_test_flows', 'inspect_test_screen', 'capture_test_screen', 'run_test_flow'],
  sentry: ['get_sentry_mcp_info', 'get_issue_details', 'get_issue_activity', 'get_issue_breadcrumbs',
    'search_issues', 'search_issue_events', 'get_event_stacktrace', 'find_related_issues',
    'find_releases', 'get_release_details', 'search_errors', 'search_events', 'search_logs',
    'search_traces', 'get_trace_details', 'get_span_details', 'search_attributes', 'search_metrics',
    'search_docs', 'get_doc'],
};

const connectTimeout = 8_000;
const callTimeout = 125_000;
const maxResponse = 8 * 1024 * 1024;

function sentryAddress(env, token) {
  const organization = env.VENTRY_SENTRY_ORGANIZATION;
  const project = env.VENTRY_SENTRY_PROJECT;
  if (!token && !organization && !project) return undefined;
  if (![organization, project].every(value => /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value ?? ''))) {
    throw new Error('Sentry requires a fixed organization and project slug');
  }
  return 'https://mcp.sentry.dev/mcp/' + organization + '/' + project + '?skills=inspect,triage';
}

export function loadBackends(env) {
  const backends = new Map();
  const tokens = new Set();
  const urls = new Set();
  for (const [id, tools] of Object.entries(definitions)) {
    const prefix = 'VENTRY_' + id.toUpperCase();
    const token = env[prefix + '_TOKEN'];
    const address = id === 'sentry' ? sentryAddress(env, token) : env[prefix + '_URL'];
    const toolSetting = env[prefix + '_TOOLS'];
    if (!token && !address) {
      if (toolSetting !== undefined) throw new Error(prefix + '_TOOLS requires a configured backend');
      continue;
    }
    if (!token || !address || !/^[A-Za-z0-9._~+/-]{32,256}={0,2}$/.test(token)) {
      throw new Error(prefix + ' requires a valid URL and dedicated token');
    }
    const url = new URL(address);
    if (id !== 'sentry' &&
        (url.origin !== 'http://127.0.0.1:' + url.port || !url.port ||
          url.pathname !== '/mcp' || url.search ||
          url.hash || url.username || url.password)) {
      throw new Error(prefix + '_URL must be an explicit loopback HTTP endpoint');
    }
    if (tokens.has(token) || urls.has(url.href)) throw new Error('Backends must use distinct endpoints and credentials');
    tokens.add(token);
    urls.add(url.href);
    const scheme = id === 'sentry' ? 'Sentry-Bearer' : 'Bearer';
    const selectedTools = toolSetting === undefined ? tools : toolSetting.split(',').map(name => name.trim());
    if (new Set(selectedTools).size !== selectedTools.length ||
        selectedTools.some(name => !tools.includes(name))) {
      throw new Error(prefix + '_TOOLS must be a comma-separated subset of distinct built-in tool names');
    }
    backends.set(id, createBackend(id, url, scheme + ' ' + token, selectedTools));
  }
  if (env.VENTRY_PUBLIC_READ_ENABLED === '1') backends.set('public', createPublicBackend());
  if (!backends.size) throw new Error('Configure at least one backend');
  return backends;
}

function createBackend(id, url, authorization, tools) {
  let connection;
  let activeCalls = 0;

  async function connect() {
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization }, redirect: 'error' },
      fetch: async (input, init) => {
        const target = new URL(input instanceof Request ? input.url : input);
        if (target.href !== url.href) throw new Error('Unexpected backend destination');
        const deadline = AbortSignal.timeout(callTimeout);
        const signal = init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
        const response = await fetch(input, { ...init, redirect: 'error', signal });
        if (!response.body) return response;
        let total = 0;
        const body = response.body.pipeThrough(new TransformStream({
          transform(chunk, controller) {
            total += chunk.byteLength;
            if (total > maxResponse) throw new Error('Backend response exceeds limit');
            controller.enqueue(chunk);
          },
        }));
        return new Response(body, { status: response.status, headers: response.headers });
      },
    });
    const client = new Client({ name: 'ventry-engineering-gateway', version: '0.1.0' });
    try {
      await client.connect(transport, { timeout: connectTimeout });
      return { client, transport };
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  async function use(operation) {
    if (activeCalls >= (id === 'playwright' || id === 'maestro' ? 1 : 4)) {
      throw new Error('Backend is busy');
    }
    activeCalls++;
    const pending = connection ??= connect();
    let established;
    try {
      established = await pending;
      return await operation(established.client);
    } catch (error) {
      // A user input error does not reset other in-flight calls or the browser.
      const stale = !established || error?.status === 404;
      if (stale && connection === pending) {
        connection = undefined;
        await established?.client.close();
      }
      throw error;
    } finally {
      activeCalls--;
    }
  }

  return {
    tools: new Set(tools),
    list: () => use(async client => {
      const result = [];
      const seen = new Set();
      let cursor;
      for (let page = 0; page < 8; page++) {
        const { tools: entries, nextCursor } = await client.listTools(cursor ? { cursor } : undefined,
          { timeout: connectTimeout });
        result.push(...entries.filter(tool => tools.includes(tool.name)));
        if (!nextCursor) return result;
        if (seen.has(nextCursor)) throw new Error('Backend repeated catalog cursor');
        seen.add(nextCursor);
        cursor = nextCursor;
      }
      throw new Error('Backend tool catalog exceeds limit');
    }),
    call: (params, signal) => use(client => client.callTool(params, { signal, timeout: callTimeout })),
    close: async () => {
      const pending = connection;
      connection = undefined;
      const established = await pending?.catch(() => undefined);
      if (!established) return;
      try {
        if (established.transport.sessionId) await established.transport.terminateSession();
      } finally {
        await established.client.close();
      }
    },
  };
}
