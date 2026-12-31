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

// Exercise the public enrollment route without an admin insert.
const suffix=crypto.randomUUID().replaceAll('-','');
const auto=await groupHandle('o'+a.id+suffix);
const claim={pub:a.pub,suffix,keyTag:'f'.repeat(64)};
const create=(profile,data,status=200,target=auto)=>api(profile,'groups',data,status,target);
await create(a,{pub:a.pub},403);
await create(a,{...claim,suffix:'invalid'},400);
await create(a,{...claim,keyTag:undefined},400);
await create(b,{...claim,pub:b.pub},403);
await create(b,claim,401);
await create(a,claim,403,g);
await create(a,{...claim,legacy:local},400);
await create(a,{pub:a.pub,legacy:local,keyTag:claim.keyTag},403);
const count=async table=>(await db.prepare('SELECT count(*) AS n FROM '+table).first()).n;
assert.equal(await count('sync_auto_limits'),0);
const same=await requestFor(base,'groups',auto,a,claim);
assert.equal((await check(same.clone())).owner,a.id);
await check(same.clone(),409);
await Promise.all([create(a,claim),create(a,claim)]);
await create(a,{pub:a.pub},403);
await create(a,{...claim,keyTag:'e'.repeat(64)},403);
assert.equal(await count('sync_auto_limits'),1);
await api(a,'devices/register',{pub:b.pub},200,auto);
await api(b,'sync/pull',{},200,auto);
for(let i=0;i<30;i++){
 await db.prepare('INSERT INTO sync_devices(group_id,device_id,public_jwk,approved_by) VALUES(?,?,?,?)').bind(auto,i.toString(16).padStart(64,'0'),JSON.stringify(a.pub),a.id).run();
}
assert.equal((await api(a,'devices/register',{pub:c.pub},409,auto)).error,'device_limit');
await api(a,'devices/register',{pub:b.pub},200,auto);
await api(c,'sync/pull',{},403,auto);
const quota=()=>db.prepare('SELECT * FROM sync_auto_limits WHERE group_id=?').bind(auto).first();
const send=events=>api(a,'sync/push',{events},200,auto);
assert.equal((await send([first])).receipts[0].status,'stored');
assert.equal((await send([first])).receipts[0].status,'duplicate');
assert.equal((await quota()).stored_bytes,first.ciphertext.length);
await db.prepare('UPDATE sync_auto_limits SET stored_bytes=? WHERE group_id=?').bind(5242880-second.ciphertext.length,auto).run();
assert.equal((await api(a,'sync/push',{events:[second,third]},409,auto)).error,'storage_limit');
assert.equal((await quota()).record_count,1);
assert.equal((await api(a,'sync/pull',{},200,auto)).items.length,1);
await send([second]);
assert.equal((await quota()).stored_bytes,5242880);
await db.prepare('UPDATE sync_enrollments SET enabled=0 WHERE group_id=?').bind(auto).run();
await create(a,claim,403);
await api(a,'sync/pull',{},403,auto);
assert.equal((await db.prepare('SELECT enabled FROM sync_enrollments WHERE group_id=?').bind(auto).first()).enabled,0);
const pinned=await groupHandle('o'+a.id+'9'.repeat(32));
await db.prepare('INSERT INTO sync_enrollments(group_id,owner_id) VALUES(?,?)').bind(pinned,b.id).run();
await create(a,{...claim,suffix:'9'.repeat(32)},403,pinned);
await create(b,{pub:b.pub},200,pinned);
assert.equal(await count('sync_auto_limits'),1);
for(let i=1;i<=10;i++){
 const s=i.toString(16).padStart(32,'0');
 const response=await create(a,{...claim,suffix:s},i===10?409:200,await groupHandle('o'+a.id+s));
 if(i===10)assert.equal(response.error,'owner_limit');
}
assert.equal(await count('sync_auto_limits'),10);
for(let j=0;j<40;j++)await db.prepare('INSERT INTO sync_auto_limits(group_id,owner_id,key_tag) VALUES(?,?,?)').bind(j.toString(16).padStart(64,'0'),(j+1).toString(16).padStart(64,'0'),claim.keyTag).run();
assert.equal((await create(c,{...claim,pub:c.pub},409,await groupHandle('o'+c.id+suffix))).error,'group_limit');
assert.equal(await count('sync_auto_limits'),50);
if(!runtime){
 const token=(await import('node:crypto')).createHash('sha256').update('Rally-Legacy-v1/'+other+'/'+c.id).digest('hex');
 const env2={...env,RALLY_LEGACY_APPROVALS:token};
 await db.prepare('DELETE FROM sync_auto_limits WHERE group_id=?').bind('0'.repeat(64)).run();
 const legacy=(u,status)=>requestFor(base,'groups',other,u,{pub:u.pub,legacy:'a'.repeat(32),keyTag:claim.keyTag}).then(req=>check(req,status,env2));
 await legacy(b,403);
 await legacy(c,200);
}
console.log('PASS creator proof, idempotence, separate device access, suspension, quota rollback and group limits, '+runs+' HTTP checks');
} finally { await runtime?.close(); }
