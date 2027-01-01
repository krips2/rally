// Rally cloud pilot. The only network destination is the Rally Worker.
// The caller injects Rally's local membership, storage and merge operations.
import {groupHandle,deviceId,publicPart,seal,unseal,requestFor,encode,decode,canon,sha} from './cloud-client-6f5d13db71.js';
const origin='https://rally-sync.krips2.workers.dev';
const utf=new TextEncoder(), subtle=crypto.subtle;
const fail=message=>{throw new Error(message)};
const requireOk=(ok,message)=>{if(!ok)fail(message)};
const text=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const signParams={name:'ECDSA',hash:'SHA-256'};
const ec={name:'ECDH',namedCurve:'P-256'};
const randomKey=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
const aes=s=>subtle.importKey('raw',decode(s),'AES-GCM',false,['encrypt','decrypt']);
export const storageKey=(g,id)=>'cloud-v1:'+g+':'+id;
async function signed(me,payload){
  const key=await subtle.importKey('jwk',me.priv,{...ec,name:'ECDSA'},false,['sign']);
  const msg=encode(utf.encode(JSON.stringify(payload)));
  const sig=await subtle.sign(signParams,key,utf.encode('Rally pairing v1/'+msg));
  return 'R1.'+msg+'.'+encode(sig);
}
async function readCode(code,kind,group){
  const [tag,msg,sig,...tail]=code.trim().split('.');
  requireOk(code.length<50000 && tag==='R1' && msg && sig && !tail.length,'The cloud connection request is incomplete.');
  const data=JSON.parse(text(decode(msg)));
  requireOk(data.group===group && data.kind===kind && data.until>Date.now() && data.until<=Date.now()+7*86400000+120000,'The connection request expired or belongs to another group.');
  const pub=publicPart(data.pub), id=await deviceId(pub);
  const key=await subtle.importKey('jwk',pub,{...ec,name:'ECDSA'},false,['verify']);
  requireOk(await subtle.verify(signParams,key,decode(sig),utf.encode('Rally pairing v1/'+msg)),'Invalid pairing signature.');
  return {...data,pub,id};
}
// Ephemeral key agreement is separate from the existing device signing keys.
async function wrappingKey(privateKey,other,context){
  const peer=await subtle.importKey('jwk',publicPart(other),ec,false,[]);
  const secret=await subtle.deriveBits({name:'ECDH',public:peer},privateKey,256);
  const material=await subtle.importKey('raw',secret,'HKDF',false,['deriveKey']);
  return subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:utf.encode(context),info:utf.encode('Rally cloud pairing v1')},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
const pairingContext=(g,owner,to,nonce)=>JSON.stringify([g,owner,to,nonce]);
const CHECK='Cloud records differ from this device. Cloud sync stopped. Keep local data and check Data health.';
const REPAIR='Cloud keys have changed. Reconnect this device. Keep this device’s local data.';
const epochOK=(cfg,n)=>requireOk(Number.isSafeInteger(n)&&n===cfg.keys.length,REPAIR);
const fingerprint=item=>sha(canon(item));
export function recoveredOwner(roster,creator){
  const signer=roster?.playerKeys?.[creator];
  if(creator&&signer&&signer!==creator&&roster.activeDevices?.[signer]?.player===creator
    &&roster.recoveryRequests?.some(r=>r.status==='approved'&&r.player===creator&&r.signer===signer))return signer;
}
export async function createSession({group,me,store,call,active,read,valid,merge,guard,refresh,roster=()=>null,refreshMembers=async()=>{},removed=()=>false}){
  const gid=group.id, base=await groupHandle(gid), id=me.id;
  requireOk(!group.demo&&!group.deleted&&await deviceId(me.pub)===id,'Open a real group with your active profile.');
  const creator=/^o([a-f0-9]{64})[a-f0-9]{32}$/.exec(gid)?.[1];
  const legacy=/^[a-z0-9]{32}$/.test(gid);
  const lookup=await sha('Rally-Lookup-v1/'+base+'/'+group.secret);
  const locator=await sha('Rally-Policy-v1/'+base+'/'+lookup);
  const route=signer=>sha('Rally-Bootstrap-v1/'+base+'/'+lookup+'/'+(legacy?'legacy':signer));
  const refreshMessage='Sync with a group member to refresh the approved recovery records, then try again.';
  async function recoveryProof(){
    const m=roster(), events=await read(), proof=[];
    requireOk(creator&&recoveredOwner(m,creator)===id&&m.keyPlayers[id]===creator,'Use the original creator device or the phone with an approved recovery.');
    let signer=id;
    while(signer!==creator){
      const link=m.recoveryRequests.find(r=>r.status==='approved'&&r.player===creator&&r.signer===signer);
      requireOk(link&&proof.length<8,refreshMessage);
      const request=events.find(e=>e.id===link.id&&e.type==='recovery-request'&&e.actor===signer);
      const approval=events.find(e=>e.type==='recovery-approve'&&e.payload.request===link.id&&m.keyPlayers[e.actor]===link.approvedBy);
      requireOk(request&&approval&&await valid(request)&&await valid(approval),refreshMessage);
      proof.unshift({request,approval});
      signer=link.base;
    }
    return proof;
  }
  const key=storageKey(gid,id);
  let cfg=await store.load(key) || {enabled:false,keys:[],devices:[]};
  let handle=cfg.route||base;
  const save=async(next)=>{
    await store.save(key,next);
    cfg=next;
  };
  const access=async()=>{
    await guard();
    requireOk(active(id),'This device is no longer active in the group.');
  };
  const rpc=async(path,data,target=handle)=>{
    await access();
    const request=await requestFor(origin,path,target,me,data);
    const out=await call(request);
    if(!out.ok){
      const info=await out.json().catch(()=>({}));
      if(out.status===401)fail('Check this device’s date and time, then try again.');
      if(out.status===403&&path==='exchange')fail('Check that the owner has enabled cloud sync and this device still has access.');
      if(info.error==='exchange_limit')fail('Too many connection requests. Try again later.');
      if(out.status===403)fail(path!=='groups'?'Cloud access is unavailable. Check device approval with the cloud owner.':
        'Cloud setup is unavailable. If this group already has cloud sync, keep the original creator device and its cloud keys.');
      if(info.error==='owner_limit')fail('This creator has reached the limit of 10 cloud groups. Peer sync still works.');
      if(info.error==='group_limit')fail('The cloud service has reached its group limit. Peer sync still works.');
      if(info.error==='storage_limit')fail('This group has reached its cloud storage limit. Use peer sync for new records.');
      if(info.error==='device_limit')fail('This group has reached its cloud device limit. Peer sync still works.');
      if(out.status===429)fail('Cloud request limit reached. Retry in a few minutes.');
      if(info.error==='refresh_epoch')fail(REPAIR);
      if(out.status===409)fail('Cloud sync conflict. Retry or check the group’s device permissions.');
      fail('Could not reach cloud sync. Local records are safe.');
    }
    return out.json();
  };
  const devicesOK=()=>requireOk(!cfg.devices.some(d=>!active(d.id)),'Revoke inactive devices under Cloud sync before uploading more records.');
  const ownerOnly=()=>requireOk(cfg.owner===id && cfg.keys.length,'Only the enrolled cloud owner can manage devices.');
  // The status probe has no device identity, roster, name, public key or records.
  // Only the owner's signed request can create or update the group policy.
  const discover=async()=>{
    await access();
    const response=await call(new Request(origin+'/v1/group/status',{method:'POST',cache:'no-store',
      credentials:'omit',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:JSON.stringify({locator,resolve:true})}));
    requireOk(response.ok,'Cannot check the group setting right now. Local play is available.');
    const state=await response.json();
    requireOk(typeof state.managed==='boolean'&&typeof state.enabled==='boolean'&&(!state.enabled||state.managed),CHECK);
    if(state.managed){
      const tag=g=>sha('Rally-Route-v1/'+g);
      if(state.tag!==await tag(handle)){
        requireOk(!cfg.owner,CHECK);
        const recovered=recoveredOwner(roster(),creator);
        requireOk(legacy||recovered,refreshMessage);
        const candidate=await route(recovered);
        requireOk(state.tag===await tag(candidate),refreshMessage);
        handle=candidate;
      }
      if(cfg.firstKey&&!cfg.owner&&state.ownerTag===await sha('Rally-Owner-v1/'+handle+'/'+id)){
        // The owner may have lost the first setup response. Keep the original
        // key commitment and let the same device explicitly retry setup.
        return {managed:false,enabled:false};
      }
    }
    return state;
  };
  const publish=async(enabled,initialize=false)=>{
    ownerOnly();
    const result=await rpc('devices/policy',{lookup,enabled,initialize,base:handle===base?undefined:base});
    requireOk(result.managed===true&&typeof result.enabled==='boolean'&&(initialize||result.enabled===enabled),CHECK);
    await save({...cfg,managed:true,groupOn:result.enabled,enabled:result.enabled});
  };
  const followGroup=async()=>{
    if(cfg.owner===id){
      if(!cfg.managed)await publish(!!cfg.enabled,true);
      else{
        const state=await discover();
        requireOk(state.managed,CHECK);
        if(state.enabled!==cfg.enabled)await save({...cfg,enabled:state.enabled,groupOn:state.enabled});
      }
      return cfg.enabled;
    }
    if(!cfg.owner&&creator===id)return false;
    const state=await discover();
    if(!state.managed){
      // Existing v1.26 connections keep their local choices until the owner upgrades.
      return !cfg.managed&&(!!cfg.enabled||!!cfg.pending?.auto);
    }
    const enabled=state.enabled&&!!cfg.owner;
    if(!cfg.managed||cfg.groupOn!==state.enabled||cfg.enabled!==enabled||cfg.route!==handle)
      await save({...cfg,route:handle,managed:true,groupOn:state.enabled,enabled});
    return state.enabled;
  };
  const inbox=async()=>{
    await refreshMembers();
    const box=await rpc('devices/pending',{});
    epochOK(cfg,box.epoch);
    const devices=box.registered.map(device=>({id:device,name:active(device)||cfg.devices.find(d=>d.id===device)?.name||'Unknown device'}));
    if(canon(devices)!==canon(cfg.devices))await save({...cfg,devices});
    // Missing records alone are insufficient for permanent revocation.
    for(const item of devices)if(!active(item.id)&&removed(item.id))await service.revoke(item.id);
    return box.requests;
  };
  const service={
    get info(){return {managed:!!cfg.managed,groupOn:cfg.groupOn,enabled:cfg.enabled,paired:!!cfg.owner,owner:cfg.owner===id,ownerId:cfg.owner||creator,devices:cfg.devices,last:cfg.last,waiting:cfg.groupOn!==false&&!!cfg.pending?.auto}},
    legacy,canEnroll:creator===id,
    async activate(confirmation){
      requireOk(!cfg.owner&&!cfg.managed,'This group already has cloud sync. Keep the existing owner device and keys.');
      await refreshMembers();
      await access();
      const data={pub:publicPart(me.pub)};
      let target=base;
      if(creator===id){
        data.suffix=gid.slice(-32);
        data.lookup=lookup;
      }else{
        if(legacy)requireOk(confirmation==='claim','Confirm that you want to become the cloud owner.');
        const proof=legacy?undefined:await recoveryProof();
        data.bootstrap={gid,lookup,kind:legacy?'claim':'recovery',proof};
        target=await route(id);
      }
      const first=cfg.firstKey||randomKey();
      if(!cfg.firstKey)await save({...cfg,firstKey:first});
      data.keyTag=await sha('Rally-FirstKey-v1/'+target+'/'+first);
      const result=await rpc('groups',data,target);
      handle=target;
      requireOk(result.owner===id && result.group===handle && result.epoch===1,'Existing cloud owner setup required.');
      const page=await rpc('sync/verify',{limit:1});
      requireOk(page.through===0 && page.epoch===1,'This group already has cloud history. Keep the original owner device and its keys.');
      const keys=[first];
      await save({owner:id,route:handle,enabled:true,devices:[],keys});
      await publish(true,true);
    },
    async enable(enabled){
      ownerOnly();
      await publish(enabled);
    },
    async join(){
      requireOk(!cfg.owner||cfg.owner!==id&&cfg.enabled,'Resume cloud sync before reconnecting.');
      await access();
      if(!cfg.pending?.auto||cfg.pending.until<=Date.now()+5000)await service.request();
      const {code,until}=cfg.pending;
      const data={pub:publicPart(me.pub),request:code,until:Math.floor(until/1000)};
      const result=await rpc('exchange',data);
      if(!result.reply)return false;
      await service.accept(result.reply,result.owner);
      // Acknowledgement can be lost safely. The server also expires stale mail.
      try{await rpc('exchange/cancel',{pub:data.pub,request:code})}catch{}
      return true;
    },
    async cancel(){
      if(!cfg.pending?.auto)return;
      const request=cfg.pending.code;
      await save({...cfg,pending:undefined,enabled:false});
      try{await rpc('exchange/cancel',{pub:publicPart(me.pub),request})}catch{fail('Stopped on this device. The request could not be withdrawn and will expire within seven days.')}
    },
    async request(){
      requireOk(cfg.owner!==id,'Use a different device to request access.');
      await access();
      const pair=await subtle.generateKey(ec,false,['deriveBits']);
      const nonce=randomKey(), until=Date.now()+7*86400000;
      const code=await signed(me,{kind:'auto-request',group:handle,until,nonce,pub:publicPart(me.pub),exchange:publicPart(await subtle.exportKey('jwk',pair.publicKey))});
      await save({...cfg,pending:{code,nonce,privateKey:pair.privateKey,until,auto:true}});
      return code;
    },
    async inspect(code,device){
      ownerOnly();
      const item=await readCode(code,'auto-request',handle);
      requireOk(item.id===device&&cfg.enabled&&decode(item.nonce).length===32,CHECK);
      const name=active(item.id);
      requireOk(name&&item.id!==id,'This device must first join the group and sync with the owner by peer sync.');
      return {...item,name};
    },
    async approve(code,device){
      const item=await service.inspect(code,device);
      devicesOK();
      const ctx=pairingContext(handle,id,item.id,item.nonce);
      const pair=await subtle.generateKey(ec,false,['deriveBits']);
      const wrap=await wrappingKey(pair.privateKey,item.exchange,ctx);
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const encrypted=await subtle.encrypt({name:'AES-GCM',iv,additionalData:utf.encode(ctx)},wrap,utf.encode(JSON.stringify(cfg.keys)));
      const reply=await signed(me,{kind:'auto-approval',group:handle,until:item.until,pub:publicPart(me.pub),nonce:item.nonce,to:item.id,exchange:publicPart(await subtle.exportKey('jwk',pair.publicKey)),iv:encode(iv),data:encode(encrypted)});
      await refreshMembers();
      requireOk(active(item.id)&&active(id),CHECK);
      devicesOK();
      const result=await rpc('devices/grant',{pub:item.pub,request:code,reply,epoch:cfg.keys.length});
      requireOk(result.device===item.id,CHECK);
      epochOK(cfg,result.epoch);
      const devices=cfg.devices.filter(d=>d.id!==item.id).concat({id:item.id,name:item.name});
      await save({...cfg,devices});
      return reply;
    },
    async accept(code,owner){
      const out=await readCode(code,'auto-approval',handle);
      requireOk(cfg.pending?.auto&&owner===out.id&&out.to===id&&out.nonce===cfg.pending.nonce&&active(out.id)&&(!cfg.owner||cfg.owner===out.id),'Approval does not match this device or request.');
      if(creator&&creator!==out.id&&!cfg.owner){
        requireOk(recoveredOwner(roster(),creator)===out.id&&handle===await route(out.id),refreshMessage);
      }
      const ctx=pairingContext(handle,out.id,id,out.nonce);
      const wrap=await wrappingKey(cfg.pending.privateKey,out.exchange,ctx);
      const keys=JSON.parse(text(await subtle.decrypt({name:'AES-GCM',iv:decode(out.iv),additionalData:utf.encode(ctx)},wrap,decode(out.data))));
      requireOk(Array.isArray(keys)&&keys.length&&keys.every(s=>typeof s==='string'&&decode(s).length===32)&&cfg.keys.every((s,i)=>keys[i]===s),CHECK);
      const page=await rpc('sync/pull',{limit:1});
      epochOK({keys},page.epoch);
      requireOk(page.items.length,'Wait for the owner’s first upload, then retry.');
      const first=await unseal(page.items[0],gid,await aes(keys[page.items[0].epoch-1]));
      requireOk(await valid(first),CHECK);
      await refreshMembers();
      await access();
      requireOk(active(out.id),CHECK);
      await save({owner:out.id,route:handle,keys,enabled:true,devices:[],managed:!!cfg.managed,groupOn:cfg.groupOn});
    },
    async revoke(device){
      ownerOnly();
      requireOk(cfg.devices.some(d=>d.id===device),'Unknown device.');
      if(!cfg.rotating)await save({...cfg,rotating:{device,key:randomKey()}});
      requireOk(cfg.rotating.device===device,CHECK);
      const out=await rpc('devices/revoke',{device});
      requireOk(out.epoch===cfg.keys.length+1 && out.device===device,CHECK);
      await save({...cfg,rotating:undefined,keys:cfg.keys.concat(cfg.rotating.key),devices:cfg.devices.filter(d=>d.id!==device)});
    },
    async sync(){
      if(!await followGroup())return {off:true};
      if((!cfg.owner||cfg.pending?.auto)&&!(await service.join()))return {waiting:true};
      requireOk(cfg.enabled && cfg.owner,'Cloud sync is off.');
      if(cfg.rotating)await service.revoke(cfg.rotating.device);
      await access();
      const local=await read(), byID=new Map(local.map(e=>[e.id,e])), remote=new Map();
      let after=0,through,more=true;
      // Compare the full manifest to rediscover missing local or remote events.
      while(more){
        const page=await rpc('sync/verify',{after,through,limit:256});
        if(cfg.owner!==id&&page.epoch>cfg.keys.length){
          if(!await service.join())return {waiting:true};
        }
        epochOK(cfg,page.epoch);
        through??=page.through;
        requireOk(page.through===through && (!page.more||page.next>after),CHECK);
        for(const item of page.items){
          const here=byID.get(item.id);
          if(here)requireOk(item.fingerprint===await fingerprint(here),CHECK);
          remote.set(item.id,item);
        }
        after=page.next; more=page.more;
      }
      const keys=await Promise.all(cfg.keys.map(aes));
      const missing=[...remote.values()].filter(e=>!byID.has(e.id));
      let added=0,sent=0;
      while(missing.length){
        const start=missing[0].seq;
        const page=await rpc('sync/pull',{after:start-1,through,limit:16});
        epochOK(cfg,page.epoch);
        requireOk(page.items[0]?.seq===start,CHECK);
        const incoming=[];
        for(const item of page.items){
          if(item.seq!==missing[0]?.seq)continue;
          const expected=missing.shift();
          requireOk(expected.id===item.id && expected.fingerprint===item.fingerprint && expected.epoch===item.epoch,CHECK);
          const e=await unseal(item,gid,keys[item.epoch-1]);
          requireOk(await valid(e),CHECK);
          incoming.push(e);
        }
        await access();
        const report={};
        added+=await merge(incoming,report);
        await refresh();
        requireOk(!report.rejected && !report.conflicts && report.matched?.length===incoming.length,CHECK);
      }
      let requests=[],issue='';
      if(cfg.owner===id){
        try{requests=await inbox()}catch(e){
          if(cfg.rotating||e.message===CHECK||e.message===REPAIR)throw e;
          issue='Device connections will retry on the next sync.';
        }
        while(keys.length<cfg.keys.length)keys.push(await aes(cfg.keys[keys.length]));
      }
      const pending=local.filter(e=>!remote.has(e.id)).sort((a,b)=>a.clock-b.clock||a.id.localeCompare(b.id));
      let batch=[],bytes=0;
      async function flush(){
        if(!batch.length)return;
        devicesOK();
        const result=await rpc('sync/push',{events:batch});
        epochOK(cfg,result.epoch);
        requireOk(result.receipts?.length===batch.length && batch.every((e,i)=>{
          const receipt=result.receipts[i];
          return receipt.id===e.id&&receipt.fingerprint===e.fingerprint&&['stored','duplicate'].includes(receipt.status);
        }),CHECK);
        sent+=result.receipts.filter(x=>x.status==='stored').length;
        batch=[];bytes=0;
      }
      for(const e of pending){
        requireOk(await valid(e),CHECK);
        const item=await seal(e,gid,keys.at(-1),keys.length);
        const size=utf.encode(JSON.stringify(item)).length+1;
        if(bytes+size>250000 || batch.length>=16)await flush();
        batch.push(item);bytes+=size;
      }
      await flush();
      await access();
      await save({...cfg,last:Date.now()});
      // Wait for a successful initial upload. Requests never supply roster membership.
      for(const {device,request} of requests){
        if(!active(device)||device===id)continue;
        try{await service.approve(request,device)}catch(e){
          issue=e.message?.startsWith('This group has reached')?e.message:'A device connection is waiting to retry.';
        }
      }
      return {added,sent, ...(issue?{issue}:{})};
    }
  };
  return service;
}
