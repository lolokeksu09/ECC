import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Server, createMcpHandler, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { loadBackends } from './backends.mjs';
import { collectOperatorStatus, operatorPath, operatorScope } from './operator-status.mjs';

const scope = 'ventry:tools';
const maxBody = 64 * 1024;
const responseLimit = 8 * 1024 * 1024;
const identity = { name: 'Ventry Engineering', version: '0.1.0' };
const metadataPath = '/.well-known/oauth-protected-resource/mcp';

function httpsUrl(value, label) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error(label + ' must be an HTTPS URL');
  }
  return url;
}

export function loadAuthorization(env) {
  const resource = httpsUrl(env.VENTRY_MCP_RESOURCE, 'VENTRY_MCP_RESOURCE');
  httpsUrl(env.VENTRY_OAUTH_ISSUER, 'VENTRY_OAUTH_ISSUER');
  const jwks = httpsUrl(env.VENTRY_OAUTH_JWKS, 'VENTRY_OAUTH_JWKS');
  const owner = env.VENTRY_OAUTH_SUBJECT;
  if (resource.pathname !== '/mcp' || !owner || !owner.trim()) {
    throw new Error('Configure the /mcp resource and the exact OAuth owner subject');
  }
  const algorithms = (env.VENTRY_OAUTH_ALGORITHMS ?? 'RS256').split(',');
  if (algorithms.length !== 1 || !['RS256', 'ES256', 'EdDSA'].includes(algorithms[0])) {
    throw new Error('Set a single supported OAuth signing algorithm');
  }
  return { resource, issuer: env.VENTRY_OAUTH_ISSUER, jwks, owner, algorithms };
}

export function createGateway({ authorization, backends, bindPort, keySource, operatorEnabled = false }) {
  const { resource, issuer, jwks, owner, algorithms } = authorization;
  const resourceMetadata = new URL(metadataPath, resource);
  const acceptedHosts = new Set([resource.host, '127.0.0.1:' + bindPort]);
  const keys = keySource ?? createRemoteJWKSet(jwks, { timeoutDuration: 4_000 });
  const toolCatalog = new Map();
  const catalogTtl = 30_000;

  async function discover(id, backend) {
    const cached = toolCatalog.get(id);
    if (cached?.expires > Date.now()) return cached.promise;
    const promise = backend.list().then(tools => tools.filter(tool => backend.tools.has(tool.name)));
    const entry = { promise, expires: Date.now() + catalogTtl };
    toolCatalog.set(id, entry);
    try {
      return await promise;
    } catch (error) {
      if (toolCatalog.get(id) === entry) toolCatalog.delete(id);
      throw error;
    }
  }

  const handler = createMcpHandler(() => {
    const server = new Server(identity, { capabilities: { tools: {} } });
    server.setRequestHandler('tools/list', async () => {
      const catalogs = await Promise.all([...backends].map(async ([id, backend]) => {
        try {
          return (await discover(id, backend)).map(tool => ({
            name: id + '_' + tool.name,
            ...(tool.title ? { title: tool.title } : {}),
            ...(tool.description ? { description: tool.description } : {}),
            inputSchema: tool.inputSchema,
            ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
            ...(id === 'ecc'
              ? { annotations: { readOnlyHint: tool.name !== 'memory_save', destructiveHint: false, openWorldHint: false } }
              : tool.annotations ? { annotations: tool.annotations } : {}),
          }));
        } catch {
          console.warn('MCP backend discovery failed: ' + id);
          throw new ProtocolError(ProtocolErrorCode.InternalError, 'A configured tool catalog is unavailable');
        }
      }));
      return { tools: catalogs.flat() };
    });
    server.setRequestHandler('tools/call', async (request, context) => {
      const { name, arguments: args } = request.params;
      const separator = name.indexOf('_');
      if (separator < 1) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Tool is not available');
      const id = name.slice(0, separator);
      const nativeName = name.slice(separator + 1);
      const backend = backends.get(id);
      if (!backend?.tools.has(nativeName)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Tool is not available');
      try {
        const tool = (await discover(id, backend)).find(entry => entry.name === nativeName);
        if (!tool) return { isError: true, content: [{ type: 'text', text: 'Tool is unavailable on the configured backend.' }] };
        const { content, structuredContent, isError } = await backend.call(
          { name: nativeName, arguments: args ?? {} }, context.mcpReq?.signal,
        );
        const result = {
          ...(content === undefined ? {} : { content }),
          ...(structuredContent === undefined ? {} : { structuredContent }),
          ...(isError === undefined ? {} : { isError }),
        };
        if (Buffer.byteLength(JSON.stringify(result)) > responseLimit) throw new Error('Backend response too large');
        console.info('MCP call ' + name + ' ' + (isError ? 'tool_error' : 'ok'));
        return server.projectCallToolResult(result, tool.outputSchema);
      } catch {
        console.warn('MCP call ' + name + ' failed');
        return { isError: true, content: [{ type: 'text', text: 'Backend unavailable or call failed. A timed-out action may have run.' }] };
      }
    });
    return server;
  }, { legacy: 'stateless' });

  let windowStart = Date.now();
  let requestCount = 0;
  let active = 0;
  return createServer({ maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (!acceptedHosts.has(req.headers.host) ||
        (req.headers.origin !== undefined && req.headers.origin !== 'https://chatgpt.com')) {
      return reply(403, { error: 'Request origin rejected' });
    }
    if (req.method === 'GET' && req.url === metadataPath) {
      return reply(200, { resource: resource.href, authorization_servers: [issuer], scopes_supported: [scope] });
    }
    const isOperator = operatorEnabled === true && req.url === operatorPath;
    if (req.url !== '/mcp' && !isOperator) return reply(404, { error: 'Not found' });
    if (isOperator && req.headers.origin !== undefined) return reply(403, { error: 'Request origin rejected' });
    if (active >= 16) {
      res.setHeader('Retry-After', '15');
      return reply(429, { error: 'Server busy' });
    }
    active++;
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    try {
      const requiredScope = isOperator ? operatorScope : scope;
      const challenge = isOperator ? 'Bearer scope="' + operatorScope + '"' :
        'Bearer resource_metadata="' + resourceMetadata.href + '", scope="' + scope + '"';
      const match = /^Bearer ([A-Za-z0-9_.-]+)$/i.exec(req.headers.authorization ?? '');
      let claims;
      if (match) {
        try {
          ({ payload: claims } = await jwtVerify(match[1], keys, {
            issuer, audience: resource.href, subject: owner, algorithms, requiredClaims: ['exp', 'iat'],
            maxTokenAge: '15m',
          }));
        } catch {
          // No credentials, token claims, or identity provider errors in logs.
        }
      }
      if (!claims) {
        res.setHeader('WWW-Authenticate', challenge + (match ? ', error="invalid_token"' : ''));
        return reply(401, { error: 'Authentication required' });
      }
      if (typeof claims.scope !== 'string' || !claims.scope.split(' ').includes(requiredScope)) {
        res.setHeader('WWW-Authenticate', challenge + ', error="insufficient_scope"');
        return reply(403, { error: 'Permission denied' });
      }
      if (Date.now() - windowStart >= 60_000) {
        windowStart = Date.now();
        requestCount = 0;
      }
      if (++requestCount > 180) {
        res.setHeader('Retry-After', '15');
        return reply(429, { error: 'Rate limit exceeded' });
      }
      if (isOperator) {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          return reply(405, { error: 'GET required' });
        }
        return reply(200, await collectOperatorStatus(backends, discover));
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return reply(405, { error: 'POST required' });
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
        return reply(415, { error: 'JSON required' });
      }
      if (Number(req.headers['content-length']) > maxBody) return reply(413, { error: 'Request too large' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBody) {
          reply(413, { error: 'Request too large' });
          return;
        }
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value !== 'string') continue;
        if (['accept', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name'].includes(name) ||
            name.startsWith('mcp-param-')) {
          headers.set(name, value);
        }
      }
      const response = await handler.fetch(new Request(resource, {
        method: 'POST', headers, body: Buffer.concat(chunks), signal: abort.signal,
      }));
      response.headers.forEach((value, name) => res.setHeader(name, value));
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(response.status);
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch {
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) reply(500, { error: 'Request failed' });
    } finally {
      active--;
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bindPort = Number(process.env.VENTRY_MCP_PORT ?? 18080);
  if (!Number.isInteger(bindPort) || bindPort < 1 || bindPort > 65535) throw new Error('Invalid gateway port');
  const backends = loadBackends(process.env);
  const server = createGateway({ authorization: loadAuthorization(process.env), backends, bindPort,
    operatorEnabled: process.env.VENTRY_OPERATOR_ENABLED === '1' });
  server.maxConnections = 48;
  server.listen(bindPort, '127.0.0.1');
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      server.close();
      server.closeAllConnections();
      void Promise.allSettled([...backends.values()].map(backend => backend.close()));
    });
  }
}
