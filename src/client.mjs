// Reference browser adapter for the next Rally release. Does not change local data.
const utf=new TextEncoder();
const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',utf.encode(s))),
  b=>b.toString(16).padStart(2,'0')).join('');
function encode(bytes) {
  const b=new Uint8Array(bytes);let raw='';
  for(let i=0;i<b.length;i+=8192)raw+=String.fromCharCode(...b.subarray(i,i+8192));
  return btoa(raw).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
const decode=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0));
const canon=v=>v===null||typeof v!=='object'?JSON.stringify(v):
 Array.isArray(v)?'['+v.map(canon).join(',')+']':
 '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';
export const groupHandle=groupId=>sha('Rally-Sync-v1/group/'+groupId);
export const publicPart=({crv,kty,x,y})=>({crv,kty,x,y});
export const deviceId=pub=>sha(canon(publicPart(pub)));
export const newEpochKey=()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);
const aad=(group,{id,fingerprint,epoch})=>utf.encode(JSON.stringify(['Rally-Sync-v1',group,id,fingerprint,epoch]));
async function checkEvent(event,localGroup){
  if(event.v!==1||event.group!==localGroup||!event.pub||event.pub.d!==undefined||
    event.actor!==await deviceId(event.pub))throw Error('event_identity');
  const {v,group,id,clock,actor,type,payload,pub}=event;
  const key=await crypto.subtle.importKey('jwk',publicPart(pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,decode(event.signature),
      utf.encode(canon({v,group,id,clock,actor,type,payload,pub}))))throw Error('event_signature');
}
export async function seal(event,localGroup,key,epoch) {
  await checkEvent(event,localGroup);
  const text=canon(event),group=await groupHandle(localGroup);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const meta={id:event.id,epoch,fingerprint:await sha(text)};
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(group,meta)},key,utf.encode(text));
  if(cipher.byteLength>131072)throw Error('event_too_large');
  return {...meta,iv:encode(iv),ciphertext:encode(cipher)};
}
export async function unseal(item,localGroup,key){
  const group=await groupHandle(localGroup);
  const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(item.iv),additionalData:aad(group,item)},key,decode(item.ciphertext));
  const text=new TextDecoder('utf-8',{fatal:true}).decode(clear);
  const event=JSON.parse(text);
  if(item.id!==event.id||await sha(text)!==item.fingerprint)throw Error('event_fingerprint');
  await checkEvent(event,localGroup);
  return event; // Apply Rally's existing validation, authorization and merge before acknowledging.
}
export async function requestFor(origin,route,group,identity,data={},ts=Math.floor(Date.now()/1000)){
  if(!/^https:\/\//.test(origin)&&!/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin))throw Error('https_required');
  const url=new URL('/v1/'+route,origin);
  if(url.origin!==origin)throw Error('use_origin_only');
  const body=JSON.stringify({group,device:identity.id,ts,nonce:encode(crypto.getRandomValues(new Uint8Array(16))),data});
  const key=await crypto.subtle.importKey('jwk',identity.priv,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,
    utf.encode(['Rally-Sync-v1','POST',origin,url.pathname,body].join('\n')));
  return new Request(url,{method:'POST',redirect:'error',credentials:'omit',body,
    headers:{'Content-Type':'application/json','X-Rally-Signature':encode(sig)}});
}
export async function call(origin,route,group,identity,data={}){
  const req=await requestFor(origin,route,group,identity,data);
  const res=await fetch(req,{signal:AbortSignal.timeout(12000)});
  const result=await res.json();
  if(!res.ok)throw Object.assign(Error(result.error),{status:res.status});
  return result;
}
