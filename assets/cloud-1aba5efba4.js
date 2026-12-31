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
  requireOk(code.length<50000 && tag==='R1' && msg && sig && !tail.length,'Paste the entire Rally pairing code.');
  const data=JSON.parse(text(decode(msg)));
  requireOk(data.group===group && data.kind===kind && data.until>Date.now() && data.until<=Date.now()+86400000+120000,'Code expired or belongs to another group. Request a new code.');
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
const REPAIR='Ask the cloud owner for a new pairing code. Keep this device’s local data.';
const epochOK=(cfg,n)=>requireOk(Number.isSafeInteger(n)&&n===cfg.keys.length,REPAIR);
const fingerprint=item=>sha(canon(item));
export async function createSession({group,me,store,call,active,read,valid,merge,guard,refresh}){
  const gid=group.id, handle=await groupHandle(gid), id=me.id;
  requireOk(!group.demo&&!group.deleted&&await deviceId(me.pub)===id,'Open a real group with your active profile.');
  const creator=/^o([a-f0-9]{64})[a-f0-9]{32}$/.exec(gid)?.[1];
  const legacy=/^[a-z0-9]{32}$/.test(gid);
  const approval=legacy?await sha('Rally-Legacy-v1/'+handle+'/'+id):null;
  const key=storageKey(gid,id);
  let cfg=await store.load(key) || {enabled:false,keys:[],devices:[]};
  const save=async(next)=>{
    await store.save(key,next);
    cfg=next;
  };
  const access=async()=>{
    await guard();
    requireOk(active(id),'This device is no longer active in the group.');
  };
  const rpc=async(path,data)=>{
    await access();
    const request=await requestFor(origin,path,handle,me,data);
    const out=await call(request);
    if(!out.ok){
      const info=await out.json().catch(()=>({}));
      if(out.status===401)fail('Check this device’s date and time, then try again.');
      if(out.status===403)fail(path!=='groups'?'Cloud access is unavailable. Check device approval with the cloud owner.':
        legacy?'Check approval for this older group with the Rally administrator.':'Use the original creator device. If already connected, check with the cloud owner or Rally administrator.');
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
  const service={
    get info(){return {enabled:cfg.enabled,paired:!!cfg.owner,owner:cfg.owner===id,devices:cfg.devices,last:cfg.last,request:cfg.pending?.code}},
    approval,canEnroll:creator===id,
    async activate(){
      requireOk(!cfg.owner,'Already paired.');
      await access();
      // Save locally before the first request so a lost response can be retried with the same key.
      const first=cfg.firstKey||randomKey();
      if(!cfg.firstKey)await save({...cfg,firstKey:first});
      const data={pub:publicPart(me.pub)};
      if(creator===id||legacy){
        data.keyTag=await sha('Rally-FirstKey-v1/'+handle+'/'+first);
        if(legacy)data.legacy=gid;
        else data.suffix=gid.slice(-32);
      }
      const result=await rpc('groups',data);
      requireOk(result.owner===id && result.group===handle && result.epoch===1,'Existing cloud owner setup required.');
      const page=await rpc('sync/verify',{limit:1});
      requireOk(page.through===0 && page.epoch===1,'This group already has cloud history. Keep the original owner device and its keys.');
      const keys=[first];
      await save({owner:id,enabled:true,devices:[],keys});
    },
    async enable(enabled){
      requireOk(cfg.owner,'Set up this device first.');
      await save({...cfg,enabled});
    },
    async request(){
      requireOk(cfg.owner!==id,'Use a different device to request access.');
      await access();
      const pair=await subtle.generateKey(ec,false,['deriveBits']);
      const nonce=randomKey(), until=Date.now()+86400000;
      const code=await signed(me,{kind:'request',group:handle,until,nonce,pub:publicPart(me.pub),exchange:publicPart(await subtle.exportKey('jwk',pair.publicKey))});
      await save({...cfg,pending:{code,nonce,privateKey:pair.privateKey}});
      return code;
    },
    async inspect(code){
      ownerOnly();
      const item=await readCode(code,'request',handle);
      const name=active(item.id);
      requireOk(name&&item.id!==id,'This device must first join the group and sync with the owner by peer sync.');
      return {...item,name};
    },
    async approve(code){
      const item=await service.inspect(code);
      devicesOK();
      const ctx=pairingContext(handle,id,item.id,item.nonce);
      const pair=await subtle.generateKey(ec,false,['deriveBits']);
      const wrap=await wrappingKey(pair.privateKey,item.exchange,ctx);
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const encrypted=await subtle.encrypt({name:'AES-GCM',iv,additionalData:utf.encode(ctx)},wrap,utf.encode(JSON.stringify(cfg.keys)));
      const result=await rpc('devices/register',{pub:item.pub});
      requireOk(result.device===item.id,CHECK);
      epochOK(cfg,result.epoch);
      const devices=cfg.devices.filter(d=>d.id!==item.id).concat({id:item.id,name:item.name});
      await save({...cfg,devices});
      return signed(me,{kind:'approval',group:handle,until:item.until,pub:publicPart(me.pub),nonce:item.nonce,to:item.id,exchange:publicPart(await subtle.exportKey('jwk',pair.publicKey)),iv:encode(iv),data:encode(encrypted)});
    },
    async accept(code){
      const out=await readCode(code,'approval',handle);
      requireOk(cfg.pending && out.to===id && out.nonce===cfg.pending.nonce && active(out.id) && (!cfg.owner||cfg.owner===out.id),'Approval does not match this device or request.');
      const creator=/^o([0-9a-f]{64})[0-9a-f]{32}$/.exec(gid)?.[1];
      if(creator&&creator!==out.id && !cfg.owner)requireOk(!active(creator),'Check the group owner before accepting this approval.');
      const ctx=pairingContext(handle,out.id,id,out.nonce);
      const wrap=await wrappingKey(cfg.pending.privateKey,out.exchange,ctx);
      const keys=JSON.parse(text(await subtle.decrypt({name:'AES-GCM',iv:decode(out.iv),additionalData:utf.encode(ctx)},wrap,decode(out.data))));
      requireOk(Array.isArray(keys)&&keys.length&&keys.every(s=>typeof s==='string'&&decode(s).length===32)&&cfg.keys.every((s,i)=>keys[i]===s),CHECK);
      const page=await rpc('sync/pull',{limit:1});
      epochOK({keys},page.epoch);
      requireOk(page.items.length,'Wait for the owner’s first upload, then retry.');
      await unseal(page.items[0],gid,await aes(keys[page.items[0].epoch-1]));
      await save({owner:out.id,keys,enabled:true,devices:[]});
    },
    async revoke(device){
      ownerOnly();
      requireOk(cfg.devices.some(d=>d.id===device),'Unknown device.');
      const out=await rpc('devices/revoke',{device});
      requireOk(out.epoch===cfg.keys.length+1 && out.device===device,CHECK);
      await save({...cfg,keys:cfg.keys.concat(randomKey()),devices:cfg.devices.filter(d=>d.id!==device)});
    },
    async sync(){
      requireOk(cfg.enabled && cfg.owner,'Cloud sync is off.');
      await access();
      const local=await read(), byID=new Map(local.map(e=>[e.id,e])), remote=new Map();
      let after=0,through,more=true;
      // Compare the full manifest to rediscover missing local or remote events.
      while(more){
        const page=await rpc('sync/verify',{after,through,limit:256});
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
      return {added,sent};
    }
  };
  return service;
}
