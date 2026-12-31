import assert from 'node:assert/strict';
import {env} from './adapter.mjs';
import worker from '../src/worker.mjs';
import {deviceId,groupHandle,newEpochKey,seal,unseal,requestFor} from '../src/client.mjs';
const runtime=process.argv.includes('--runtime') ? await (await import('./runtime.mjs')).startRuntime() : null;
const db=runtime?.db ?? env.DB;
try {
const base='https://example.workers.dev';
const local='g'.repeat(32);
const g=await groupHandle(local),other=await groupHandle('a'.repeat(32));
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
async function profile(){
 const k=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const pub=await crypto.subtle.exportKey('jwk',k.publicKey);
 return {id:await deviceId(pub),pub,priv:await crypto.subtle.exportKey('jwk',k.privateKey),key:k.privateKey};
}
const a=await profile(),b=await profile(),c=await profile();
async function event(clock,id=crypto.randomUUID().replaceAll('-','')){
 const e={v:1,group:local,id,clock,actor:a.id,type:'member',payload:{name:'Test Player '+clock},pub:a.pub};
 const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},a.key,new TextEncoder().encode(canonical(e)));
 return {...e,signature:Buffer.from(sig).toString('base64url')};
}
let runs=0;
async function check(req,status=200,environment=env){
 const res=runtime && environment===env ? await runtime.fetch(req) : await worker.fetch(req,environment);
 const out=res.status===204?null:await res.json();
 assert.equal(res.status,status,req.url+' '+JSON.stringify(out).slice(0,250));runs++;
 return out;
}
async function api(user,route,data={},status=200,group=g){
 return check(await requestFor(base,route,group,user,data),status);
}
const health=new Request(base+'/health');
assert.equal((await check(health)).status,'healthy');
await check(health,503,{DB:env.DB});
await check(health,429,{...env,LIMITER:{limit:()=>({success:false})}});
await check(new Request(base+'/v1/groups',{method:'OPTIONS',headers:{Origin:'https://krips2.github.io'}}),204);
await check(new Request(base+'/v1/groups',{method:'OPTIONS',headers:{Origin:'https://other.example'}}),403);
await check(new Request(base+'/v1/sync/pull'),405);
await check(new Request(base+'/v1/other'),404);
await api(a,'groups',{pub:a.pub},403);
await db.prepare('INSERT INTO sync_enrollments (group_id,owner_id) VALUES (?,?)').bind(g,a.id).run();
await api(b,'groups',{pub:b.pub},403);
await api(a,'groups',{pub:a.priv},400);
await api(a,'groups',{pub:a.pub});
await api(a,'groups',{pub:a.pub});
await api(b,'sync/pull',{},403);
await api(a,'devices/register',{pub:b.pub});
await api(b,'devices/register',{pub:c.pub},403);
await api(b,'devices/revoke',{device:a.id},403);
await api(a,'devices/revoke',{device:a.id},400);
await api(a,'sync/pull',{},403,other);
const req=await requestFor(base,'sync/pull',g,b);
await check(req.clone());await check(req.clone(),409);
await check(new Request(base+'/v1/sync/rebuild',{method:'POST',headers:req.headers,body:await req.clone().text()}),401);
await check(await requestFor(base,'sync/pull',g,b,{},1),401);
const fake={...c,id:b.id};
await api(fake,'sync/pull',{},401);
console.log('PASS approval, origin, health, rate limit, request binding, authorization and replay');
const key=await newEpochKey(),one=await event(1),two=await event(2),three=await event(3);
const box=e=>seal(e,local,key,1);
const first=await box(one),second=await box(two),third=await box(three);
const push=(user,events,status=200)=>api(user,'sync/push',{events},status);
assert.equal((await push(a,[first,second])).receipts[0].status,'stored');
assert.equal((await push(b,[await box(one)])).receipts[0].status,'duplicate');
assert.equal((await push(b,[await box(await event(4,one.id))])).receipts[0].status,'conflict');
await push(a,[first,first],400);
await push(a,[{...first,epoch:2}],409);
await push(a,[third,{...second,id:'unique',iv:first.iv}],409);
assert.equal((await db.prepare('SELECT count(*) AS n FROM sync_events').first()).n,2);
const page=await api(b,'sync/pull',{limit:1});
assert(page.more);assert.deepEqual(await unseal(page.items[0],local,key),one);
await push(a,[third]);
const last=await api(b,'sync/pull',{through:page.through,after:page.next});
assert.equal(last.more,false);assert.equal(last.items.length,1);
assert.deepEqual(await unseal(last.items[0],local,key),two);
const extra=await api(b,'sync/pull',{after:last.next});
assert.deepEqual(await unseal(extra.items[0],local,key),three);
const verify=await api(b,'sync/verify',{ack:extra.next});
assert.equal(verify.ack,extra.next);
assert.equal(verify.items.length,3);assert(!('ciphertext' in verify.items[0]));
assert.equal((await api(b,'sync/verify',{ack:page.next})).ack,extra.next);
const restore=await api(b,'sync/rebuild');
assert.deepEqual(await Promise.all(restore.items.map(r=>unseal(r,local,key))),[one,two,three]);
assert(!JSON.stringify(restore).includes('Test Player'));
await assert.rejects(()=>unseal({...first,id:'other'},local,key));
await assert.rejects(()=>unseal(first,'other',key));
await assert.rejects(()=>box({...one,clock:200}));
console.log('PASS encrypted roundtrip, atomic rollback, duplicate/conflict detection, stable paging and rebuild');
await api(a,'devices/revoke',{device:b.id});
await api(b,'sync/rebuild',{},403);
await push(b,[third],403);
await api(a,'devices/register',{pub:b.pub},409);
assert.equal((await api(a,'devices/revoke',{device:b.id})).epoch,2);
await push(a,[third],409);
const key2=await newEpochKey();
await push(a,[await seal(await event(5),local,key2,2)]);
await db.prepare('UPDATE sync_enrollments SET enabled=0').run();
await api(a,'sync/verify',{},403);
console.log('PASS revocation, epoch change, disable switch, '+runs+' HTTP checks');

} finally { await runtime?.close(); }
