const maxBody = 64 * 1024;
const scope = 'ventry:tools';

function httpsEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('Expected an HTTPS endpoint');
  }
  return url;
}

export function createSitesRelay(fetchUpstream = (url, options) => globalThis.fetch(url, options)) {
  const credentials = new WeakMap();

  async function getAccess(env, resource) {
    let state = credentials.get(env);
    if (state?.expires > Date.now()) return state.promise;
    const endpoint = httpsEndpoint(env.VENTRY_SITE_TOKEN_ENDPOINT);
    const { VENTRY_SITE_CLIENT_ID: clientId, VENTRY_SITE_CLIENT_SECRET: secret } = env;
    if (!clientId || !secret) throw new Error('Missing relay client credentials');
    state = { expires: Infinity };
    state.promise = (async () => {
      const fields = new URLSearchParams({ grant_type: 'client_credentials', resource: resource.href, scope });
      const auth = btoa(encodeURIComponent(clientId) + ':' + encodeURIComponent(secret));
      const response = await fetchUpstream(endpoint, {
        method: 'POST', body: fields, headers: { Authorization: 'Basic ' + auth },
        redirect: 'manual', signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Relay token request failed');
      }
      const { access_token: accessToken, token_type: tokenType, expires_in: expiresIn } = await response.json();
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken ?? '') ||
          accessToken.length > 6_000 || tokenType?.toLowerCase() !== 'bearer' ||
          !Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new Error('Relay expected a short-lived bearer JWT');
      }
      state.expires = Date.now() + Math.max(0, Math.min(expiresIn, 900) - 30) * 1000;
      return accessToken;
    })();
    credentials.set(env, state);
    try {
      return await state.promise;
    } catch (error) {
      if (credentials.get(env) === state) credentials.delete(env);
      throw error;
    }
  }

  async function handle(request, env) {
    const error = (status, message) => Response.json({ error: message }, {
      status, headers: { 'Cache-Control': 'no-store' },
    });
    const path = new URL(request.url);
    if (path.pathname !== '/mcp' || path.search) return error(404, 'Not found');
    if (request.method !== 'POST') return error(405, 'POST required');

    // This worker must only be deployed behind Sites' authenticated MCP ingress.
    const owner = env.VENTRY_SITE_OWNER_EMAIL?.trim().toLowerCase();
    const caller = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
    if (!owner || caller !== owner || !request.headers.get('oai-authenticated-user-id')) {
      return error(403, 'Site owner required');
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
      return error(415, 'JSON required');
    }
    if (Number(request.headers.get('content-length')) > maxBody) return error(413, 'Request too large');

    try {
      const bytes = new Uint8Array(maxBody);
      let length = 0;
      for await (const chunk of request.body ?? []) {
        if (length + chunk.length > maxBody) return error(413, 'Request too large');
        bytes.set(chunk, length);
        length += chunk.length;
      }
      const resource = httpsEndpoint(env.VENTRY_SITE_GATEWAY_URL);
      if (resource.pathname !== '/mcp') throw new Error('Expected gateway /mcp resource');
      const token = await getAccess(env, resource);
      const headers = new Headers({ Authorization: 'Bearer ' + token });
      for (const [name, value] of request.headers) {
        if (['accept', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name'].includes(name) ||
            name.startsWith('mcp-param-')) {
          headers.set(name, value);
        }
      }
      const response = await fetchUpstream(resource, {
        method: 'POST', headers, body: bytes.subarray(0, length), redirect: 'manual',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(140_000)]),
      });
      // Worker fetch supports manual redirects. Never replay a bearer token at another URL.
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        return error(502, 'Gateway redirect denied');
      }
      if (response.status === 401) credentials.delete(env);
      return new Response(response.body, {
        status: response.status,
        headers: {
          'Cache-Control': 'no-store',
          ...(response.headers.has('content-type') && { 'Content-Type': response.headers.get('content-type') }),
        },
      });
    } catch {
      return error(502, 'Gateway unavailable');
    }
  }

  return { fetch: handle };
}

export default createSitesRelay();
