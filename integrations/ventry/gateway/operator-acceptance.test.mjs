import assert from 'node:assert/strict';
import test from 'node:test';
import { runAcceptance, acceptEcc, acceptIngress } from './operator-acceptance.mjs';
import { collectOperatorStatus } from './operator-status.mjs';

const env = { VENTRY_ECC_URL: 'http://127.0.0.1:18084/mcp', VENTRY_ECC_TOKEN: 'synthetic-bridge-token', VENTRY_MCP_RESOURCE: 'https://engineering.example.invalid/mcp', VENTRY_OPERATOR_ACCESS_TOKEN: 'header.payload.signature' };
function backendFixture(report) {
  return () => new Map([['ecc', {
    tools: new Set(['memory_doctor']),
    list: async () => [{name:'memory_doctor'}],
    call: async input => {
      assert.deepEqual(input,{name:'memory_doctor',arguments:{scopes:['project']}});
      return {content:[{type:'text',text:JSON.stringify(report)}]};
    },
    close: async () => {},
  }]]);
}
test('missing configuration is not accepted', async () => {
  const result = await runAcceptance({},()=>{throw Error('must not fetch')});
  assert.equal(result.status,'NOT RUN');
  assert.ok(result.checks.every(r=>r.status==='NOT RUN'));
});
test('direct ECC health boundary and project doctor output are redacted', async () => {
  const rows=await acceptEcc(env,async (url,init)=>{
    assert.equal(url.href,'http://127.0.0.1:18084/healthz');
    assert.equal(init.redirect,'error');
    return new Response('PRIVATE', {status:init.headers?.Authorization?200:401});
  },backendFixture({ok:true,truncated:false,diagnosticsTruncated:false,private:'PRIVATE'}));
  assert.ok(rows.every(r=>r.status==='PASS'));
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|synthetic-bridge-token|127\.0\.0\.1/);
});
test('failed direct bridge auth blocks catalog and doctor', async () => {
  const rows=await acceptEcc(env,async()=>new Response(null,{status:401}),backendFixture({ok:true}));
  assert.equal(rows.find(r=>r.id==='ecc-health-allow').status,'FAIL');
  assert.equal(rows.find(r=>r.id==='ecc-doctor').status,'NOT RUN');
});
test('doctor findings are failure, not transport success', async () => {
  const rows=await acceptEcc(env,async (url,init)=>new Response(null,{status:init.headers?.Authorization?200:401}),backendFixture({ok:false,private:'PRIVATE'}));
  assert.equal(rows.at(-1).code,'doctor-findings-or-truncation');
  assert.equal(rows.at(-1).status,'FAIL');
});
test('HTTPS status and MCP scope isolation; only configured catalogs assessed',async()=>{
  const report=await collectOperatorStatus(new Map([['ecc',{tools:new Set(['doctor'])}]]),async()=>[{name:'doctor'}]);
  const rows=await acceptIngress(env,async (url,init)=>{
    assert.equal(url.origin,'https://engineering.example.invalid');
    assert.equal(init.redirect,'error');
    if(url.pathname==='/mcp'){
      assert.equal(init.method,'POST');
      assert.equal(JSON.parse(init.body).method,'tools/list');
      return new Response(null,{status:403});
    }
    assert.equal(url.pathname,'/operator/status');
    return init.headers?.Authorization?Response.json(report):new Response(null,{status:401});
  });
  assert.ok(rows.every(r=>r.status==='PASS'));
  assert.doesNotMatch(JSON.stringify(rows),/header\.payload\.signature|engineering\.example\.invalid/);
});
test('anonymous access must fail closed before sending token',async()=>{
  let calls=0;
  const rows=await acceptIngress(env,async()=>{calls++;return new Response(null,{status:200})});
  assert.equal(calls,1);
  assert.equal(rows[0].status,'FAIL');
  assert.ok(rows.slice(1).every(r=>r.status==='NOT RUN'));
});
