// Dependency-free protocol regression: real Rally signatures/replay,
// mock transport and transactional storage. This does not test IndexedDB
// implementation behavior or real WebRTC on physical devices.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const shell=await fs.readFile(path.join(root,'index.html'),'utf8');
const asset=shell.match(/src="\.\/(assets\/index-[^"]+\.js)"/)?.[1];
if(!asset)throw Error("Current Rally bundle not found");
const source=await fs.readFile(path.join(root,asset),'utf8');
const storageInit='const zt=new Hx("rally-pickleball-v1",{chromeTransactionDurability:"strict"})';
const appInit='sC.createRoot(document.getElementById("root")).render(l.createElement(AD,null));$3();';
if(!source.includes(storageInit)||!source.includes(appInit))throw Error("Update test fixture for new bundle symbols");
const testPath=path.join(root,'assets','.peer-recovery-test-'+process.pid+'.mjs');
const exposed='export {zt,sa,di,wC,H9,e7,ia,hr,fr,rallyRaw,rallyJournal,rallyAudit,rallyResetBackupKey,rallyResetMarkerKey,rallyHighKey,rallyRecoveryActive,rallyReplaceFromPeer,rallyValid,rallyResetBaseline,rallyResetApplied,VC,YC,x3,RallyGuard};';
await fs.writeFile(testPath,'import {MockDB} from "../tests/mock-db.mjs";\n'+source.replace(storageInit,'const zt=new MockDB()').replace(appInit,exposed));
try {
const storage=new Map();Object.defineProperty(globalThis,"localStorage",{value:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k),key:i=>[...storage.keys()][i],get length(){return storage.size}},configurable:true});
globalThis.document={baseURI:"http://localhost/",createElement:()=>({relList:{supports:()=>true}}),addEventListener:()=>{},removeEventListener:()=>{},visibilityState:"visible"};
globalThis.location=new URL("http://localhost/");
const r=await import(pathToFileURL(testPath).href);
const result=await (async()=>{
 const {zt,sa,di,wC,H9,e7,ia,hr,fr,rallyRaw,rallyJournal,rallyAudit,rallyResetBackupKey,rallyHighKey,rallyRecoveryActive,rallyValid,YC,x3,RallyGuard}=r;
 const results=[], assert=(test,ok)=>{if(!ok)throw Error(test);results.push(test)};
 const sleep=ms=>new Promise(f=>setTimeout(f,ms));
 const until=async(fn,what)=>{for(let j=0;j<200;j++){if(await fn())return;await sleep(20)}throw Error("Timeout: "+what)};
 const me=await wC("Local"),peer=await wC("Good peer");await di("identity",me);
 const group=await e7("Recovery test",false,me.id);
 const own=await ia(me,group.id,"member",{name:"Local"});
 const remote=await ia(peer,group.id,"member",{name:"Good peer"});
 const stale=await ia(me,group.id,"guest",{id:"g_stale",name:"Stale local"});
 const other=await e7("Other group",false,me.id);const otherOwn=await ia(me,other.id,"member",{name:"Local"});
 const good=await H9(peer,group.id,3,"guest",{id:"g_correct",name:"Correct remote"});
 const snapshot=[own,remote,good],digest=await RallyGuard.digestRecords(snapshot);
 assert("real signed events validated",await rallyValid(good,group.id));
 const actions=new Map(),sent=[],events={};let state={},refresh=0,request=null;
 const sources=new Map([["peer-one",{identity:peer,records:snapshot,mode:"valid"}]]),connected=new Set(["peer-one"]);
 const handlers=(key,fn)=>{events[key]=fn;return()=>delete events[key]};
 const emit=(name,msg,id="peer-one")=>actions.get(name)?.handler?.(msg,{peerId:id});
 const room={ready:Promise.resolve(),getSelf:async()=>({peerId:"self"}),getPeers:()=>Object.fromEntries([...connected].map(id=>[id,{getStats:async()=>new Map()}])),
 onPeerJoin:fn=>handlers("join",fn),onPeerLeave:fn=>handlers("leave",fn),onError:fn=>handlers("error",fn),
 leave:async()=>{},makeAction:name=>{
 const action={onMessage:fn=>{action.handler=fn;return()=>{action.handler=null}},send:async(msg,opts)=>{
 sent.push({name,msg,opts});const id=opts?.target,source=sources.get(id);
 if(!source)return;
 const mode=source.mode,records=mode==="missing-membership"?source.records.filter(e=>e.actor!==me.id):source.records;
 if(name==="who-v1")setTimeout(async()=>{emit("proof-v1",await YC(source.identity,group.id,msg),id)},0);
 if(name==="recover-v1"&&msg.kind==="probe"){
  if(mode==="old"||mode==="probe-hold")return;
  const d=await RallyGuard.digestRecords(records);
  setTimeout(()=>emit("recover-v1",{kind:"offer",protocol:1,requestId:msg.requestId,healthy:mode!=="probe-unhealthy",count:mode==="probe-count"?records.length+1:records.length,digest:mode==="probe-digest"?"0".repeat(64):d},id),source.delay??5);
 }
 if(name==="inventory-v1"&&!msg.recovery&&source.serveNormal){
  const all=source.records,missing=all.filter(e=>!msg.ids.includes(e.id));
  setTimeout(async()=>{
   for(let n=0;n<missing.length;n+=40)await emit("records-v1",{requestId:msg.requestId,events:missing.slice(n,n+40)},id);
   await emit("sync-ack-v1",{requestId:msg.requestId,protocol:2,count:missing.length,sentDigest:await RallyGuard.digestRecords(missing),manifestCount:all.length,manifestDigest:await RallyGuard.digestRecords(all)},id);
  },10);
 }
 if(name==="inventory-v1"&&msg.recovery){
 request=msg;
 if(mode==="hold")return;
 setTimeout(async()=>{
  const d=await RallyGuard.digestRecords(records);
  if(mode==="legacy-transfer"){await emit("records-v1",{requestId:msg.requestId,events:records},id);return}
  if(mode==="unhealthy"){await emit("sync-ack-v1",{requestId:msg.requestId,recovery:true,recoveryError:"unhealthy-source"},id);return}
  const batch=mode==="duplicate"?[records[0],records[0]]:mode==="invalid"?[{...records[0],signature:"invalid"}]:mode==="partial"?records.slice(0,1):records;
  await emit("records-v1",{requestId:msg.requestId,recovery:true,events:batch},id);
  await emit("sync-ack-v1",{requestId:msg.requestId,recovery:true,protocol:2,count:records.length,sentDigest:mode==="checksum"?"0".repeat(64):d,manifestCount:records.length,manifestDigest:d},id);
 },10);
 }
 }};actions.set(name,action);return action;
 }};
 const engine=x3(group,s=>state=s,async()=>{refresh++}, {mode:"off"},{roomFactory:()=>room,rtcConfigFor:async()=>({}),isOnline:()=>true,intervalMs:60000,recoveryProbeMs:150,recoveryTransferMs:400});
 await until(()=>state.onlinePeers?.[0]?.identity?.name==="Good peer","peer identity proof");
 const begin=()=>engine.recover(),set=mode=>sources.get("peer-one").mode=mode;
 const unchanged=async()=>{const data=await rallyRaw(group.id);return data.length===3&&data.some(e=>e.id===stale.id)&&!data.some(e=>e.id===good.id)&&!await sa(rallyResetBackupKey(group.id))};
 for(const fault of ["partial","checksum","old","legacy-transfer","duplicate","invalid","unhealthy","missing-membership","probe-unhealthy","probe-count","probe-digest"]){
 set(fault);await begin();await until(()=>state.recovery?.phase==="waiting",fault);
 assert(fault+" leaves local data untouched",await unchanged());await engine.cancelRecovery();
 }
 set("probe-hold");await begin();await engine.cancelRecovery();assert("cancel during peer discovery leaves local data untouched",await unchanged()&&state.recovery.phase==="cancelled");
 set("hold");await begin();await until(()=>state.recovery?.phase==="receiving"&&request?.requestId,"auto selects sole healthy peer");
 assert("uses empty inventory addressed to automatically selected peer",request.ids.length===0&&sent.findLast(s=>s.name==="inventory-v1"&&s.msg.recovery).opts.target==="peer-one");
 // Attempt to edit during recovery is refused.
 let blocked=false;try{await ia(me,group.id,"guest",{id:"g_new",name:"New"})}catch{blocked=true}
 assert("blocks local edits during recovery",blocked);
 await engine.cancelRecovery();await until(()=>state.recovery?.phase==="cancelled","cancel");
 assert("cancel leaves original rows",await unchanged());
 // Late batches for this request must never be merged.
 await emit("records-v1",{requestId:request.requestId,recovery:true,events:snapshot});
 assert("late abandoned batches ignored",await unchanged());
 set("hold");await begin();await until(()=>state.recovery?.phase==="receiving","disconnect active");connected.delete("peer-one");events.leave({peerId:"peer-one"});
 await until(()=>state.recovery?.phase==="waiting","disconnect");
 assert("disconnect leaves original rows",await unchanged());await engine.cancelRecovery();
 connected.add("peer-one");events.join({peerId:"peer-one"});await until(()=>state.onlinePeers?.[0]?.identity,"reauthenticate");
 // Force a global primary-key collision in another group. Transaction rolls back.
 await zt.events.add({...good,group:other.id});set("valid");await begin();await until(()=>state.recovery?.phase==="waiting","transaction failure");
 assert("failed atomic write leaves old history and archive untouched",await unchanged());
 assert("different group collision remains untouched",(await zt.events.get(good.id)).group===other.id);await engine.cancelRecovery();
 await zt.events.delete(good.id);
 set("valid");await begin();await until(()=>state.recovery?.phase==="done","successful rebuild");
 const finalRows=await rallyRaw(group.id),journal=await rallyJournal(group.id),archive=await sa(rallyResetBackupKey(group.id));
 assert("success replaces rather than merges",finalRows.length===3&&finalRows.some(e=>e.id===good.id)&&!finalRows.some(e=>e.id===stale.id));
 assert("exact source digest and repair journal match",await RallyGuard.digestRecords(finalRows)===digest&&await RallyGuard.digestRecords(journal)===digest);
 assert("old signed primary and journal archived",archive.primary.some(e=>e.id===stale.id)&&archive.journal.some(e=>e.id===stale.id));
 assert("identity, group and other group intact",(await sa("identity")).id===me.id&&(await zt.groups.get(group.id)).secret===group.secret&&(await rallyRaw(other.id))[0].id===otherOwn.id);
 assert("witness/highwater reset and new history healthy",(await sa(rallyHighKey(group.id)))===3&&!(await rallyAudit(group.id,true)).blocked);
 assert("no permanent recovery lock and app data refresh called",!rallyRecoveryActive.has(group.id)&&refresh>0);
 // The engine as source: a requesting client gets full current data + matching full digest, no merge.
 const before=sent.length;const req="a".repeat(32);await emit("inventory-v1",{ids:[],requestId:req,protocol:2,recovery:true,manifestCount:0,manifestDigest:await RallyGuard.digestRecords([])});
 const responses=sent.slice(before).filter(e=>e.msg?.requestId===req);
 assert("healthy source sends every record with explicit recovery acknowledgement",responses.find(e=>e.name==="records-v1")?.msg.events.length===3&&responses.find(e=>e.name==="sync-ack-v1")?.msg.manifestDigest===digest&&responses.find(e=>e.name==="sync-ack-v1")?.msg.recovery===true);
 // Metadata-only probe advertises a healthy local history (no record data).
 const probe="c".repeat(32),probeBefore=sent.length;
 await emit("recover-v1",{kind:"probe",protocol:1,requestId:probe});
 const offered=sent.slice(probeBefore).find(x=>x.name==="recover-v1"&&x.msg.requestId===probe);
 assert("healthy source returns a count and digest without sending records",offered?.msg.healthy===true&&offered.msg.count===3&&offered.msg.digest===digest&&!sent.slice(probeBefore).some(x=>x.name==="records-v1"));
 // Connect a second and third authenticated member. Their signed histories
 // include all active memberships; this avoids a fake unverified selection.
 const two=await wC("Second peer"),three=await wC("Third peer");
 const e2=await ia(two,group.id,"member",{name:two.name}),e3=await ia(three,group.id,"member",{name:three.name});
 const base=[...snapshot,e2,e3],extra=await H9(two,group.id,6,"guest",{id:"g_extra",name:"Extra update"}),extra2=await H9(three,group.id,7,"guest",{id:"g_extra2",name:"Newest update"});
 const newest=[...base,extra,extra2],medium=[...base,extra],baseDigest=await RallyGuard.digestRecords(base),newestDigest=await RallyGuard.digestRecords(newest),mediumDigest=await RallyGuard.digestRecords(medium);
 sources.get("peer-one").records=base;sources.get("peer-one").delay=1;
 sources.set("peer-two",{identity:two,records:medium,mode:"valid",delay:2});
 sources.set("peer-three",{identity:three,records:newest,mode:"valid",delay:40});
 connected.add("peer-two");connected.add("peer-three");events.join({peerId:"peer-two"});events.join({peerId:"peer-three"});
 await until(()=>state.onlinePeers?.filter(p=>p.identity).length===3,"three verified connected peers");
 let mark=sent.length;await begin();await until(()=>state.recovery?.phase==="done","highest record count");
 let queried=sent.slice(mark).filter(e=>e.name==="recover-v1"&&e.msg.kind==="probe"),downloaded=sent.slice(mark).filter(e=>e.name==="inventory-v1"&&e.msg.recovery);
 assert("queries all three peer manifests without full data downloads",queried.length===3&&downloaded.length===1);
 assert("waits for later, more complete offer and automatically selects it",downloaded[0].opts.target==="peer-three"&&state.recovery.name===three.name&&await RallyGuard.digestRecords(await rallyRaw(group.id))===newestDigest);
 await until(()=>new Set(sent.slice(mark).filter(e=>e.name==="inventory-v1"&&!e.msg.recovery).map(e=>e.opts.target)).size===3,"resume normal sync to all connected peers");
 assert("normal sync automatically resumes with all connected peers",true);
 // Most complete peer now serves a bad transfer; automatic fallback to the
 // next highest healthy history. No invalid batch may enter the journal.
 sources.get("peer-three").mode="partial";mark=sent.length;await begin();await until(()=>state.recovery?.phase==="done","fallback to next source");
 downloaded=sent.slice(mark).filter(e=>e.name==="inventory-v1"&&e.msg.recovery);
 assert("failed most-complete peer falls back to next healthy device",downloaded.map(e=>e.opts.target).join(",")==="peer-three,peer-two"&&state.recovery.name===two.name&&await RallyGuard.digestRecords(await rallyRaw(group.id))===mediumDigest);
 // Timeout one source during transfer; next compatible peer replaces it.
 sources.get("peer-three").mode="hold";mark=sent.length;await begin();await until(()=>state.recovery?.phase==="done","fallback after timeout");
 downloaded=sent.slice(mark).filter(e=>e.name==="inventory-v1"&&e.msg.recovery);
 assert("transfer timeout triggers automatic fallback",downloaded.map(e=>e.opts.target).join(",")==="peer-three,peer-two");
 // Equal record counts: prefer the digest shared by two separate devices.
 const competing=await H9(peer,group.id,6,"guest",{id:"g_compete",name:"Competing history"});
 sources.get("peer-one").records=[...base,competing];
 sources.get("peer-two").records=medium;sources.get("peer-three").records=medium;sources.get("peer-three").mode="valid";
 mark=sent.length;await begin();await until(()=>state.recovery?.phase==="done","digest agreement tie");
 downloaded=sent.slice(mark).filter(e=>e.name==="inventory-v1"&&e.msg.recovery);
 assert("equal counts prefer digest agreement rather than a minority history",downloaded.length===1&&downloaded[0].opts.target!=="peer-one"&&await RallyGuard.digestRecords(await rallyRaw(group.id))===mediumDigest);
 // Reject source without a compatible/healthy offer; no data mutation.
 for(const src of sources.values())src.mode="probe-unhealthy";
 mark=sent.length;await begin();await until(()=>state.recovery?.phase==="waiting","no healthy peers");
 assert("no healthy peers means no snapshot requested and no data replaced",!sent.slice(mark).some(e=>e.name==="inventory-v1"&&e.msg.recovery)&&await RallyGuard.digestRecords(await rallyRaw(group.id))===mediumDigest);await engine.cancelRecovery();
 // A clean reset may legitimately be based on a stale source. A better
 // peer joining afterward must contribute missing signed events via ordinary
 // differential sync, without another recovery or replacing the archive.
 sources.get("peer-one").mode="valid";sources.get("peer-one").records=base;
 sources.get("peer-two").mode="valid";sources.get("peer-two").records=medium;
 sources.get("peer-three").mode="valid";sources.get("peer-three").records=newest;
 connected.delete("peer-three");events.leave({peerId:"peer-three"});
 await begin();await until(()=>state.recovery?.phase==="done","recovery while newer peer offline");
 assert("recovery from older available copy succeeds",await RallyGuard.digestRecords(await rallyRaw(group.id))===mediumDigest);
 const resetArchive=await sa(rallyResetBackupKey(group.id));
 sources.get("peer-three").serveNormal=true;
 mark=sent.length;connected.add("peer-three");events.join({peerId:"peer-three"});
 await until(async()=>await RallyGuard.digestRecords(await rallyRaw(group.id))===newestDigest,"subsequent normal sync catches up");
 assert("later-connected peer restores missing updates via normal sync",sent.slice(mark).some(e=>e.name==="inventory-v1"&&!e.msg.recovery&&e.opts.target==="peer-three")&&!sent.slice(mark).some(e=>e.name==="inventory-v1"&&e.msg.recovery));
 assert("catch-up grows primary and repair journal without another reset",await RallyGuard.digestRecords(await rallyJournal(group.id))===newestDigest&&(await sa(rallyHighKey(group.id)))===newest.length&&!(await rallyAudit(group.id,true)).blocked&&(await sa(rallyResetBackupKey(group.id))).requestId===resetArchive.requestId);
 sources.get("peer-three").serveNormal=false;
 // Queue when every peer is offline, then restart the engine and reconnect.
 await engine.close();connected.clear();
 const key="pending-peer-rebuild-v1:"+group.id;
 let online=false;
 const reopen=()=>x3(group,s=>state=s,async()=>{refresh++},{mode:"off"},{roomFactory:()=>room,rtcConfigFor:async()=>({}),isOnline:()=>online,queuePollMs:40,recoveryRetryMs:120,recoveryProbeMs:100,recoveryTransferMs:350,intervalMs:60000});
 let queued=reopen();await queued.recover();await until(()=>state.recovery?.phase==="waiting","offline queue");
 assert("offline request persists without changing group history",!!await sa(key)&&await RallyGuard.digestRecords(await rallyRaw(group.id))===newestDigest);
 await queued.cancelRecovery();assert("offline cancel clears persistent request",!await sa(key));
 await queued.recover();await queued.close();state={};queued=reopen();
 await until(()=>state.recovery?.phase==="waiting","load pending recovery after restart");
 assert("pending reset survives reopening",!!await sa(key));
 const localEdit=await ia(me,group.id,"guest",{id:"g_after",name:"Added while waiting"});
 assert("edits remain available while queued",(await sa(key)).edits.includes(localEdit.id));
 online=true;set("probe-unhealthy");connected.add("peer-one");
 await until(()=>state.recovery?.message?.includes("No healthy"),"unhealthy peer ignored");
 assert("unhealthy peer leaves reset queued",!!await sa(key));
 set("valid");await until(()=>state.recovery?.message?.includes("Recent local edits"),"protect queued edit");
 assert("older snapshot cannot overwrite a new local edit",!!await zt.events.get(localEdit.id)&&!!await sa(key));
 sources.get("peer-one").records=[...newest,localEdit];
 await until(()=>state.recovery?.phase==="done","healthy retry succeeds");
 assert("automatic retry completes and consumes request",!await sa(key)&&!!await zt.events.get(localEdit.id));
 const archiveId=(await sa(rallyResetBackupKey(group.id))).requestId;
 await queued.close();state={};queued=reopen();await sleep(250);
 assert("completed recovery does not repeat on restart",!await sa(key)&&(await sa(rallyResetBackupKey(group.id))).requestId===archiveId);
 // Corrupt both physical copies: source refuses both the probe and data transfer.
 await zt.events.delete(good.id);await zt.meta.delete("integrity-journal-v1:"+group.id+":"+good.id);
 const badReq="b".repeat(32),check=sent.length;
 await emit("recover-v1",{kind:"probe",protocol:1,requestId:badReq});
 assert("unhealthy source refuses to advertise incomplete history",sent.slice(check).some(e=>e.name==="recover-v1"&&e.msg.requestId===badReq&&e.msg.healthy===false));
 await emit("inventory-v1",{ids:[],requestId:badReq,protocol:2,recovery:true,manifestCount:0,manifestDigest:await RallyGuard.digestRecords([])});
 assert("unhealthy source refuses incomplete history",sent.slice(check).some(e=>e.name==="sync-ack-v1"&&e.msg.requestId===badReq&&e.msg.recoveryError==="unhealthy-source"));
 await queued.close();return results;
})();console.log(result.map(x=>"PASS "+x).join("\n"));} catch(e){console.error(e);process.exitCode=1} finally {await fs.unlink(testPath).catch(()=>{});process.exit(process.exitCode||0)}
