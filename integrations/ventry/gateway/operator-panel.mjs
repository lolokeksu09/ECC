import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { fetchOperatorStatus, statusEndpoint } from './operator-status.mjs';
import { renderPanel } from './operator-view.mjs';

const passwordPattern = /^[A-Za-z0-9_-]{32,128}$/;
const tokenPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const digest = value => createHash('sha256').update(value).digest();
const csp = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const cacheMs = 10_000;

export function createOperatorPanel({resource, token, password, fetchImpl = fetch}) {
  statusEndpoint(resource);
  if (!passwordPattern.test(password ?? '') || !tokenPattern.test(token ?? '') || token.length > 6000 ||
      password === token) throw new Error('Invalid private panel configuration');
  const expected = digest('Basic '+Buffer.from('operator:'+password).toString('base64'));
  let cached = null;
  let pending = null;

  async function snapshot() {
    if (cached && Date.now() < cached.expires) return cached.value;
    if (pending) return pending;
    cached = null;
    pending = fetchOperatorStatus({resource,token,fetchImpl}).then(value=>{
      cached = {value,expires:Date.now()+cacheMs};
      return value;
    }).finally(()=>{pending=null});
    return pending;
  }

  const server = createServer({maxHeaderSize:8192,requestTimeout:25_000,headersTimeout:10_000},async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',csp);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    function reply(code,body,type='text/plain; charset=utf-8'){
      res.writeHead(code,{'Content-Type':type});
      res.end(body);
    }
    const port=server.address()?.port;
    if(req.socket.localAddress!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1'||
       req.headers.host!=='127.0.0.1:'+port||req.headers.origin!==undefined||
       ![undefined,'same-origin','none'].includes(req.headers['sec-fetch-site'])){
      return reply(403,'Request rejected');
    }
    const auth=req.headers.authorization;
    if(typeof auth!=='string'||auth.length>512||!timingSafeEqual(digest(auth),expected)){
      res.setHeader('WWW-Authenticate','Basic realm="Ventry local operator", charset="UTF-8"');
      return reply(401,'Local operator authentication required');
    }
    if(req.url!=='/'&&req.url!=='/status')return reply(404,'Not found');
    if(req.method!=='GET'){
      res.setHeader('Allow','GET');
      return reply(405,'GET required');
    }
    if(req.headers['transfer-encoding']!==undefined||
       (req.headers['content-length']!==undefined&&req.headers['content-length']!=='0')){
      return reply(400,'Request body not accepted');
    }
    if(req.url==='/')return reply(200,renderPanel(),'text/html; charset=utf-8');
    try{
      const value=await snapshot();
      if(!res.destroyed)reply(200,renderPanel(value),'text/html; charset=utf-8');
    }catch{
      if(!res.destroyed)reply(502,renderPanel(null,true),'text/html; charset=utf-8');
    }
  });
  server.maxConnections=16;
  return server;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const port=Number(process.env.VENTRY_OPERATOR_PANEL_PORT??18090);
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid port');
    const server=createOperatorPanel({
      resource:process.env.VENTRY_MCP_RESOURCE,
      token:process.env.VENTRY_OPERATOR_ACCESS_TOKEN,
      password:process.env.VENTRY_OPERATOR_PANEL_PASSWORD,
    });
    server.on('error',()=>{
      process.stderr.write('Local operator panel failed to listen.\n');
      process.exitCode=1;
    });
    server.listen(port,'127.0.0.1',()=>process.stdout.write('Private panel: http://127.0.0.1:'+port+'/\n'));
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{server.close();server.closeAllConnections()});
  }catch{
    process.stderr.write('Invalid operator panel configuration. Check private environment settings.\n');
    process.exitCode=1;
  }
}
