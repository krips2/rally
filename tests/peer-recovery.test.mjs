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
 const actions=new Map(),sent=[],events={};let state={},mode="valid",online=true,refresh=0,request=null,auto=true;
 const handlers=(key,fn)=>{events[key]=fn;return()=>delete events[key]};
 const emit=(name,msg)=>actions.get(name)?.handler?.(msg,{peerId:"peer-one"});
 const room={ready:Promise.resolve(),getSelf:async()=>({peerId:"self"}),getPeers:()=>online?{"peer-one":{getStats:async()=>new Map()}}:{},
 onPeerJoin:fn=>handlers("join",fn),onPeerLeave:fn=>handlers("leave",fn),onError:fn=>handlers("error",fn),
 leave:async()=>{},makeAction:name=>{
 const action={onMessage:fn=>{action.handler=fn;return()=>{action.handler=null}},send:async(msg,opts)=>{
 sent.push({name,msg,opts});
 if(name==="who-v1")setTimeout(async()=>{emit("proof-v1",await YC(peer,group.id,msg))},0);
 if(name==="inventory-v1"&&msg.recovery){
 request=msg;
 if(mode==="hold")return;
 setTimeout(async()=>{
  const records=mode==="missing-membership"?[remote,good]:snapshot;
  const d=await RallyGuard.digestRecords(records);
  if(mode==="old"){await emit("records-v1",{requestId:msg.requestId,events:records});return}
  if(mode==="unhealthy"){await emit("sync-ack-v1",{requestId:msg.requestId,recovery:true,recoveryError:"unhealthy-source"});return}
  const batch=mode==="duplicate"?[records[0],records[0]]:mode==="invalid"?[{...records[0],signature:"invalid"}]:mode==="partial"?records.slice(0,1):records;
  await emit("records-v1",{requestId:msg.requestId,recovery:true,events:batch});
  await emit("sync-ack-v1",{requestId:msg.requestId,recovery:true,protocol:2,count:records.length,sentDigest:mode==="checksum"?"0".repeat(64):d,manifestCount:records.length,manifestDigest:d});
 },10);
 }
 }};actions.set(name,action);return action;
 }};
 const engine=x3(group,s=>state=s,async()=>{refresh++}, {mode:"off"},{roomFactory:()=>room,rtcConfigFor:async()=>({}),isOnline:()=>online,intervalMs:60000});
 await until(()=>state.onlinePeers?.[0]?.identity?.name==="Good peer","peer identity proof");
 const begin=async()=>{const p=state.onlinePeers[0];await engine.recover(p.peerId,p.connectionId)};
 const unchanged=async()=>{const data=await rallyRaw(group.id);return data.length===3&&data.some(e=>e.id===stale.id)&&!data.some(e=>e.id===good.id)&&!await sa(rallyResetBackupKey(group.id))};
 for(const fault of ["partial","checksum","old","duplicate","invalid","unhealthy","missing-membership"]){
 mode=fault;await begin();await until(()=>state.recovery?.phase==="error",fault);
 assert(fault+" leaves local data untouched",await unchanged());
 }
 mode="hold";await begin();assert("uses empty inventory addressed to chosen peer",request.ids.length===0&&sent.findLast(s=>s.name==="inventory-v1"&&s.msg.recovery).opts.target==="peer-one");
 // Attempt to edit during recovery is refused.
 let blocked=false;try{await ia(me,group.id,"guest",{id:"g_new",name:"New"})}catch{blocked=true}
 assert("blocks local edits during recovery",blocked);
 engine.cancelRecovery();await until(()=>state.recovery?.phase==="error","cancel");
 assert("cancel leaves original rows",await unchanged());
 // Late batches for this request must never be merged.
 await emit("records-v1",{requestId:request.requestId,recovery:true,events:snapshot});
 assert("late abandoned batches ignored",await unchanged());
 mode="hold";await begin();online=false;events.leave({peerId:"peer-one"});
 await until(()=>state.recovery?.phase==="error","disconnect");
 assert("disconnect leaves original rows",await unchanged());
 online=true;events.join({peerId:"peer-one"});await until(()=>state.onlinePeers?.[0]?.identity,"reauthenticate");
 // Force a global primary-key collision in another group. Transaction rolls back.
 await zt.events.add({...good,group:other.id});mode="valid";await begin();await until(()=>state.recovery?.phase==="error","transaction failure");
 assert("failed atomic write leaves old history and archive untouched",await unchanged());
 assert("different group collision remains untouched",(await zt.events.get(good.id)).group===other.id);
 await zt.events.delete(good.id);
 mode="valid";await begin();await until(()=>state.recovery?.phase==="done","successful rebuild");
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
 // Corrupt both physical copies: source refuses a reset snapshot.
 await zt.events.delete(good.id);await zt.meta.delete("integrity-journal-v1:"+group.id+":"+good.id);
 const badReq="b".repeat(32),check=sent.length;
 await emit("inventory-v1",{ids:[],requestId:badReq,protocol:2,recovery:true,manifestCount:0,manifestDigest:await RallyGuard.digestRecords([])});
 assert("unhealthy source refuses incomplete history",sent.slice(check).some(e=>e.name==="sync-ack-v1"&&e.msg.requestId===badReq&&e.msg.recoveryError==="unhealthy-source"));
 await engine.close();return results;
})();console.log(result.map(x=>"PASS "+x).join("\n"));} catch(e){console.error(e);process.exitCode=1} finally {await fs.unlink(testPath).catch(()=>{});process.exit(process.exitCode||0)}
