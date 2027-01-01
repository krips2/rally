// Rally Cloudflare relay v1. Web Crypto + D1, no external runtime packages.
const utf = new TextEncoder();
const routes = new Set(['groups','group/status','devices/policy','exchange','exchange/cancel','devices/pending','devices/grant','devices/register','devices/revoke','sync/push',
  'sync/pull','sync/verify','sync/rebuild']);
const keyId = /^[a-f0-9]{64}$/;
const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',utf.encode(text))),
  x=>x.toString(16).padStart(2,'0')).join('');
const eventId = /^[a-zA-Z0-9_-]{4,128}$/;
const isID = s => typeof s === 'string' && keyId.test(s);
const integer = x => Number.isSafeInteger(x) && x >= 0;
const check = (ok, code='bad_request', status=400) => {
  if (!ok) throw Object.assign(new Error(code), {status,code});
};
function fields(obj, allowed) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).every(k=>allowed.includes(k)));
}
function decode(s, min, max=min) {
  check(typeof s==='string' && s.length>=min && s.length<=max && /^[A-Za-z0-9_-]+$/.test(s));
  let raw;
  try { raw=atob(s.replaceAll('-','+').replaceAll('_','/')); } catch { check(false); }
  check(btoa(raw).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')===s);
  return Uint8Array.from(raw, c=>c.charCodeAt(0));
}
async function pubKey(jwk) {
  fields(jwk,['kty','crv','x','y','ext','key_ops']);
  check(jwk.kty==='EC' && jwk.crv==='P-256');
  decode(jwk.x,43); decode(jwk.y,43);
  // Match Rally v1.23.7's sorted public JWK fingerprint exactly.
  const pub={crv:'P-256',kty:'EC',x:jwk.x,y:jwk.y};
  const json=JSON.stringify(pub);
  const hash=await crypto.subtle.digest('SHA-256',utf.encode(json));
  const id=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  let key;
  try { key=await crypto.subtle.importKey('jwk',pub,{name:'ECDSA',namedCurve:'P-256'},false,['verify']); }
  catch {check(false,'invalid_public_key');}
  return {id,json,key};
}
const canon=v=>v===null||typeof v!=='object'?JSON.stringify(v):
 Array.isArray(v)?'['+v.map(canon).join(',')+']':
 '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';
// Validate the signed chain. Rally clients separately replay group membership
// and accept only the locally approved, currently active recovery signer.
async function recoveryEvent(event,gid,type){
  fields(event,['v','group','id','clock','actor','type','payload','pub','signature']);
  const {signature,...record}=event;
  check(record.v===1&&record.group===gid&&record.type===type&&integer(record.clock)
    &&typeof record.id==='string'&&eventId.test(record.id));
  const {key,id}=await pubKey(record.pub);
  check(id===record.actor&&await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},
    key,decode(signature,86),utf.encode(canon(record))),'invalid_recovery',403);
}
async function firstSetup(input,g,d){
  fields(input,['kind','gid','lookup','proof']);
  const {gid,lookup,kind,proof}=input;
  check(isID(lookup)&&typeof gid==='string');
  if(kind==='claim'){
    check(/^[a-z0-9]{32}$/.test(gid)&&proof===undefined);
  }else{
    const creator=/^o([a-f0-9]{64})[a-f0-9]{32}$/.exec(gid)?.[1];
    check(kind==='recovery'&&creator&&creator!==d&&Array.isArray(proof)&&proof.length>0&&proof.length<=8);
    let last=creator,clock=0;
    const seen=new Set([creator]);
    for(const pair of proof){
      fields(pair,['request','approval']);
      const {request,approval}=pair;
      await recoveryEvent(request,gid,'recovery-request');
      await recoveryEvent(approval,gid,'recovery-approve');
      fields(request.payload,['player','base']);
      fields(approval.payload,['request']);
      check(request.payload.player===creator&&request.payload.base===last&&!seen.has(request.actor)
        &&approval.actor!==request.actor&&approval.payload.request===request.id
        &&request.clock>clock&&approval.clock>request.clock,'invalid_recovery',403);
      last=request.actor;
      seen.add(last);
      clock=approval.clock;
    }
    check(last===d,'invalid_recovery',403);
  }
  const base=await digest('Rally-Sync-v1/group/'+gid);
  const route=await digest('Rally-Bootstrap-v1/'+base+'/'+lookup+'/'+(kind==='claim'?'legacy':d));
  check(route===g,'invalid_route',403);
  return {base,locator:await digest('Rally-Policy-v1/'+base+'/'+lookup)};
}
async function read(req) {
  check(req.headers.get('Content-Type')?.split(';')[0].trim()==='application/json','json_required',415);
  const max=262144;
  check(Number(req.headers.get('Content-Length')||0)<=max,'too_large',413);
  check(req.body);
  const reader=req.body.getReader(), buf=new Uint8Array(max);
  let n=0;
  for (;;) {
    const {value,done}=await reader.read();
    if(done)break;
    if(n+value.length>max){await reader.cancel();check(false,'too_large',413);}
    buf.set(value,n); n+=value.length;
  }
  try {
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n));
    return {raw,body:JSON.parse(raw)};
  } catch {check(false,'invalid_json');}
}
const columns='seq,event_id AS id,fingerprint,epoch';
const latest='SELECT coalesce(max(seq),0) AS head FROM sync_events WHERE group_id=?';
async function sync(req,env,url,route) {
  const db=env.DB;
  const st=(sql,...args)=>db.prepare(sql).bind(...args);
  const {raw,body}=await read(req);
  if(route==='group/status'){
    fields(body,['locator','resolve']);
    check(body.resolve===undefined||body.resolve===true);
    check(isID(body.locator));
    // One opaque lookup and no device identifier, enrollment, nonce, or roster.
    const row=await st('SELECT p.group_id,e.owner_id,p.enabled AND e.enabled AS enabled FROM sync_group_policy p JOIN sync_enrollments e ON e.group_id=p.group_id WHERE p.locator=?',body.locator).first();
    return {managed:!!row,enabled:row?.enabled===1,
      ...(body.resolve&&row?{tag:await digest('Rally-Route-v1/'+row.group_id),ownerTag:await digest('Rally-Owner-v1/'+row.group_id+'/'+row.owner_id)}:{})};
  }
  fields(body,['group','device','ts','nonce','data']);
  const {group:g,device:d,ts,nonce,data}=body;
  check(isID(g)&&isID(d)&&integer(ts));
  decode(nonce,22);
  const now=Math.floor(Date.now()/1000);
  check(Math.abs(ts-now)<=120,'clock_skew',401);
  const creating=route==='groups',admin=route.startsWith('devices/');
  const pairing=route==='exchange'||route==='exchange/cancel';
  const signature=decode(req.headers.get('X-Rally-Signature'),86);
  let identity,access;
  if(pairing){
    fields(data,['pub','request','until']);
    identity=await pubKey(data.pub);
    check(typeof data.request==='string'&&data.request.length>=100&&data.request.length<=2048&&/^R1\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{86}$/.test(data.request));
    if(route==='exchange')check(integer(data.until)&&data.until>now&&data.until<=now+604920);
  }else if(creating) {
    fields(data,['pub','suffix','keyTag','legacy','bootstrap','lookup']);
    identity=await pubKey(data.pub);
  } else {
    access=await st('SELECT * FROM sync_active_devices WHERE group_id=? AND device_id=?',g,d).first();
    check(access,'not_authorized',403);
    identity=await pubKey(JSON.parse(access.public_jwk));
  }
  const message=['Rally-Sync-v1','POST',url.origin,url.pathname,raw].join('\n');
  check(identity.id===d && await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},
    identity.key,signature,utf.encode(message)),'invalid_signature',401);
  if(admin)check(access.owner_id===d,'owner_required',403);
  // A signed creator suffix binds the requesting key to the exact Rally group.
  // Older clients and pre-approved groups still use the existing enrollment gate.
  let enroll=false,setup,locator;
  if(creating){
    const proof=data.suffix!==undefined, legacy=data.legacy!==undefined;
    const special=data.bootstrap!==undefined;
    check(Number(proof)+Number(legacy)+Number(special)<=1);
    check(data.lookup===undefined||(proof&&isID(data.lookup)));
    if(special){
      setup=await firstSetup(data.bootstrap,g,d);
      locator=setup.locator;
      enroll=true;
    }else if(proof){
      if(data.lookup)locator=await digest('Rally-Policy-v1/'+g+'/'+data.lookup);
      check(typeof data.suffix==='string'&&/^[a-f0-9]{32}$/.test(data.suffix));
      check(await digest('Rally-Sync-v1/group/o'+d+data.suffix)===g,'creator_required',403);
      enroll=true;
    }else if(legacy){
      check(typeof data.legacy==='string'&&/^[a-z0-9]{32}$/.test(data.legacy));
      check(await digest('Rally-Sync-v1/group/'+data.legacy)===g,'legacy_mismatch',403);
      const approval=await digest('Rally-Legacy-v1/'+g+'/'+d);
      enroll=(env.RALLY_LEGACY_APPROVALS||'').split(/[\s,]+/).includes(approval);
    }
    check(proof||legacy||special?isID(data.keyTag):data.keyTag===undefined);
  }
  // A signed applicant may only post or collect its own request. Recheck suspension,
  // recipient revocation and the exact pending request in the same D1 transaction.
  let gate=pairing
    ? 'SELECT 1 FROM sync_active_devices WHERE group_id=? AND device_id=owner_id AND owner_id<>? AND NOT EXISTS (SELECT 1 FROM sync_revocations WHERE group_id=? AND device_id=?)'
    : creating
    ? 'SELECT 1 FROM sync_enrollments WHERE group_id=? AND owner_id=? AND enabled=1'
      +' AND NOT EXISTS (SELECT 1 FROM sync_auto_limits WHERE group_id=? AND (owner_id<>? OR key_tag<>?))'
    : 'SELECT 1 FROM sync_active_devices WHERE group_id=? AND device_id=? AND epoch=?'
      +(admin?' AND owner_id=device_id':'');
  let target;
  const extra=pairing?[g,d]:creating?[g,d,data.keyTag||'']:[access.epoch];
  // The authorization constraint rolls the entire batch back on a conflict.
  // Never replace even a paused or pre-policy enrollment.
  const available=(setup?' AND NOT EXISTS (SELECT 1 FROM sync_enrollments WHERE group_id=?)':'')
    +(locator?' AND NOT EXISTS (SELECT 1 FROM sync_group_policy WHERE locator=? AND group_id<>?)':'');
  const availabilityArgs=[...(setup?[setup.base]:[]),...(locator?[locator,g]:[])];
  gate+=available;
  extra.push(...availabilityArgs);
  if(route==='devices/grant'){
    fields(data,['pub','request','reply','epoch']);
    target=await pubKey(data.pub);
    check(data.epoch===access.epoch,'refresh_epoch',409);
    check(target.id!==d&&typeof data.request==='string'&&data.request.length<=2048&&typeof data.reply==='string'&&data.reply.length>=100&&data.reply.length<=16384&&/^R1\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{86}$/.test(data.reply));
    gate+=' AND EXISTS (SELECT 1 FROM sync_exchange WHERE group_id=? AND device_id=? AND request=? AND expires_at>? AND reply IS NULL) AND NOT EXISTS (SELECT 1 FROM sync_revocations WHERE group_id=? AND device_id=?)';
    extra.push(g,target.id,data.request,now,g,target.id);
  }
  // The administrative suspension check remains independent of the owner switch.
  // Apply it and the group switch inside every transfer transaction, even for old clients.
  if(!['devices/policy','devices/revoke','exchange/cancel'].includes(route)){
    gate+=' AND NOT EXISTS (SELECT 1 FROM sync_group_policy WHERE group_id=? AND enabled=0)';
    extra.push(g);
  }
  // Recheck permissions inside the same transaction as reads or writes.
  const statements=[
    st('DELETE FROM sync_nonces WHERE rowid IN (SELECT rowid FROM sync_nonces WHERE expires_at<? LIMIT 32)',now),
    st('INSERT INTO sync_nonces(group_id,device_id,nonce,expires_at,allowed) VALUES (?,?,?,?,EXISTS('+gate+'))',
       g,d,nonce,ts+180,g,d,...extra)
  ];
  if(enroll){
    statements.unshift(
      st('INSERT INTO sync_auto_limits(group_id,owner_id,key_tag) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM sync_enrollments WHERE group_id=?)'+available+' ON CONFLICT(group_id) DO NOTHING',g,d,data.keyTag,g,...availabilityArgs),
      st('INSERT INTO sync_enrollments(group_id,owner_id) SELECT group_id,owner_id FROM sync_auto_limits WHERE group_id=? AND owner_id=? AND key_tag=? ON CONFLICT(group_id) DO NOTHING',g,d,data.keyTag)
    );
  }
  const add=(sql,...args)=>statements.push(st(sql,...args));
  let pageSize,head,after,events,device;
  if(route==='devices/policy'){
    fields(data,['lookup','enabled','initialize','base']);
    check(data.base===undefined||isID(data.base));
    check(isID(data.lookup)&&typeof data.enabled==='boolean'&&typeof data.initialize==='boolean');
    const locator=await digest('Rally-Policy-v1/'+(data.base||g)+'/'+data.lookup);
    // Upgrading an old browser must never override a newer owner decision.
    if(data.base)add('UPDATE sync_group_policy SET enabled=? WHERE group_id=? AND locator=? AND ?=0',
       Number(data.enabled),g,locator,Number(data.initialize));
    else add('INSERT INTO sync_group_policy(group_id,locator,enabled) VALUES(?,?,?) ON CONFLICT(group_id) DO UPDATE SET enabled=excluded.enabled WHERE locator=excluded.locator AND ?=0',
       g,locator,Number(data.enabled),Number(data.initialize));
    add('SELECT enabled FROM sync_group_policy WHERE group_id=? AND locator=?',g,locator);
  }else if(pairing){
    add('DELETE FROM sync_exchange WHERE group_id=? AND expires_at<=?',g,now);
    if(route==='exchange/cancel'){
      add('DELETE FROM sync_exchange WHERE group_id=? AND device_id=? AND request=?',g,d,data.request);
    }else{
      add('INSERT INTO sync_exchange(group_id,device_id,request,expires_at) VALUES(?,?,?,?) ON CONFLICT(group_id,device_id) DO UPDATE SET request=excluded.request,expires_at=excluded.expires_at,reply=NULL,reply_epoch=NULL WHERE request<>excluded.request',g,d,data.request,data.until);
    }
    add('SELECT reply,reply_epoch FROM sync_exchange WHERE group_id=? AND device_id=? AND request=? AND expires_at>?',g,d,data.request,now);
  }else if(route==='devices/pending'){
    fields(data,[]);
    add('DELETE FROM sync_exchange WHERE group_id=? AND expires_at<=?',g,now);
    add('SELECT device_id AS device FROM sync_active_devices WHERE group_id=? AND device_id<>owner_id',g);
    add('SELECT device_id AS device,request FROM sync_exchange WHERE group_id=? AND expires_at>? AND reply IS NULL ORDER BY expires_at LIMIT 64',g,now);
  }else if(route==='devices/grant'){
    device=target.id;
    add('INSERT INTO sync_devices(group_id,device_id,public_jwk,approved_by) VALUES(?,?,?,?) ON CONFLICT(group_id,device_id) DO NOTHING',g,device,target.json,d);
    add('UPDATE sync_exchange SET reply=?,reply_epoch=? WHERE group_id=? AND device_id=? AND request=?',data.reply,access.epoch,g,device,data.request);
    add('SELECT 1 AS ok FROM sync_active_devices WHERE group_id=? AND device_id=?',g,device);
  }else if(creating) {
    add('INSERT INTO sync_groups(group_id,owner_id) VALUES(?,?) ON CONFLICT(group_id) DO NOTHING',g,d);
    if(setup)add('INSERT INTO sync_group_policy(group_id,locator,enabled) VALUES(?,?,1) ON CONFLICT(group_id) DO NOTHING',g,locator);
    add('INSERT INTO sync_devices(group_id,device_id,public_jwk,approved_by) SELECT group_id,owner_id,?,owner_id FROM sync_groups WHERE group_id=? AND owner_id=? ON CONFLICT(group_id,device_id) DO NOTHING',identity.json,g,d);
  } else if(route==='devices/register') {
    fields(data,['pub']);
    const target=await pubKey(data.pub);
    device=target.id;
    add('INSERT INTO sync_devices(group_id,device_id,public_jwk,approved_by) VALUES(?,?,?,?) ON CONFLICT(group_id,device_id) DO NOTHING',g,device,target.json,d);
    add('SELECT 1 AS ok FROM sync_active_devices WHERE group_id=? AND device_id=?',g,device);
  } else if(route==='devices/revoke') {
    fields(data,['device']);
    device=data.device;
    check(isID(device)&&device!==d,'invalid_target');
    add('INSERT INTO sync_revocations(group_id,device_id,revoked_by) SELECT group_id,device_id,? FROM sync_devices WHERE group_id=? AND device_id=? ON CONFLICT(group_id,device_id) DO NOTHING',d,g,device);
    add('SELECT 1 AS ok FROM sync_revocations WHERE group_id=? AND device_id=?',g,device);
  } else if(route==='sync/push') {
    fields(data,['events']);
    events=data.events;
    check(Array.isArray(events)&&events.length>=1&&events.length<=16,'batch_size');
    const ids=new Set();
    for(const e of events){
      fields(e,['id','fingerprint','epoch','iv','ciphertext']);
      check(typeof e.id==='string'&&eventId.test(e.id)&&!ids.has(e.id)&&isID(e.fingerprint));
      ids.add(e.id);
      check(e.epoch===access.epoch,'refresh_epoch',409);
      decode(e.iv,16);decode(e.ciphertext,24,174763);
      add('INSERT INTO sync_events(group_id,event_id,fingerprint,epoch,iv,ciphertext,submitted_by) VALUES(?,?,?,?,?,?,?) ON CONFLICT(group_id,event_id) DO NOTHING',
        g,e.id,e.fingerprint,e.epoch,e.iv,e.ciphertext,d);
    }
    add('SELECT '+columns+' FROM sync_events WHERE group_id=? AND event_id IN ('+events.map(()=>'?').join(',')+')',g,...ids);
  } else {
    const verify=route==='sync/verify';
    fields(data,verify?['after','through','limit','ack']:['after','through','limit']);
    after=data.after??0;
    pageSize=data.limit??(verify?128:12);
    check(integer(after)&&integer(pageSize)&&pageSize>0&&pageSize<=(verify?256:16));
    const current=(await st(latest,g).first()).head;
    head=data.through??current;
    check(integer(head)&&after<=head&&head<=current,'invalid_cursor',409);
    if(data.ack!==undefined){
      check(integer(data.ack)&&data.ack<=current,'invalid_ack');
      add('INSERT INTO sync_checkpoints(group_id,device_id,acknowledged_seq) SELECT ?,?,? WHERE ?=0 OR EXISTS(SELECT 1 FROM sync_events WHERE group_id=? AND seq=?) ON CONFLICT(group_id,device_id) DO UPDATE SET acknowledged_seq=excluded.acknowledged_seq,updated_at=unixepoch() WHERE excluded.acknowledged_seq>sync_checkpoints.acknowledged_seq',
        g,d,data.ack,data.ack,g,data.ack);
    }
    if(verify)add('SELECT acknowledged_seq FROM sync_checkpoints WHERE group_id=? AND device_id=?',g,d);
    add('SELECT '+columns+(verify?'':',iv,ciphertext,submitted_by AS submittedBy')+
       ' FROM sync_events WHERE group_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?',g,after,head,pageSize+1);
  }
  if(pairing)add('SELECT epoch,owner_id FROM sync_active_devices WHERE group_id=? AND device_id=owner_id',g);
  else add('SELECT epoch FROM sync_active_devices WHERE group_id=? AND device_id=?',g,d);
  let rows;
  try {rows=await db.batch(statements);}
  catch(err) {
    const msg=String(err.message);
    for(const kind of ['owner','group','storage','device','exchange']){
      if(msg.includes('rally_'+kind+'_limit'))check(false,kind+'_limit',409);
    }
    if(msg.includes('rally_authorized'))check(false,'not_authorized_or_epoch_changed',403);
    if(msg.includes('sync_nonces')&&msg.includes('UNIQUE'))check(false,'replay',409);
    if(msg.includes('sync_events')&&msg.includes('UNIQUE'))check(false,'iv_conflict',409);
    throw err;
  }
  const epoch=rows.at(-1).results[0]?.epoch;
  check(epoch,'not_authorized',403);
  const records=rows.at(-2).results;
  if(route==='devices/policy'){
    check(records.length===1,'policy_conflict',409);
    return {enabled:records[0].enabled===1,managed:true};
  }
  if(pairing)return {owner:rows.at(-1).results[0].owner_id,epoch,reply:records[0]?.reply_epoch===epoch?records[0].reply:null};
  if(route==='devices/pending')return {requests:records,registered:rows.at(-3).results.map(row=>row.device),epoch};
  if(creating)return {group:g,owner:d,epoch};
  if(admin) {
    check(records.length,route.endsWith('register')?'device_revoked':'unknown_device',409);
    return {device,epoch};
  }
  if(events){
    const byId=new Map(records.map(r=>[r.id,r]));
    const receipts=events.map((e,i)=>{
      const stored=byId.get(e.id);
      return {id:e.id,seq:stored.seq,fingerprint:stored.fingerprint,
        status:stored.fingerprint!==e.fingerprint?'conflict':rows[2+i].meta.changes?'stored':'duplicate'};
    });
    return {receipts,epoch};
  }
  const items=records.slice(0,pageSize);
  const page={epoch,through:head,next:items.at(-1)?.seq??after,more:records.length>pageSize,items};
  if(route==='sync/verify')page.ack=rows.at(-3).results[0]?.acknowledged_seq??0;
  return page;
}
export default {
 async fetch(request,env) {
  const url=new URL(request.url);
  const origin=request.headers.get('Origin');
  const headers={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff'};
  const reply=(body,status=200)=>new Response(body===null?null:JSON.stringify(body),{status,headers});
  if(origin){
    if(origin!==(env.RALLY_ORIGIN||'https://krips2.github.io'))return reply({error:'origin_denied'},403);
    headers['Access-Control-Allow-Origin']=origin;
    headers['Access-Control-Allow-Headers']='Content-Type, X-Rally-Signature';
    headers['Access-Control-Allow-Methods']='GET, POST, OPTIONS';
  }
  try {
    const route=url.pathname.slice(4),health=url.pathname==='/health';
    check(!url.search&&(health||url.pathname.startsWith('/v1/')&&routes.has(route)),'not_found',404);
    if(request.method==='OPTIONS')return reply(null,204);
    check(request.method===(health?'GET':'POST'),'method_not_allowed',405);
    if(env.LIMITER){
      const res=await env.LIMITER.limit({key:'rally:'+ (request.headers.get('CF-Connecting-IP')||'unknown')});
      check(res.success,'rate_limited',429);
    }
    if(health){
      const info=await env.DB.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('sync_groups','sync_devices','sync_events','sync_checkpoints','sync_revocations','sync_nonces','sync_enrollments','sync_active_devices','sync_rotate_epoch','sync_auto_limits','sync_auto_capacity','sync_auto_storage','sync_auto_devices','sync_exchange','sync_exchange_limit','sync_exchange_revoke','sync_group_policy')").first();
      const ready=info.n===17&&!!env.LIMITER;
      return reply({status:ready?'healthy':'setup_required',schema:info.n===17,limiter:!!env.LIMITER,version:1,creatorEnrollment:ready,deviceExchange:ready,groupPolicy:ready,recoveryEnrollment:ready},ready?200:503);
    }
    check(env.LIMITER,'limiter_required',503);
    return reply(await sync(request,env,url,route));
  }catch(err) {
    return err.status&&err.code&&typeof err.code==='string'&&Number.isInteger(err.status)
      ? reply({error:err.code},err.status) : reply({error:'service_unavailable'},503);
  }
 }
};
