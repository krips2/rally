// Rally highlights v1.20.0. No network service: media rides the existing group WebRTC room.
import {FULL_REGION,BALL_COLORS,normalizeRegion,validBallColor,AFTER_MS,CameraVision,assessAudio} from './rally-vision-0a37528ec8.js';
import * as RallyGuard from './rally-guard-05c67ddbee.js';
export const DEFAULT_RULES = Object.freeze({ minimum:12, legendary:21 });
export const CLIP_LIMIT = 10;
export const MAX_BYTES = 96*1024*1024;
const CHUNK = 192*1024;
const SYNC_KEY = 'rally-video-auto-sync-v1';
const AUDIO_KEY = 'rally-audio-detector-v1';
const idOk = x => typeof x==='string' && /^[a-zA-Z0-9_-]{4,128}$/.test(x);
const integer = (x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
const textOk=(x,max)=>typeof x==='string'&&x.length>0&&x.length<=max;
export const validRules=p=>!!p&&integer(p.minimum,2,999)&&integer(p.legendary,p.minimum+1,1000);
export function validClip(p){
  return !!p&&idOk(p.id)&&idOk(p.session)&&idOk(p.match)&&integer(p.hits,2,10000)&&validRules(p.rules)&&p.hits>=p.rules.minimum&&p.permanent===(p.hits>=p.rules.legendary)&&integer(p.bytes,1,MAX_BYTES)&&typeof p.hash==='string'&&/^[a-f0-9]{64}$/.test(p.hash)&&typeof p.mime==='string'&&/^video\/(mp4|webm)(;[^\r\n]{1,120})?$/i.test(p.mime)&&integer(p.duration,1,1800000)&&Number.isSafeInteger(p.at)&&p.at>0&&p.at<8640000000000000&&textOk(p.sessionName,80)&&integer(p.round,1,60)&&Array.isArray(p.teams)&&[2,4].includes(p.teams.length)&&p.teams.every(x=>textOk(x,80));
}
export const compareClips=(a,b)=>b.hits-a.hits||b.at-a.at||a.id.localeCompare(b.id);
export function retained(data){
  if (!data||data.deleted) return [];
  const list=(data.rallyClips||[]).slice().sort(compareClips);
  return [...list.filter(c=>c.permanent),...list.filter(c=>!c.permanent).slice(0,CLIP_LIMIT)];
}
export const autoSync=()=>{try{return localStorage.getItem(SYNC_KEY)!=='off'}catch{return true}};
export function setAutoSync(value){localStorage.setItem(SYNC_KEY,value?'on':'off');emit('settings')}
function defaultAudio(){return {sensitivity:3,gap:3,visualAssist:true,ballColor:'yellow-green',region:{...FULL_REGION}}}
function audioSettings(){try{const p=JSON.parse(localStorage.getItem(AUDIO_KEY));return {sensitivity:integer(p?.sensitivity,1,5)?p.sensitivity:3,gap:integer(p?.gap,2,6)?p.gap:3,visualAssist:p?.visualAssist!==false,ballColor:validBallColor(p?.ballColor)?p.ballColor:'yellow-green',region:normalizeRegion(p?.region)}}catch{return defaultAudio()}}
function saveAudio(p){localStorage.setItem(AUDIO_KEY,JSON.stringify(p))}
const subs=new Set();
export function subscribe(fn){subs.add(fn);return()=>subs.delete(fn)}
function emit(group){for(const fn of subs)try{fn(group)}catch{}}
const statusMap=new Map();
export const mediaStatus=g=>statusMap.get(g)||'';
function status(g,msg){statusMap.set(g,msg);emit(g)}
let dbPromise;
function database(){
  if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
    const req=indexedDB.open('rally-highlight-media-v1',1);
    req.onupgradeneeded=()=>{const s=req.result.createObjectStore('clips',{keyPath:'key'});s.createIndex('group','group')};
    req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();dbPromise=null};resolve(db)};
    req.onerror=()=>{dbPromise=null;reject(req.error)};
  });
  return dbPromise;
}
async function tx(mode,run){const db=await database();return new Promise((resolve,reject)=>{const t=db.transaction('clips',mode),s=t.objectStore('clips');let result;try{const req=run(s);if(req)req.onsuccess=()=>result=req.result}catch(e){t.abort();reject(e)}t.oncomplete=()=>resolve(result);t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error||new Error('Video storage operation cancelled'))})}
const key=(g,id)=>g+'|'+id;
export const getMedia=(g,id)=>tx('readonly',s=>s.get(key(g,id)));
const badMedia=new Set(),badKey=k=>'rally-damaged-clip-v1:'+k;
function damaged(k){try{return badMedia.has(k)||localStorage.getItem(badKey(k))==='1'}catch{return badMedia.has(k)}}
function flagMedia(k,bad){if(bad)badMedia.add(k);else badMedia.delete(k);try{bad?localStorage.setItem(badKey(k),'1'):localStorage.removeItem(badKey(k))}catch{}}
async function rawMedia(g){return await tx('readonly',s=>s.index('group').getAllKeys(g))||[]}
export async function listMedia(g){return (await rawMedia(g)).filter(k=>!damaged(k))}
export async function putMedia(g,c,blob){
 const k=key(g,c.id);
 try{
  await tx('readwrite',s=>s.put({key:k,group:g,id:c.id,blob,hash:c.hash,meta:c}));
  const saved=await getMedia(g,c.id);if(!same(c,saved)){flagMedia(k,true);throw Error('Video could not be verified after saving.')}
  flagMedia(k,false);RallyGuard.log(g,'video-stored',{clip:c.id,bytes:blob.size});emit(g);
 }catch(e){RallyGuard.log(g,'video-storage-failed',{clip:c.id,code:e?.name},'error');throw e}
}
export async function removeMedia(g,id){await tx('readwrite',s=>s.delete(key(g,id)));flagMedia(key(g,id),false);emit(g)}
export async function clearGroupMedia(g){const keys=await rawMedia(g);await tx('readwrite',s=>{for(const k of keys)s.delete(k)});keys.forEach(k=>flagMedia(k,false));emit(g)}
export async function verifyMedia(g,data){
 let verified=0,missing=0,corrupt=0;
 for(const c of retained(data)){
  const stored=await getMedia(g,c.id),k=key(g,c.id);
  if(!stored){missing++;continue}
  if(!same(c,stored)||await sha256(stored.blob)!==c.hash){corrupt++;flagMedia(k,true);RallyGuard.log(g,'video-checksum-mismatch',{clip:c.id},'error')}
  else {verified++;flagMedia(k,false)}
 }
 RallyGuard.log(g,'videos-checked',{verified,missing,corrupt},corrupt?'warn':'info');emit(g);return {verified,missing,corrupt}
}
async function pendingClips(g,data){
 const rows=await tx('readonly',s=>s.index('group').getAll(g))||[],known=new Set((data.rallyClips||[]).map(c=>c.id));
 return rows.filter(r=>!known.has(r.id)&&validClip(r.meta)&&same(r.meta,r)&&!damaged(r.key)).map(r=>r.meta).sort(compareClips)
}
// Only delete bytes for known, valid, non-legendary clips that have fallen out of the group top ten.
export async function pruneMedia(g,data){
  if(data.deleted)return;
  const keep=new Set(retained(data).map(c=>key(g,c.id)));
  const discard=new Set((data.rallyClips||[]).filter(c=>!c.permanent&&!keep.has(key(g,c.id))).map(c=>key(g,c.id)));
  const keys=(await rawMedia(g)).filter(k=>discard.has(k));
  if(keys.length){await tx('readwrite',s=>{for(const k of keys)s.delete(k)});keys.forEach(k=>flagMedia(k,false));RallyGuard.log(g,'video-retention-prune',{count:keys.length});emit(g)}
}
export const sha256=async blob=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
const randomId=()=>crypto.randomUUID().replaceAll('-','');
function enc(bytes){let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s)}
function dec(s){return Uint8Array.from(atob(s),c=>c.charCodeAt(0))}
const same=(meta,stored)=>stored?.hash===meta.hash&&stored.blob?.size===meta.bytes;

export function attachMediaSync({room,group,state,localSigner,peerSigner,peers}){
  const inv=room.makeAction('clip-inv-v1'),req=room.makeAction('clip-req-v1'),part=room.makeAction('clip-part-v1');
  let closed=false,busy=false,sending=false,pending=null,lastOffers=new Map(),pulseAgain=false;
  const failed=new Map();
  const active=(d,signer)=>!!signer&&!!d.activeDevices?.[signer]&&!d.deleted;
  const checked=async peer=>{
    if(closed||!autoSync())return null;
    const d=await state();return !closed&&autoSync()&&active(d,await localSigner())&&(!peer||active(d,peerSigner(peer)))?d:null;
  };
  const clearPending=(msg)=>{if(pending){clearTimeout(pending.timer);pending=null}if(msg)status(group,msg)};
  function arm(p){clearTimeout(p.timer);p.timer=setTimeout(()=>{if(pending===p){failed.set(p.peer+'|'+p.id,Date.now()+30000);RallyGuard.log(group,'video-transfer-timeout',{clip:p.id,peer:p.peer},'warn');clearPending('Video sync interrupted. Will retry.');pulse()}},45000)}
  async function choose(d){
    if(pending||closed||!autoSync())return;
    const have=new Set(await listMedia(group));
    if(pending||closed||!autoSync())return;
    for(const c of retained(d)){
      if(have.has(key(group,c.id)))continue;
      for(const [peer,offer] of lastOffers){
        if(!active(d,peerSigner(peer))||Date.now()-offer.at>60000||!offer.ids.has(c.id)||(failed.get(peer+'|'+c.id)||0)>Date.now())continue;
        const p={id:c.id,peer,nonce:randomId(),meta:c,parts:[],size:0,next:0,timer:null};
        pending=p;arm(p);status(group,'Receiving '+c.hits+'-hit rally…');
        try{await req.send({id:p.id,nonce:p.nonce},{target:peer})}catch{if(pending===p){failed.set(peer+'|'+c.id,Date.now()+30000);RallyGuard.log(group,'video-request-failed',{clip:p.id,peer:p.peer},'warn');clearPending('Video transfer will retry.')}}return;
      }
    }
  }
  async function pulse(){
    if(closed)return;
    if(busy){pulseAgain=true;return}busy=true;
    try{
      if(!autoSync()){clearPending();return}
      const d=await checked();if(!d){clearPending();return}
      const keep=retained(d);await pruneMedia(group,d);
      if(pending&&!keep.some(c=>c.id===pending.id&&c.hash===pending.meta.hash))clearPending();
      const live=new Set(peers());for(const peer of lastOffers.keys())if(!live.has(peer))lastOffers.delete(peer);
      if(pending&&!live.has(pending.peer))clearPending('Peer disconnected. Will retry.');
      const have=new Set(await listMedia(group));
      const ids=keep.filter(c=>have.has(key(group,c.id))).map(c=>c.id).slice(0,100000);
      await Promise.allSettled([...live].filter(peer=>active(d,peerSigner(peer))).map(peer=>inv.send({ids},{target:peer})));
      await choose(d);
    }catch(e){if(!closed)status(group,'Video sync unavailable: '+(e.message||'local storage error'))}
    finally{busy=false;if(pulseAgain&&!closed){pulseAgain=false;queueMicrotask(pulse)}}
  }
  const unsubs=[
    inv.onMessage(async(m,{peerId})=>{try{
      const d=await checked(peerId);if(!d||!Array.isArray(m?.ids)||m.ids.length>100000)return;
      lastOffers.set(peerId,{ids:new Set(m.ids.filter(idOk)),at:Date.now()});
      await choose(d);
    }catch{}}),
    req.onMessage(async(m,{peerId})=>{
      if(sending||!idOk(m?.id)||!idOk(m?.nonce))return;
      // Set before awaiting to prevent overlapping senders.
      sending=true;
      try{
        const d=await checked(peerId),c=d&&retained(d).find(x=>x.id===m.id);if(!c)return;
        const stored=await getMedia(group,c.id);if(!same(c,stored))return;
        for(let offset=0,index=0;offset<c.bytes;offset+=CHUNK,index++){
          if(closed||!autoSync())return;
          if(index%8===0){const latest=await checked(peerId);if(!latest||!retained(latest).some(x=>x.id===c.id&&x.hash===c.hash))return}
          const bytes=new Uint8Array(await stored.blob.slice(offset,offset+CHUNK).arrayBuffer());
          await part.send({id:c.id,nonce:m.nonce,index,data:enc(bytes)},{target:peerId});
        }
      }catch{}finally{sending=false}
    }),
    part.onMessage(async(m,{peerId})=>{
      const p=pending;if(!p||closed||!autoSync()||p.peer!==peerId||m?.nonce!==p.nonce||m?.id!==p.id)return;
      // Ordered WebRTC actions; update index synchronously before asynchronous work.
      if(m.index!==p.next||typeof m.data!=='string'||m.data.length>Math.ceil(CHUNK/3)*4){clearPending('Invalid video transfer. Will retry.');return}
      try{
        const bytes=dec(m.data),expected=Math.min(CHUNK,p.meta.bytes-p.size);
        if(bytes.length!==expected||expected<=0)throw Error('Incorrect clip length');
        p.parts.push(bytes);p.size+=bytes.length;p.next++;arm(p);
        if(p.size===p.meta.bytes){
          clearTimeout(p.timer);
          const blob=new Blob(p.parts,{type:p.meta.mime});p.parts=[];
          if(await sha256(blob)!==p.meta.hash){RallyGuard.log(group,'video-transfer-checksum-mismatch',{clip:p.id,peer:peerId},'error');throw Error('Video verification failed')}
          const d=await checked(peerId);
          if(pending!==p||!d||!autoSync()||!retained(d).some(c=>c.id===p.id&&c.hash===p.meta.hash))return;
          await putMedia(group,p.meta,blob);RallyGuard.log(group,'video-transfer-verified',{clip:p.id,peer:peerId,bytes:blob.size});if(pending===p)clearPending('Video clip synced');pulse();
        }
      }catch(e){if(pending===p){failed.set(peerId+'|'+p.id,Date.now()+30000);clearPending(e.message||'Video transfer failed')}}
      finally{if(pending===p&&p.size===p.meta.bytes)clearPending()}
    }),
    subscribe(g=>{if(g==='settings'){if(!autoSync())clearPending();else pulse()}})
  ];
  return {pulse,close(){closed=true;clearPending();unsubs.forEach(f=>{try{f()}catch{}})}};
}

// Simple, on-device transient detector. It detects sharp, broadband impulses rather
// than recognizing pickleball with a trained model; the controls allow calibration.
export class HitDetector{
  constructor(sensitivity=3){this.sensitivity=sensitivity;this.floor=.006;this.prev=.001;this.last=-Infinity}
  sample(rms,highRatio,now){
    const threshold=[.105,.075,.052,.034,.021][this.sensitivity-1];
    const isHit=now-this.last>=230&&rms>threshold&&rms>this.floor*3.0&&rms>this.prev*1.35&&highRatio>.16;
    this.floor=this.floor*.985+Math.min(rms,this.floor*1.6+.005)*.015;this.prev=rms;
    if(isHit)this.last=now;
    return isHit;
  }
}
function mimeType(){return ['video/mp4;codecs=avc1.42001E,mp4a.40.2','video/mp4','video/webm;codecs=vp8,opus','video/webm'].find(m=>MediaRecorder.isTypeSupported(m))||''}
function makeSegment(stream){
  const mime=mimeType(),opts={videoBitsPerSecond:1600000,audioBitsPerSecond:64000};if(mime)opts.mimeType=mime;
  const recorder=new MediaRecorder(stream,opts),chunks=[];let size=0,resolve,reject,stopping=false,over=false;
  const done=new Promise((r,j)=>{resolve=r;reject=j});done.catch(()=>{});
  recorder.ondataavailable=e=>{if(e.data.size){size+=e.data.size;if(size<=MAX_BYTES)chunks.push(e.data);else{over=true;if(recorder.state!=='inactive')recorder.stop()}}};
  recorder.onerror=e=>reject(e.error||Error('Media recorder failed'));
  recorder.onstop=()=>over?reject(Error('Rally video exceeded the device clip size limit.')):resolve(new Blob(chunks,{type:recorder.mimeType||mime||chunks[0]?.type||'video/webm'}));
  recorder.start(1000);
  return {recorder,started:performance.now(),at:Date.now(),done,stop(){if(!stopping){stopping=true;if(recorder.state!=='inactive')recorder.stop()}return done}};
}

export function createRecorder({rules,settings,onStream,onCount,onStatus,onSaved,onError,onStopped=()=>{},save,getVideo=()=>null,onVision=()=>{}}){
  let stream,ctx,source,analyser,frame,segments=[],active=null,ended=false,ready=false,ending=null,wake,trackListeners=[],queue=Promise.resolve(),saved=0;
  const detector=new HitDetector(settings.sensitivity),gap=settings.gap*1000;
  let lastIdleRotation=0;
  let visualEnabled=settings.visualAssist!==false,visualFrames=[],pendingAudio=[],lastVisionAt=-Infinity,lastReport='';
  const vision=new CameraVision({region:settings.region,color:settings.ballColor});
  const counts={supported:0,ball:0,ignored:0,fallback:0};
  function report(now=performance.now()){
    const latest=visualFrames[visualFrames.length-1];
    const status=!visualEnabled?'Audio only':vision.failed?'Video unavailable · audio fallback':!latest||now-lastVisionAt>550?'Waiting for camera · audio fallback':latest.reliable?'Watching the selected court':latest.reason+' · audio fallback';
    const info={enabled:visualEnabled,status,...counts},signature=JSON.stringify(info);
    if(signature!==lastReport){lastReport=signature;onVision(info)}
  }
  function pollVision(now){
    if(!visualEnabled)return;
    const sample=vision.sample(getVideo(),now);
    if(sample){visualFrames.push(sample);lastVisionAt=now}
    visualFrames=visualFrames.filter(f=>now-f.at<1100);
    report(now);
  }
  function flushAudio(now=performance.now(),force=false){
    while(pendingAudio.length&&(force||now-pendingAudio[0]>=AFTER_MS)){
      const at=pendingAudio.shift(),result=assessAudio(at,visualFrames,visualEnabled);
      if(result.kind==='ball'||result.kind==='motion'){counts.supported++;if(result.kind==='ball')counts.ball++}
      else if(result.kind==='ignored')counts.ignored++;
      else if(result.kind==='fallback')counts.fallback++;
      if(result.accept)hit(at);
    }
    report(now);
  }
  function resetVision(){vision.reset();visualFrames=[];lastVisionAt=-Infinity;report()}
  function setVisualEnabled(next){if(visualEnabled===!!next)return;flushAudio(performance.now(),true);visualEnabled=!!next;resetVision()}
  function setRegion(next){flushAudio(performance.now(),true);vision.setRegion(next);visualFrames=[];lastVisionAt=-Infinity;report()}
  const stopSegment=s=>s.stop().catch(()=>{});
  const release=()=>{cancelAnimationFrame(frame);document.removeEventListener('visibilitychange',hidden);for(const [t,h] of trackListeners)t.removeEventListener('ended',h);trackListeners=[];stream?.getTracks().forEach(t=>t.stop());source?.disconnect();ctx?.close().catch(()=>{});wake?.release().catch(()=>{});onStream(null)};
  function startIdle(){
    if(ended)return;
    const s=makeSegment(stream);segments.push(s);lastIdleRotation=performance.now();
  }
  function qualify(candidate){
    if(!candidate)return;
    const hits=candidate.hits,elapsed=Math.max(1,Math.round(performance.now()-candidate.segment.started)),at=candidate.at;
    // Stop returns a self-contained recording (not an arbitrary slice of container bytes).
    const done=candidate.segment.stop();if(hits<rules.minimum){done.catch(()=>{});onStatus(hits+' hits · not retained');return;}
    onStatus('Saving '+hits+'-hit rally…');
    queue=queue.then(async()=>{try{
      const blob=await done;if(!blob.size||blob.size>MAX_BYTES)throw Error('Clip exceeds the available recording limit.');
      const kept=await save({blob,hits,at,duration:elapsed,rules:{...rules}});
      if(kept!==false){saved++;onSaved(saved);onStatus(hits>=rules.legendary?'Legendary rally saved':hits+'-hit highlight saved')}
      else onStatus(hits+' hits · below current top 10');
    }catch(e){onError(e.message||'Could not save rally video.')}})
  }
  function finishRally(){
    if(!active)return;
    const c=active;active=null;
    segments=segments.filter(s=>s!==c.segment);
    qualify(c);onCount(0);
    if(!ended)try{if(!segments.length)startIdle()}catch(e){onError(e.message);stop()}
  }
  function hit(now=performance.now()){
    if(ended||!ready)return;
    if(!active){
      if(!segments.length){try{startIdle()}catch(e){onError(e.message);stop();return}}
      // Keep the older overlapping segment, which contains the serve and pre-roll.
      const chosen=segments.shift();for(const s of segments)stopSegment(s);segments=[chosen];
      active={segment:chosen,hits:0,last:now,at:Date.now()};
    }
    active.hits++;active.last=Math.max(active.last,now);onCount(active.hits);
  }
  const hidden=()=>{if(ready&&document.visibilityState!=='visible'){onStatus('Recording stopped because Rally was backgrounded.');stop()}};
  function loop(now){
    if(ended)return;
    try{
      pollVision(now);
      analyser.getFloatTimeDomainData(samples);
      let energy=0,diff=0;
      for(let n=1;n<samples.length;n++){energy+=samples[n]*samples[n];diff+=(samples[n]-samples[n-1])**2}
      const rms=Math.sqrt(energy/(samples.length-1)),ratio=diff/(2*energy+1e-9);
      if(detector.sample(rms,ratio,now)){if(visualEnabled)pendingAudio.push(now);else hit(now)}
      flushAudio(now);
      if(active&&!pendingAudio.length&&now-active.last>=gap)finishRally();
      if(!active&&!pendingAudio.length){
        if(segments.length===2&&now-segments[1].started>=1200)stopSegment(segments.shift());
        if(segments.length===1&&now-lastIdleRotation>=4000)startIdle();
      }
      frame=requestAnimationFrame(loop);
    }catch(e){onError(e.message||'Recording interrupted.');stop()}
  }
  const samples=new Float32Array(1024);
  async function start(){
    try{
      if(!navigator.mediaDevices?.getUserMedia||!globalThis.MediaRecorder||!(globalThis.AudioContext||globalThis.webkitAudioContext))throw Error('Camera, microphone and recording need a supported browser on HTTPS.');
      // Resume in the initiating tap; browser permission prompts may outlive activation.
      ctx=new (globalThis.AudioContext||globalThis.webkitAudioContext)();await ctx.resume();
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:30}},audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
      if(ended){release();return false}
      if(!stream.getAudioTracks().length||!stream.getVideoTracks().length)throw Error('Both camera and microphone are required.');
      for(const t of stream.getTracks()){const f=()=>{onError('Camera or microphone disconnected. Recording stopped.');stop()};t.addEventListener('ended',f);trackListeners.push([t,f])}
      source=ctx.createMediaStreamSource(stream);analyser=ctx.createAnalyser();analyser.fftSize=1024;source.connect(analyser);
      await ctx.resume();if(ended){release();return false}
      onStream(stream);startIdle();ready=true;
      document.addEventListener('visibilitychange',hidden);
      if(navigator.wakeLock?.request)navigator.wakeLock.request('screen').then(w=>{if(ended)w.release().catch(()=>{});else wake=w}).catch(()=>{});
      try{navigator.storage?.persist?.().catch(()=>{})}catch{}
      onStatus(visualEnabled?'Listening for paddle hits with visual assistance…':'Listening for paddle hits…');report();frame=requestAnimationFrame(loop);return true;
    }catch(e){ended=true;release();throw e}
  }
  function stop(){
    if(ending)return ending;
    if(ready)flushAudio(performance.now(),true);
    ended=true;ready=false;cancelAnimationFrame(frame);
    if(active)finishRally();
    for(const s of segments)stopSegment(s);segments=[];
    release();ending=queue.then(()=>{onStopped(saved);return saved});
    return ending;
  }
  return {start,stop,hit,minus(){if(active&&active.hits>0){active.hits--;onCount(active.hits)}},finishRally(){flushAudio(performance.now(),true);finishRally()},setVisualEnabled,setRegion,isEnded:()=>ended};
}

export function createHighlightUI(React){
  const h=React.createElement,{useState,useEffect,useRef}=React;
  const button=(text,fn,kind='secondary',disabled=false)=>h('button',{type:'button',className:'btn '+kind,onClick:fn,disabled},text);
  function useMedia(group){
    const [keys,setKeys]=useState(new Set()),[error,setError]=useState(''),[sync,setSync]=useState(autoSync),[statusText,setStatus]=useState(mediaStatus(group));
    useEffect(()=>{let active=true;const refresh=()=>{listMedia(group).then(k=>{if(active){setKeys(new Set(k));setError('')}}).catch(e=>{if(active)setError(e.message||'Cannot open video storage')});setSync(autoSync());setStatus(mediaStatus(group))};refresh();const unsub=subscribe(g=>{if(g===group||g==='settings')refresh()});return()=>{active=false;unsub()}},[group]);
    return {keys,error,sync,statusText};
  }
  function Settings({rules,onSave,onClose,group}){
    const [min,setMin]=useState(String(rules.minimum)),[legend,setLegend]=useState(String(rules.legendary)),[prefs,setPrefs]=useState(audioSettings),[sync,setSync]=useState(autoSync),[error,setError]=useState(''),[saving,setSaving]=useState(false);
    const next={minimum:Number(min),legendary:Number(legend)};
    async function submit(e){e.preventDefault();setError('');setSaving(true);try{if(!validRules(next))throw Error('Legendary hits must be greater than the minimum highlight hits.');if(next.minimum!==rules.minimum||next.legendary!==rules.legendary)await onSave(next);saveAudio(prefs);setAutoSync(sync);onClose()}catch(e){setError(e.message||'Could not save settings');setSaving(false)}}
    return h('form',{className:'form-stack',onSubmit:submit},
      h('p',{className:'muted'},'Any active group member can change the shared highlight thresholds. They apply to new recordings; already legendary videos never lose that status.'),
      h('label',null,'Keep rallies with at least this many hits',h('input',{type:'number',min:2,max:999,required:true,value:min,onChange:e=>setMin(e.target.value)})),
      h('label',null,'Legendary rally: at least this many hits',h('input',{type:'number',min:3,max:1000,required:true,value:legend,onChange:e=>setLegend(e.target.value)})),
      h('p',{className:'tiny'},'The group keeps its 10 highest-hit non-legendary rallies; the most recent wins a tie. Legendary videos are unlimited.'),
      h('div',{className:'settings-section'},h('h3',null,'This device'),h('label',{className:'recovery-check hl-check'},h('input',{type:'checkbox',checked:sync,onChange:e=>setSync(e.target.checked)}),' Automatically sync highlight videos'),h('p',{className:'tiny'},'On by default. Videos transfer between authenticated online group devices, using the existing WebRTC connection. Turning this off stops both upload and download; scores and highlight metadata still sync. Large videos may use mobile data.')),
      h('label',null,'Microphone sensitivity',h('select',{value:prefs.sensitivity,onChange:e=>setPrefs(p=>({...p,sensitivity:Number(e.target.value)}))},[1,2,3,4,5].map(n=>h('option',{key:n,value:n},['Lowest','Low','Normal','High','Highest'][n-1])))),
      h('label',null,'End rally after silence',h('select',{value:prefs.gap,onChange:e=>setPrefs(p=>({...p,gap:Number(e.target.value)}))},[2,3,4,5,6].map(n=>h('option',{key:n,value:n},n+' seconds')))),
      h('label',null,'Rally detection',h('select',{value:prefs.visualAssist?'visual':'audio',onChange:e=>setPrefs(p=>({...p,visualAssist:e.target.value==='visual'}))},h('option',{value:'visual'},'Audio + video (recommended)'),h('option',{value:'audio'},'Audio only'))),
      prefs.visualAssist&&h('label',null,'Ball colour',h('select',{value:prefs.ballColor,onChange:e=>setPrefs(p=>({...p,ballColor:e.target.value}))},Object.entries(BALL_COLORS).map(([value,name])=>h('option',{key:value,value},name)))),
      h('p',{className:'tiny'},'Video checks for movement in your chosen court and small moving ball-colour candidates near detected sounds. If video is unreliable, Rally uses audio alone. All analysis is local, and counts are experimental.'),
      h('p',{className:'tiny'},'You can select the court area or switch back to audio only during a recording. These detector settings apply only to this device.'),
      error&&h('div',{className:'error-banner',role:'alert'},error),
      h('div',{className:'two-buttons'},button('Restore defaults',()=>{setMin('12');setLegend('21');setPrefs(defaultAudio());setSync(true)}),h('button',{className:'btn primary',type:'submit',disabled:saving||!validRules(next)},saving?'Saving…':'Save settings')))
  }
  // The overlay follows the actual video image, including portrait/landscape
  // letterboxing. Selection is a crop for analysis only, not for the saved clip.
  function CourtPreview({stream,video,region,enabled,onRegion}){
    const [selecting,setSelecting]=useState(false),[draft,setDraft]=useState(null),[geometry,setGeometry]=useState(null);
    const anchor=useRef(null);
    function measure(){
      const v=video.current;if(!v?.videoWidth||!v?.videoHeight)return;
      const scale=Math.min(v.clientWidth/v.videoWidth,v.clientHeight/v.videoHeight);
      if(!scale)return;
      const width=v.videoWidth*scale,height=v.videoHeight*scale;
      setGeometry({left:(v.clientWidth-width)/2,top:(v.clientHeight-height)/2,width,height});
    }
    useEffect(()=>{
      const v=video.current;if(!v)return;
      v.srcObject=stream;v.play().catch(()=>{});
      const observer=typeof ResizeObserver==='function'?new ResizeObserver(measure):null;
      observer?.observe(v);window.addEventListener('resize',measure);
      v.addEventListener('loadedmetadata',measure);v.addEventListener('resize',measure);
      measure();
      return()=>{observer?.disconnect();window.removeEventListener('resize',measure);v.removeEventListener('loadedmetadata',measure);v.removeEventListener('resize',measure);v.srcObject=null};
    },[stream]);
    useEffect(()=>{if(!enabled){setSelecting(false);setDraft(null);anchor.current=null}},[enabled]);
    function point(e){
      if(!geometry||!video.current)return null;
      const r=video.current.getBoundingClientRect(),clamp=v=>Math.max(0,Math.min(1,v));
      return {x:clamp((e.clientX-r.left-geometry.left)/geometry.width),y:clamp((e.clientY-r.top-geometry.top)/geometry.height)};
    }
    function rect(a,b){return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)}}
    function down(e){
      if(!selecting||anchor.current)return;const p=point(e);if(!p)return;
      e.preventDefault();anchor.current={point:p,id:e.pointerId};e.currentTarget.setPointerCapture?.(e.pointerId);setDraft(rect(p,p));
    }
    function move(e){if(anchor.current?.id!==e.pointerId)return;const p=point(e);if(p)setDraft(rect(anchor.current.point,p))}
    function up(e){
      if(anchor.current?.id!==e.pointerId)return;const p=point(e),a=anchor.current.point;anchor.current=null;setDraft(null);
      if(!p)return;const r=rect(a,p);if(r.width>=.18&&r.height>=.18){onRegion(normalizeRegion(r));setSelecting(false)}
    }
    function cancel(){anchor.current=null;setDraft(null)}
    const box=draft||region;
    return h('div',{className:'hl-court-controls'},
      h('div',{className:'hl-court-preview'+(enabled&&selecting?' hl-selecting':''),onPointerDown:down,onPointerMove:move,onPointerUp:up,onPointerCancel:cancel},
        h('video',{ref:video,autoPlay:true,playsInline:true,muted:true,className:'hl-preview','aria-label':'Live camera preview'}),
        enabled&&geometry&&h('div',{className:'hl-court-overlay','aria-hidden':true,style:{left:geometry.left+box.x*geometry.width,top:geometry.top+box.y*geometry.height,width:box.width*geometry.width,height:box.height*geometry.height}})),
      enabled&&h(React.Fragment,null,
        h('div',{className:'two-buttons'},button(selecting?'Cancel selection':'Select court area',()=>{setSelecting(!selecting);cancel()},'secondary',!geometry),button('Use full frame',()=>{onRegion({...FULL_REGION});setSelecting(false);cancel()})),
        h('p',{className:'tiny'},selecting?'Drag a rectangle around the entire playing area. Use a large area covering all four players.':'Only the outlined area is analysed. Your saved video still shows the full frame.')));
  }
  function Recording({group,session,match,rules,players,onSave,onClose}){
    const [phase,setPhase]=useState('idle'),[count,setCount]=useState(0),[saved,setSaved]=useState(0),[message,setMessage]=useState(''),[error,setError]=useState(''),[stream,setStream]=useState(null);
    const ref=useRef(null),video=useRef(null),mounted=useRef(true),closeRef=useRef(null);
    const settings=useRef(audioSettings()).current,rulesSnapshot=useRef({...rules}).current;
    const [visualEnabled,setVisualEnabled]=useState(settings.visualAssist),[region,setRegion]=useState(settings.region),[visionInfo,setVisionInfo]=useState({status:'Waiting for camera',supported:0,ball:0,ignored:0,fallback:0});
    function persistPreference(patch){try{saveAudio({...audioSettings(),...patch})}catch{}}
    function changeMode(next){setVisualEnabled(next);persistPreference({visualAssist:next});ref.current?.setVisualEnabled(next)}
    function changeRegion(next){setRegion(next);persistPreference({region:next});ref.current?.setRegion(next)}
    useEffect(()=>{mounted.current=true;const f=()=>closeRef.current?.();window.addEventListener('rally-recording-close',f);return()=>{mounted.current=false;window.removeEventListener('rally-recording-close',f);ref.current?.stop()}},[]);
    async function stop(close=false){
      const r=ref.current;
      if(r){setPhase('stopping');await r.stop();ref.current=null;if(mounted.current)setPhase('done')}
      if(close)onClose()
    }
    useEffect(()=>{if((session.finished||match.score)&&ref.current&&!ref.current.isEnded())stop()},[session.finished,match.score]);
    closeRef.current=()=>{if(phase==='recording'||phase==='starting'||phase==='stopping'){if(confirm('Stop match recording and save any qualifying rally before closing?'))stop(true)}else onClose()};
    async function start(){
      if(ref.current)return;
      setError('');setPhase('starting');
      const r=createRecorder({rules:rulesSnapshot,settings:{...settings,visualAssist:visualEnabled,region},getVideo:()=>video.current,onVision:v=>{if(mounted.current)setVisionInfo(v)},onStream:s=>{if(mounted.current){setStream(s);if(!s)setPhase(p=>p==='recording'?'stopping':p)}},onCount:n=>{if(mounted.current)setCount(n)},onStatus:t=>{if(mounted.current)setMessage(t)},onSaved:n=>{if(mounted.current)setSaved(n)},onError:t=>{if(mounted.current)setError(t)},onStopped:()=>{if(mounted.current)setPhase('done')},save:async({blob,hits,at,duration,rules})=>{
        const meta={id:randomId(),session:session.id,match:match.id,sessionName:session.title,round:match.round,teams:[...match.a,...match.b].map(id=>players[id]?.name||'Player'),at,hits,rules,permanent:hits>=rules.legendary,bytes:blob.size,duration,mime:blob.type,hash:await sha256(blob)};
        if(!validClip(meta))throw Error('The clip is incompatible or too large to save.');
        await putMedia(group,meta,blob);
        try{return await onSave(meta)}catch(e){RallyGuard.log(group,'video-metadata-pending',{clip:meta.id,code:e?.name},'warn');emit(group);throw Error('Video preserved locally, but its record could not sync. Open Highlights to retry or save the clip.')}
      }});
      ref.current=r;
      try{if(await r.start()&&mounted.current){setPhase('recording')}else if(mounted.current)setPhase('done')}catch(e){ref.current=null;if(mounted.current){setError(e.message||'Camera access failed.');setPhase('idle')}}
    }
    const active=phase==='recording',busy=phase==='starting'||phase==='stopping';
    return h('div',{className:'form-stack'},
      h('p',{className:'muted'},session.title+' · Round '+match.round+' · '+[match.a,match.b].map(t=>t.map(id=>players[id]?.name||'Player').join(' & ')).join(' vs ')),
      phase==='idle'&&h(React.Fragment,null,h('p',null,'Place the phone on a tripod facing the whole court. Make sure everyone agrees to video and audio recording. Only qualifying clips are saved; the original continuous match is not stored.'),h('p',{className:'tiny'},'Keep Rally open, visible and the phone powered. Use another device for scoring. Recording never starts automatically.')),
      (phase==='idle'||active)&&h('label',null,'Detection mode',h('select',{value:visualEnabled?'visual':'audio',onChange:e=>changeMode(e.target.value==='visual')},h('option',{value:'visual'},'Audio + video'),h('option',{value:'audio'},'Audio only'))),
      stream&&h(CourtPreview,{stream,video,region,enabled:visualEnabled,onRegion:changeRegion}),
      active&&visualEnabled&&h('div',{className:'sync-detail hl-vision-stats'},h('strong',null,visionInfo.status),
        h('p',null,visionInfo.supported+' movement-supported sounds · '+visionInfo.ignored+' sounds ignored · '+visionInfo.fallback+' audio fallback'),
        h('p',{className:'tiny'},visionInfo.ball+' with a possible moving ball-colour cue. Analysis stays on this phone.')), 
      active&&h('div',{className:'hl-record-stats'},h('div',{className:'hl-rec'},'● RECORDING'),h('div',null,h('span',{className:'tiny'},'Estimated live hits'),h('strong',null,count)),h('div',null,h('span',{className:'tiny'},'Saved this match'),h('strong',null,saved))),
      h('div',{className:'sync-detail'},h('strong',null,rulesSnapshot.minimum+'+ hits · '+rulesSnapshot.legendary+'+ legendary'),h('p',null,'Top ten non-legendary clips · older ties are replaced.')),
      message&&h('p',{role:'status',className:'muted'},message),
      error&&h('div',{className:'error-banner',role:'alert'},error),
      active&&h('div',{className:'hl-correction'},button('−1 hit',()=>ref.current?.minus(),'secondary',!count),button('+1 hit',()=>ref.current?.hit()),button('End rally',()=>ref.current?.finishRally(),'secondary',!count)),
      active?h(React.Fragment,null,h('p',{className:'tiny'},'Automatic counts are estimates. Correct the count live or end a rally manually.'),button('Stop recording',()=>stop(),'danger')):busy?button(phase==='starting'?'Opening camera…':'Saving final rally…',()=>{},'secondary',true):phase==='done'?h(React.Fragment,null,h('p',{className:'success-banner'},'Recording stopped. '+saved+' qualifying clips saved.'),button('Done',onClose,'primary')):button('Start recording',start,'primary',!!session.finished||!!match.score)
    );
  }
  function ClipCard({clip,group,available,onRecover}){
    const [url,setURL]=useState(''),[error,setError]=useState('');
    const ext=clip.mime.includes('mp4')?'mp4':'webm';
    useEffect(()=>()=>{if(url)URL.revokeObjectURL(url)},[url]);
    useEffect(()=>{if(!available&&url)setURL('')},[available,url]);
    const play=async()=>{try{setError('');const data=await getMedia(group,clip.id);if(!same(clip,data))throw Error('Video is not available on this device.');setURL(URL.createObjectURL(data.blob))}catch(e){setError(e.message)}};
    const download=async()=>{try{const data=await getMedia(group,clip.id);if(!same(clip,data))throw Error('Video is not available on this device.');const filename='rally-'+clip.hits+'-hits-'+new Date(clip.at).toISOString().slice(0,10)+'-'+clip.id.slice(0,6)+'.'+ext;const file=new File([data.blob],filename,{type:clip.mime});if(navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:'Rally highlight'});return}const link=document.createElement('a');link.href=URL.createObjectURL(data.blob);link.download=filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),30000)}catch(e){if(e.name!=='AbortError')setError(e.message)}};
    return h('article',{className:'panel hl-card'},h('div',{className:'row-space'},h('strong',{className:'hl-hits'},clip.hits+' hits'),h('span',{className:'tiny'},clip.permanent?'🏆 Legendary':'Highlight')),
      h('p',{className:'muted'},clip.sessionName+' · Round '+clip.round),h('p',{className:'tiny'},clip.teams.slice(0,clip.teams.length/2).join(' & ')+' vs '+clip.teams.slice(clip.teams.length/2).join(' & ')),
      h('p',{className:'tiny'},new Date(clip.at).toLocaleString()+' · '+Math.round(clip.duration/1000)+'s · '+RallyGuard.formatStorageMB(clip.bytes)),
      url&&available&&h('video',{src:url,controls:true,playsInline:true,className:'hl-preview'}),
      available?h('div',{className:'two-buttons'},button(url?'Close player':'Play clip',url?()=>setURL(''):play),button('Save / share',download)):h('p',{className:'muted'},'Waiting for a peer with this video'),
      onRecover&&h('button',{className:'btn secondary',onClick:async()=>{try{setError('');const stored=await getMedia(group,clip.id);if(!same(clip,stored)||await sha256(stored.blob)!==clip.hash)throw Error('Video bytes could not be verified.');await onRecover(clip);emit(group)}catch(e){setError(e.message||'Retry failed');}}},'Retry publishing clip'),error&&h('p',{className:'warning-text'},error))
  }
  function Library({group,data,onSettings,onSync,onRecover}){
    const {keys,error,sync,statusText}=useMedia(group.id),clips=retained(data),legend=clips.filter(c=>c.permanent),ordinary=clips.filter(c=>!c.permanent),rules=data.rallyRules||DEFAULT_RULES;const [pending,setPending]=useState([]);useEffect(()=>{let active=true;pendingClips(group.id,data).then(x=>active&&setPending(x)).catch(()=>{});return()=>{active=false}},[group.id,data,keys]);
    useEffect(()=>{pruneMedia(group.id,data).catch(()=>{})},[group.id,data]);
    return h('div',{className:'form-stack'},h('div',{className:'page-head'},h('div',null,h('h1',null,'Highlights'),h('p',{className:'muted'},group.name+' · Across all sessions')),button('Highlight settings',onSettings)),
      h('div',{className:'panel hl-summary'},h('div',null,h('span',{className:'tiny'},'Legendary'),h('strong',null,legend.length)),h('div',null,h('span',{className:'tiny'},'Top 10'),h('strong',null,ordinary.length+'/10')),h('div',null,h('span',{className:'tiny'},'On this device'),h('strong',null,clips.filter(c=>keys.has(key(group.id,c.id))).length))),
      h('div',{className:'sync-detail'},h('strong',null,'Automatic video sync: '+(sync?'On':'Off')),h('p',null,group.demo?'Demo: videos are stored only on this device.':sync?'Keeps transferring with online authenticated group peers.':'Only highlight metadata and scores sync.'),statusText&&h('p',{role:'status'},statusText),!group.demo&&sync&&button('Check for videos',onSync)),
      error&&h('p',{className:'warning-text'},error),
      h('p',{className:'tiny'},'New recordings: '+rules.minimum+'+ hits qualify; '+rules.legendary+'+ hits are legendary. Save important permanent clips to Photos or Files as an extra backup.'),
      pending.length>0&&h(React.Fragment,null,h('h2',null,'Locally preserved, not yet published'),h('p',{className:'warning-text'},'These files were kept even though their signed record was not saved. Retry publishing or save them to Photos or Files.'),pending.map(c=>h(ClipCard,{key:c.id,clip:c,group:group.id,available:keys.has(key(group.id,c.id)),onRecover}))),h('h2',null,'Legendary rallies'),legend.length?legend.map(c=>h(ClipCard,{key:c.id,clip:c,group:group.id,available:keys.has(key(group.id,c.id))})):h('p',{className:'muted'},'No legendary rallies yet.'),
      h('h2',null,'Top 10 highlights'),ordinary.length?ordinary.map(c=>h(ClipCard,{key:c.id,clip:c,group:group.id,available:keys.has(key(group.id,c.id))})):h('p',{className:'muted'},'Open a live match and choose Record rallies.'))
  }
  return {Settings,Recording,Library};
}
