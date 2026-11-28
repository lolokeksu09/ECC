import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as rawRequest } from 'node:http';
import test from 'node:test';
import { createOperatorPanel } from './operator-panel.mjs';
import { collectOperatorStatus } from './operator-status.mjs';

const password='synthetic-panel-password-0123456789';
const token='header.payload.signature';
const basic='Basic '+Buffer.from('operator:'+password).toString('base64');
const resource='https://engineering.example.invalid/mcp';

async function fixture(t, fetchImpl) {
  let count=0;
  const panel=createOperatorPanel({resource,token,password,fetchImpl:async (...args)=>{
    count++;
    return fetchImpl(...args);
  }});
  panel.listen(0,'127.0.0.1');
  await once(panel,'listening');
  t.after(()=>new Promise(resolve=>{panel.close(resolve);panel.closeAllConnections()}));
  const address='http://127.0.0.1:'+panel.address().port;
  return {
    count:()=>count,
    request:(path,headers={},method='GET')=>fetch(address+path,{method,headers,redirect:'manual'}),
    rawStatus:(path,headers)=>new Promise((resolve,reject)=>{
      const req=rawRequest(address+path,{method:'GET',headers},res=>{
        res.resume();
        res.on('end',()=>resolve(res.statusCode));
      });
      req.on('error',reject);
      req.end();
    }),
  };
}

test('loopback panel denies untrusted requests before contacting gateway',async t=>{
  const f=await fixture(t,()=>{throw Error('must not fetch')});
  assert.equal((await f.request('/')).status,401);
  assert.equal((await f.request('/status',{Authorization:'Basic d3Jvbmc='})).status,401);
  assert.equal((await f.request('/status',{Authorization:basic,Origin:'https://example.invalid'})).status,403);
  assert.equal((await f.request('/status',{Authorization:basic,'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal(await f.rawStatus('/status',{Authorization:basic,Host:'evil.example.invalid'}),403);
  assert.equal((await f.request('/status?resource=https://evil.example.invalid',{Authorization:basic})).status,404);
  assert.equal((await f.request('/status',{Authorization:basic},'POST')).status,405);
  assert.equal(f.count(),0);
});

test('authenticated panel renders only sanitized catalog status and never exposes credentials',async t=>{
  const report=await collectOperatorStatus(new Map([['ecc',{tools:new Set(['doctor'])}]]),async()=>[{name:'doctor'}]);
  const f=await fixture(t,async (url,init)=>{
    assert.equal(url.href,'https://engineering.example.invalid/operator/status');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer '+token);
    return Response.json({...report,private:'PRIVATE_FIXTURE',engines:report.engines.map(e=>({...e,url:'PRIVATE_FIXTURE'}))});
  });
  const home=await f.request('/',{Authorization:basic});
  assert.equal(home.status,200);
  assert.equal(f.count(),0);
  assert.match(await home.text(),/Проверить движки/);
  const response=await f.request('/status',{Authorization:basic});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.match(response.headers.get('content-security-policy'),/script-src 'none'/);
  assert.equal(response.headers.get('access-control-allow-origin'),null);
  const html=await response.text();
  assert.match(html,/ECC/);
  assert.match(html,/Каталог доступен/);
  assert.match(html,/Maestro/);
  assert.doesNotMatch(html,/PRIVATE_FIXTURE|header\.payload\.signature|synthetic-panel-password|engineering\.example\.invalid/);
  assert.equal(f.count(),1);
  assert.equal((await f.request('/status',{Authorization:basic})).status,200);
  assert.equal(f.count(),1);
});

test('upstream failure never displays stale success or error details',async t=>{
  const f=await fixture(t,async()=>new Response('PRIVATE_ERROR',{status:401}));
  const res=await f.request('/status',{Authorization:basic});
  assert.equal(res.status,502);
  const html=await res.text();
  assert.match(html,/Шлюз недоступен/);
  assert.doesNotMatch(html,/PRIVATE_ERROR|Каталог доступен/);
});

test('panel configuration fails closed',()=>{
  for(const options of [{password:'short'},{resource:'http://example.invalid/mcp'},{token:'invalid'}]){
    assert.throws(()=>createOperatorPanel({password,resource,token,...options}));
  }
});
