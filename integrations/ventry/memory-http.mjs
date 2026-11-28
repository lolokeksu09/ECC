// Private single-owner gateway transport. Not a public OAuth endpoint.
import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createMemoryMcpService, MAX_MESSAGE_BYTES, SUPPORTED_PROTOCOL_VERSIONS } from '../../scripts/memory-mcp.mjs';

const token = process.env.ECC_BRIDGE_TOKEN;
const port = Number(process.env.ECC_BRIDGE_PORT || 18083);
if (!token || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error('A strong ECC_BRIDGE_TOKEN is required');
if (!process.env.ECC_MEMORY_PROJECT_ROOT || !isAbsolute(process.env.ECC_MEMORY_PROJECT_ROOT)) throw new Error('Set an absolute, dedicated ECC_MEMORY_PROJECT_ROOT');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
const expected = Buffer.from('Bearer ' + token);
const sessions = new Map();
const TTL = 30 * 60 * 1000;
function authorized(value) {
  const candidate = Buffer.from(typeof value === 'string' ? value : '');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}
function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_MESSAGE_BYTES) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 8192 }, async (req, res) => {
  try {
    if (req.headers.origin !== undefined || req.headers.host !== '127.0.0.1:' + port) return send(res, 403, { error: 'Forbidden origin or host' });
    if (!authorized(req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
    if (req.url === '/healthz' && req.method === 'GET') return send(res, 200, { status: 'ok' });
    if (req.url !== '/mcp') return send(res, 404, { error: 'Not found' });
    const now = Date.now();
    for (const [id, session] of sessions) if (now - session.touched > TTL) sessions.delete(id);
    const id = req.headers['mcp-session-id'];
    const current = sessions.get(id);
    if (req.method === 'DELETE') {
      if (!current) return send(res, 404, { error: 'Unknown session' });
      sessions.delete(id);
      return send(res, 204);
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST, DELETE' });
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return send(res, 415, { error: 'Expected JSON' });
    const version = req.headers['mcp-protocol-version'];
    if (version && !SUPPORTED_PROTOCOL_VERSIONS.includes(version)) return send(res, 400, { error: 'Unsupported protocol version' });
    let message;
    try { message = await readBody(req); } catch { return send(res, 400, { error: 'Invalid JSON' }); }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return send(res, 400, { error: 'Expected bounded JSON-RPC object' });
    if (message.method === 'initialize' && id === undefined) {
      if (sessions.size >= 32) return send(res, 503, { error: 'Session capacity reached' });
      const service = createMemoryMcpService({ harness: 'chatgpt', allowUserScope: false });
      const result = await service.handle(message);
      if (!result?.result) return send(res, 400, result);
      const sid = randomUUID();
      sessions.set(sid, { service, touched: now, busy: false, version: result.result.protocolVersion });
      return send(res, 200, result, { 'Mcp-Session-Id': sid });
    }
    if (!current) return send(res, 404, { error: 'Unknown session' });
    if (version && version !== current.version) return send(res, 400, { error: 'Protocol version mismatch' });
    if (current.busy) return send(res, 429, { error: 'Session busy' });
    current.busy = true;
    current.touched = now;
    try {
      const result = await current.service.handle(message);
      return result === null ? send(res, 202) : send(res, 200, result);
    } finally { current.busy = false; }
  } catch {
    if (!res.headersSent) send(res, 500, { error: 'Internal bridge error' });
    else res.end();
  }
});
server.maxConnections = 64;
server.listen(port, '127.0.0.1');
