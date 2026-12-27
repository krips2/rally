// Device-local integrity and diagnostics. No group secrets, private keys, scores,
// IP addresses, relay credentials or event payloads enter the diagnostic log.
const LOG='rally-diagnostics-v1',WITNESS='rally-integrity-witness-v1:',RECEIPT='rally-integrity-receipts-v1:',BACKUP='rally-backup-export-v1:',LIMIT=1600,MAX_IDS=24000;
const statuses=new Map(),listeners=new Set(),memory=[],receiptThrottle=new Map();
let loggingFailed=false,storageState={persistent:null,usage:null,quota:null};
const load=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}};
function save(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
function remove(key){try{localStorage.removeItem(key)}catch{}}
function fire(){for(const f of listeners)try{f()}catch{}}
export const subscribe=f=>{listeners.add(f);return()=>listeners.delete(f)};
const code=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:-]{1,64}$/.test(x)?x:'unknown';
const short=x=>typeof x==='string'?code(x.slice(0,12)):null;
const safeNumber=x=>Number.isSafeInteger(x)&&x>=0?x:null;
// Display only: use decimal megabytes, matching the MB unit on phones.
// Leave byte counts in browser storage, integrity checks and JSON reports.
const mbNumber=new Intl.NumberFormat(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
export function formatStorageMB(bytes){
 const n=safeNumber(bytes);
 if(n===null)return 'Unavailable';
 return (n>0&&n<10000?'<'+mbNumber.format(0.01):mbNumber.format(n/1000000))+' MB';
}
export function formatStorageUsage(estimate){
 const used=safeNumber(estimate?.usage),quota=safeNumber(estimate?.quota);
 if(used===null)return quota===null?'Unavailable':'Usage unavailable · '+formatStorageMB(quota)+' estimated quota';
 return formatStorageMB(used)+' used'+(quota===null?'':' of '+formatStorageMB(quota)+' estimated');
}
export async function readStorageEstimate(){
 try{
  const e=await globalThis.navigator?.storage?.estimate?.();
  return {usage:safeNumber(e?.usage),quota:safeNumber(e?.quota)};
 }catch{return {usage:null,quota:null}}
}
const details=d=>{
 const out={};for(const [k,v] of Object.entries(d||{})){
  if(['count','local','remote','added','duplicate','rejected','conflicts','missing','repaired','mirrored','bytes','quota','usage','verified','available','corrupt','received','expected','attempt','pending','sent'].includes(k)){const n=safeNumber(v);if(n!==null)out[k]=n}
  if(['peer','request','clip'].includes(k)&&v)out[k]=short(v);
  if(['code','mode','route','state','recordType','version'].includes(k)&&v)out[k]=code(v);
 }return out;
};
export function log(group,type,data={},level='info'){
 const row={at:new Date().toISOString(),group:group?short(group):null,type:code(type),level:['info','warn','error'].includes(level)?level:'info',...details(data)};
 memory.push(row);if(memory.length>LIMIT)memory.shift();
 try{
  const rows=load(LOG,[]);const list=Array.isArray(rows)?rows:[];
  if(!save(LOG,[...list,row].slice(-LIMIT)))loggingFailed=true;
 }catch{loggingFailed=true}
 fire();return row;
}
export function logs(group){const rows=load(LOG,[]),list=Array.isArray(rows)?rows:[];const combined=loggingFailed?[...list,...memory]:list;
 const dedup=new Map(combined.map(row=>[JSON.stringify(row),row]));return [...dedup.values()].filter(row=>!group||row.group===short(group)||row.group===null).slice(-LIMIT).reverse();
}
export function setHealth(group,state){statuses.set(group,{...(statuses.get(group)||{}),...state});fire()}
export const health=group=>statuses.get(group)||null;
export function forget(group){remove(WITNESS+group);remove(RECEIPT+group);remove(BACKUP+group);statuses.delete(group);fire()}
export function witness(group){const p=load(WITNESS+group,null);return p&&typeof p==='object'?p:{count:0,ids:[],truncated:false}}
export function remember(group,events,digest){
 const old=witness(group),current=new Set(events.map(e=>e.id)),known=new Set([...(Array.isArray(old.ids)?old.ids:[]),...current]);
 const missing=[...known].filter(id=>!current.has(id)).length;
 const historical=Math.max(Number.isSafeInteger(old.count)?old.count:0,known.size,current.size);
 // IDs in the witness are deliberately append-only, so newer unrelated records
 // cannot hide a lost record. Above the bounded ID limit only a count is retained.
 const previousDigestCount=old.digestCount??old.count,sameCountMismatch=!!old.digest&&previousDigestCount===current.size&&!missing&&old.digest!==digest;
 const complete=current.size===historical&&!missing&&!sameCountMismatch;
 const next={count:historical,ids:[...known].slice(0,MAX_IDS),truncated:!!old.truncated||known.size>MAX_IDS,digest:complete?digest:old.digest||null,digestCount:complete?current.size:previousDigestCount,at:new Date().toISOString()};
 const stored=save(WITNESS+group,next);
 return {missing:Math.max(missing,historical-current.size),witnessStored:stored,witnessLimited:next.truncated,witnessMismatch:sameCountMismatch};
}
export function missingGroups(groups){const actual=new Set(groups);const missing=[];try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith(WITNESS)){const id=k.slice(WITNESS.length);if(!actual.has(id)&&witness(id).count>0)missing.push(id)}}}catch{}return missing}
function stable(x){if(x===null||typeof x!=='object')return JSON.stringify(x);if(Array.isArray(x))return '['+x.map(stable).join(',')+']';return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}'}
export function sameEvent(a,b){if(!a||!b)return false;try{return stable(a)===stable(b)}catch{return false}}
export function fingerprint(event){return JSON.stringify([event.id,event.signature])}
export async function digestRecords(events){
 const str=events.map(fingerprint).sort().join('\n');
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(str)));
 return [...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export const digestOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export async function reconcile(primary,shadow,validate){
 const a=new Map(primary.map(e=>[e.id,e])),b=new Map(shadow.map(e=>[e.id,e]));
 const repair=[],blocked=[],valid=[];
 for(const id of new Set([...a.keys(),...b.keys()])){
  const p=a.get(id),j=b.get(id),pv=p&&await validate(p),same=p&&j&&sameEvent(p,j),jv=j&&(same?pv:await validate(j));
  if(pv&&jv&&same){valid.push(p);continue}
  if(pv&&!jv){valid.push(p);repair.push({id,primary:p,shadow:j,value:p,target:'shadow'});continue}
  if(jv&&!pv){valid.push(j);repair.push({id,primary:p,shadow:j,value:j,target:'primary'});continue}
  // Two different, valid signed records sharing an ID, or no valid copy:
  // retain every byte, report and block edits instead of choosing a winner.
  blocked.push(id);
 }
 return {repair,blocked,valid};
}
export function verifyReceipt(request,ack){
 if(!request||!Number.isSafeInteger(ack?.count)||ack.count<0)return {ok:false,code:'bad-ack'};
 if(ack.requestId!==undefined&&ack.requestId!==request.id)return {ok:false,code:'stale-ack'};
 if(request.received.size!==ack.count||request.rejected)return {ok:false,code:'incomplete-transfer'};
 if(ack.protocol!==2)return {ok:true,legacy:true};
 if(ack.requestId!==request.id||!digestOK(ack.sentDigest)||!digestOK(ack.manifestDigest)||!Number.isSafeInteger(ack.manifestCount)||ack.manifestCount<ack.count)return {ok:false,code:'invalid-v2-ack'};
 return {ok:true,legacy:false};
}
export function receipts(group){const r=load(RECEIPT+group,[]);return Array.isArray(r)?r:[]}
export function recordReceipt(group,peer,manifest,at=Date.now()){
 if(!peer||!digestOK(manifest.digest)||!Number.isSafeInteger(manifest.count)||manifest.count<0)return;
 const prior=receipts(group),last=prior.find(x=>x.peer===peer);
 // Retain the full device fingerprint locally for distinguishing different copies.
 // Only the short prefix is ever exported in diagnostics.
 const r={peer,count:manifest.count,digest:manifest.digest,at:new Date(at).toISOString()};
 if(last?.digest===r.digest&&at-Date.parse(last.at)<300000)return;
 save(RECEIPT+group,[r,...prior.filter(x=>x.peer!==peer)].slice(0,20));log(group,'peer-manifest-matched',{peer,count:r.count});
}
export function markBackup(group,count,digest,complete=true){save(BACKUP+group,{at:new Date().toISOString(),count,digest,complete});log(group,complete?'backup-exported':'partial-backup-exported',{count},complete?'info':'warn')}
export function backupInfo(group){return load(BACKUP+group,null)}
export async function checkStorage({request=false}={}){
 try{
  if(request&&navigator.storage?.persist)await navigator.storage.persist();
  const persistent=await navigator.storage?.persisted?.(),estimate=await navigator.storage?.estimate?.();
  storageState={persistent:typeof persistent==='boolean'?persistent:null,usage:safeNumber(estimate?.usage),quota:safeNumber(estimate?.quota)};
  log(null,'storage-check',{state:persistent===true?'persistent':persistent===false?'best-effort':'unknown',usage:storageState.usage,quota:storageState.quota},storageState.quota&&storageState.usage/storageState.quota>.8?'warn':'info');
 }catch(e){log(null,'storage-check-failed',{code:e?.name},'warn')}
 return storageState;
}
export function storage(){return {...storageState,loggingFailed}}
export function installDiagnostics(version){
 if(typeof window==='undefined')return;
 log(null,'app-open',{version, state:navigator.onLine?'online':'offline'});
 window.addEventListener('online',()=>log(null,'network-online'));
 window.addEventListener('offline',()=>log(null,'network-offline',{},'warn'));
 window.addEventListener('pageshow',()=>log(null,'page-show'));
 document.addEventListener('visibilitychange',()=>log(null,document.visibilityState==='visible'?'app-visible':'app-hidden'));
 window.addEventListener('error',e=>log(null,'runtime-error',{code:e.error?.name||'Error'},'error'));
 window.addEventListener('unhandledrejection',e=>log(null,'promise-rejection',{code:e.reason?.name||'Error'},'error'));
 checkStorage();
}
export function calendarText(time,url,now=new Date()){
 const [hh,mm]=time.split(':').map(Number);
 if(!Number.isInteger(hh)||hh<0||hh>23||!Number.isInteger(mm)||mm<0||mm>59)throw Error('Choose a valid daily time.');
 const start=new Date(now);start.setHours(hh,mm,0,0);if(start<=now)start.setDate(start.getDate()+1);
 const end=new Date(start.getTime()+10*60000),stamp=d=>d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
 const safeUrl=String(url).split('#')[0].split('?')[0].replace(/[\r\n]/g,'');
 // UTC daily recurrence: all users who import the same file have the same window.
 return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Rally//Daily Sync//EN','CALSCALE:GREGORIAN','BEGIN:VEVENT','UID:rally-sync-'+stamp(start)+'@rally.local','DTSTAMP:'+stamp(now),'DTSTART:'+stamp(start),'DTEND:'+stamp(end),'RRULE:FREQ=DAILY','SUMMARY:Rally daily sync','DESCRIPTION:Open Rally and leave it visible for 10 minutes while peers sync.','URL:'+safeUrl,'BEGIN:VALARM','TRIGGER:PT0M','ACTION:DISPLAY','DESCRIPTION:Open Rally for the daily sync window','END:VALARM','END:VEVENT','END:VCALENDAR',''].join('\r\n');
}
async function deliverFile(filename,text,mime){
 const blob=new Blob([text],{type:mime});
 if(typeof File==='function'&&navigator.canShare?.({files:[new File([blob],filename,{type:mime})]})){
  await navigator.share({files:[new File([blob],filename,{type:mime})]});return;
 }
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
// Diagnostics export is deliberately an allow-list, not a dump of IndexedDB or
// localStorage. Only public pseudonymous identifiers and operational metadata.
const INSTALL_ID='rally-diagnostics-installation-v1';
let volatileInstallId=null;
function diagnosticId(){
 const previous=load(INSTALL_ID,null);
 if(typeof previous==='string'&&/^[a-f0-9]{24}$/.test(previous))return previous;
 if(!volatileInstallId){
  try{volatileInstallId=[...crypto.getRandomValues(new Uint8Array(12))].map(x=>x.toString(16).padStart(2,'0')).join('')}catch{return null}
 }
 save(INSTALL_ID,volatileInstallId);return volatileInstallId;
}
const bool=x=>typeof x==='boolean'?x:null;
const stamp=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;
const digest=x=>digestOK(x)?x:null;
function platformInfo(ua=''){
 // Extract only known platform/browser names and versions, not the raw UA,
 // query string, WebRTC candidate data, or device model.
 const m=String(ua),match=(re)=>m.match(re)?.[1]?.replaceAll('_','.')||null;
 let os='Unknown',osVersion=null,browser='Unknown',browserVersion=null;
 if(/iPhone|iPad|iPod/.test(m)){os='iOS/iPadOS';osVersion=match(/(?:CPU (?:iPhone )?OS|iPhone OS) ([\d_]+)/)}
 else if(/Android/.test(m)){os='Android';osVersion=match(/Android ([\d.]+)/)}
 else if(/Windows NT/.test(m)){os='Windows';osVersion=match(/Windows NT ([\d.]+)/)}
 else if(/Macintosh|Mac OS X/.test(m)){os='macOS';osVersion=match(/Mac OS X ([\d_]+)/)}
 else if(/Linux/.test(m))os='Linux';
 for(const [name,re] of [['Edge',/(?:Edg|EdgiOS|EdgA)\/([\d.]+)/],['Firefox',/(?:Firefox|FxiOS)\/([\d.]+)/],['Chrome',/(?:Chrome|CriOS)\/([\d.]+)/],['Safari',/Version\/([\d.]+).*Safari/]])if(re.test(m)){browser=name;browserVersion=match(re);break}
 return {os,osVersion,browser,browserVersion};
}
function sanitiseLog(row){
 if(!row||typeof row!=='object')return null;
 return {at:stamp(row.at),group:row.group?short(row.group):null,type:code(row.type),level:['info','warn','error'].includes(row.level)?row.level:'info',...details(row)};
}
export function diagnosticSnapshot(){
 let persisted=[],readError=null;
 try{
  const raw=localStorage.getItem(LOG);
  if(raw!==null){const parsed=JSON.parse(raw);if(!Array.isArray(parsed))throw Error('Invalid log format');persisted=parsed}
 }catch(e){readError=code(e?.name)}
 // A multiset merge preserves multiple distinct logged occurrences with the
 // same timestamp/details, while eliminating copies shared by RAM and disk.
 const a=persisted.map(sanitiseLog).filter(Boolean),b=memory.map(sanitiseLog).filter(Boolean),counts=new Map();
 for(const row of a){const k=JSON.stringify(row);counts.set(k,(counts.get(k)||0)+1)}
 const extra=[];
 for(const row of b){const k=JSON.stringify(row),n=counts.get(k)||0;if(n)counts.set(k,n-1);else extra.push(row)}
 const rows=[...a,...extra].sort((x,y)=>(x.at||'').localeCompare(y.at||''));
 return {rows,persistentCount:a.length,memoryOnlyCount:extra.length,readError,writeFailed:loggingFailed,retentionLimit:LIMIT,possibleOlderEntriesPruned:a.length>=LIMIT||b.length>=LIMIT};
}
function identityRef(p){return p&&typeof p==='object'?{player:short(p.playerId),device:short(p.deviceId)}:null}
function safePeer(p){return {peer:short(p?.peerId),connection:short(p?.connectionId),identity:identityRef(p?.identity),last:stamp(p?.last)}}
function safeHistory(row){
 return row&&typeof row==='object'?{peer:short(row.peerId),connection:short(row.connectionId),identity:identityRef(row.identity),firstAt:stamp(row.firstAt),lastAt:stamp(row.lastAt),checks:safeNumber(row.checks),received:safeNumber(row.received)}:null
}
function safeHealth(x){
 return x&&typeof x==='object'?{at:stamp(x.at),count:safeNumber(x.count),mirrored:safeNumber(x.mirrored),missing:safeNumber(x.missing),conflicts:safeNumber(x.conflicts),digest:digest(x.digest),blocked:bool(x.blocked),error:bool(x.error),witnessStored:bool(x.witnessStored),witnessLimited:bool(x.witnessLimited)}:null;
}
function safeConnection(x){
 return x&&typeof x==='object'?{online:bool(x.online),active:bool(x.active),peers:safeNumber(x.peers),failed:safeNumber(x.failed),last:stamp(x.last),hasConnectionError:!!x.error,hasHistoryError:!!x.historyError,routes:x.routes?{direct:safeNumber(x.routes.direct),relay:safeNumber(x.routes.relay),unknown:safeNumber(x.routes.unknown)}:null,onlinePeers:Array.isArray(x.onlinePeers)?x.onlinePeers.map(safePeer):[]}:null;
}
function safeBackup(x){return x&&typeof x==='object'?{at:stamp(x.at),count:safeNumber(x.count),digest:digest(x.digest),complete:bool(x.complete)}:null}
// Record-level diagnostics: never export the signed envelope, user content or group key.
// The same signed record has the same keyed digest on every device in its group.
const TRACE_LOG='rally-conflict-trace-v1',TRACE_LIMIT=1200,REPLAY_LIMIT=30000,RECORD_LIMIT=100000;
const traceMemory=[];let traceWriteFailed=false,tracePruned=false;
const knownRecordTypes=new Set('member guest session join leave schedule score match-stats override-teams finish delete-session remove-player delete-group session-policy rally-policy rally-clip fund-add fund-edit fund-void device-link device-revoke recovery-request recovery-cancel recovery-approve recovery-reject request-create request-update request-comment request-vote request-edit'.split(' '));
const recordType=x=>knownRecordTypes.has(x)?x:'unknown';
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
const enc=x=>new TextEncoder().encode(x);
async function fingerprinter(group,secret){
 const key=typeof secret==='string'&&secret.length>=16?await crypto.subtle.importKey('raw',enc(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']):null;
 const refs=new Map();
 const ref=(id,domain='record')=>{
  if(id==null)return Promise.resolve(null);
  const input=stable([domain,group,id]);
  if(!refs.has(input))refs.set(input,crypto.subtle.digest('SHA-256',enc('rally-ref-v1:'+input)).then(x=>hex(x).slice(0,32)));
  return refs.get(input);
 };
 const fingerprint=async e=>e&&key?hex(await crypto.subtle.sign('HMAC',key,enc('rally-signed-record-v1:'+stable(e)))):null;
 return {ref,fingerprint,mode:key?'hmac-sha256-full-envelope-v1':'unavailable-no-group-key'};
}
export function createReplayTrace(){
 const rows=[],last=new Map();let total=0;
 const slotKey=(field,slot)=>stable([field,slot]);
 const latest=(field,slot)=>last.get(slotKey(field,slot))?.id??null;
 function note(e,outcome,reason,{field=e.type,slot=[],previous=null,expected=null,actual=null,notable=outcome!=='applied'}={}){
  total++;
  rows[(total-1)%REPLAY_LIMIT]={id:e.id,type:e.type,clock:e.clock,outcome,reason,field,slot,previous,expected,actual,notable};
 }
 function write(e,field,slot,value,options={}){
  const key=slotKey(field,slot),prev=last.get(key),canonical=stable(value),changed=!!prev&&prev.value!==canonical;
  const reason=options.reason??(!prev?'initial-write':!changed?'repeated-value':prev.clock===e.clock?'same-clock-id-order':'later-replay-order-wins');
  note(e,'applied',reason,{field,slot,previous:prev?.id??options.previous??null,expected:options.expected??null,actual:options.actual??null,notable:options.notable??changed});
  last.set(key,{id:e.id,clock:e.clock,value:canonical});
 }
 function stats(e,session,match,patch){
  for(const x of patch.net)write(e,'net-points',[session,match,x.player],x.count);
  for(const x of patch.beers)write(e,'beer-points',[session,match,x.winner,x.hit],x.count);
 }
 return {note,write,stats,latest,snapshot:()=>({rows:total>REPLAY_LIMIT?[...rows.slice(total%REPLAY_LIMIT),...rows.slice(0,total%REPLAY_LIMIT)]:rows.slice(),total,truncated:total>rows.length})};
}
async function traceRow(fp,row){
 return {recordRef:await fp.ref(row.id),recordType:recordType(row.type),clock:safeNumber(row.clock),outcome:code(row.outcome),reason:code(row.reason),field:code(row.field),targetRef:await fp.ref([row.field,row.slot],'target'),previousRecordRef:await fp.ref(row.previous),expectedRecordRef:await fp.ref(row.expected),actualRecordRef:await fp.ref(row.actual),notable:!!row.notable};
}
const refOK=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x)?x:null;
const traceIdentity=x=>stable([x.group,x.source,x.recordRef,x.field,x.targetRef,x.outcome,x.reason,x.previousRecordRef,x.expectedRecordRef,x.actualRecordRef,x.incomingFingerprint,x.primaryFingerprint,x.journalFingerprint]);
function safeConflict(x){
 if(!x||typeof x!=='object')return null;
 return {at:stamp(x.at),group:short(x.group),source:['replay','ingest','audit'].includes(x.source)?x.source:'unknown',recordRef:refOK(x.recordRef),recordType:recordType(x.recordType),clock:safeNumber(x.clock),outcome:code(x.outcome),reason:code(x.reason),field:code(x.field),targetRef:refOK(x.targetRef),previousRecordRef:refOK(x.previousRecordRef),expectedRecordRef:refOK(x.expectedRecordRef),actualRecordRef:refOK(x.actualRecordRef),incomingFingerprint:digest(x.incomingFingerprint),primaryFingerprint:digest(x.primaryFingerprint),journalFingerprint:digest(x.journalFingerprint)};
}
function conflictSnapshot(){
 const persisted=load(TRACE_LOG,[]),a=Array.isArray(persisted)?persisted:[],items=new Map();
 for(const x of [...a,...traceMemory]){const row=safeConflict(x);if(row)items.set(traceIdentity(row),row)}
 return {rows:[...items.values()].sort((a,b)=>(a.at||'').localeCompare(b.at||'')).slice(-TRACE_LIMIT),retentionLimit:TRACE_LIMIT,possibleOlderEntriesPruned:tracePruned||items.size>=TRACE_LIMIT,writeFailed:traceWriteFailed};
}
function retainConflicts(rows){
 const existing=conflictSnapshot().rows,seen=new Set(existing.map(traceIdentity)),fresh=[];
 for(const x of rows){const row=safeConflict(x);if(!row)continue;const key=traceIdentity(row);if(!seen.has(key)){seen.add(key);fresh.push(row)}}
 if(!fresh.length)return;
 const next=[...existing,...fresh];if(next.length>TRACE_LIMIT)tracePruned=true;
 traceMemory.splice(0,traceMemory.length,...next.slice(-TRACE_LIMIT));
 if(!save(TRACE_LOG,traceMemory))traceWriteFailed=true;
}
async function batched(list,fn){
 const result=[];for(let i=0;i<list.length;i+=64)result.push(...await Promise.all(list.slice(i,i+64).map(fn)));return result;
}
export async function retainReplay(group,secret,trace){
 const fp=await fingerprinter(group,secret),snapshot=trace.snapshot(),at=new Date().toISOString();
 const rows=await batched(snapshot.rows.filter(x=>x.notable).slice(-TRACE_LIMIT),async row=>({...await traceRow(fp,row),at,group:short(group),source:'replay'}));
 retainConflicts(rows);
}
export async function retainIngest(group,secret,incidents,source='ingest'){
 if(!incidents.length)return;const fp=await fingerprinter(group,secret),at=new Date().toISOString();
 const rows=await batched(incidents.slice(-TRACE_LIMIT),async ({e,p,j,reason,outcome='rejected'})=>{
  const record=e||p||j;
  return {at,group:short(group),source,recordRef:await fp.ref(typeof record?.id==='string'?record.id:null),recordType:recordType(record?.type),clock:safeNumber(record?.clock),outcome,reason,field:'storage',incomingFingerprint:await fp.fingerprint(e),primaryFingerprint:await fp.fingerprint(p),journalFingerprint:await fp.fingerprint(j)};
 });
 retainConflicts(rows);
}
export async function recordDiagnostics(group,secret,primary,shadow,trace,{replayStatus='not-run'}={}){
 const fp=await fingerprinter(group,secret),p=new Map((primary||[]).map(e=>[e?.id,e])),j=new Map((shadow||[]).map(e=>[e?.id,e]));
 const ids=[...new Set([...p.keys(),...j.keys()])].sort(),snapshot=trace?.snapshot();
 const records=await batched(ids.slice(0,RECORD_LIMIT),async id=>{
  const a=p.get(id),b=j.get(id),item=a||b,same=!!a&&!!b&&sameEvent(a,b),primaryFingerprint=await fp.fingerprint(a);
  return {recordRef:await fp.ref(typeof id==='string'?id:null),recordType:recordType(item?.type),clock:safeNumber(item?.clock),actorDevice:typeof item?.actor==='string'&&/^[a-f0-9]{64}$/.test(item.actor)?item.actor.slice(0,16):null,primaryFingerprint,journalFingerprint:same?primaryFingerprint:await fp.fingerprint(b),copyStatus:primary===null||shadow===null?'read-incomplete':a&&b?same?'identical':'different':a?'primary-only':'journal-only'};
 });
 const replay=await batched(snapshot?.rows||[],row=>traceRow(fp,row));
 const w=witness(group),known=Array.isArray(w.ids)?w.ids:[],missingWitnessRefs=primary!==null&&shadow!==null?await batched(known.filter(id=>!p.has(id)&&!j.has(id)),id=>fp.ref(id)):null;
 const counts={identical:0,different:0,'primary-only':0,'journal-only':0,'read-incomplete':0};for(const row of records)counts[row.copyStatus]++;
 return {fingerprintMode:fp.mode,recordRefMode:'sha256-group-and-record-id-128-v1',primaryRead:primary!==null,journalRead:shadow!==null,uniqueRecords:ids.length,recordLimit:RECORD_LIMIT,inventoryTruncated:ids.length>records.length,copyCounts:counts,missingWitnessRefs,witnessIdsTruncated:!!w.truncated,replayStatus,replayOrder:'logical-clock-then-event-id',replayDecisions:snapshot?.total??0,replayTruncated:snapshot?.truncated??false,replayLimit:REPLAY_LIMIT,records,replay};
}

export function buildSyncReport({version,buildDate,device,activeGroup,networkMode,groups=[],histories=[],connections=[],readErrors=[],catalogComplete=true,historyComplete=true,recordReports=[]}={}){
 const conflicts=conflictSnapshot(),recordReportsById=new Map(recordReports.map(x=>[x.group,x.report])),snapshot=diagnosticSnapshot(),nav=globalThis.navigator||{},store=storage(),ids=new Set(),byGroup=new Map(),byHistory=new Map(),byConnection=new Map();
 for(const g of groups){if(typeof g?.id!=='string')continue;ids.add(g.id);byGroup.set(g.id,g)}
 for(const x of histories){if(typeof x?.group!=='string')continue;ids.add(x.group);byHistory.set(x.group,x.rows)}
 for(const x of connections){if(typeof x?.group!=='string')continue;ids.add(x.group);byConnection.set(x.group,x.state)}
 for(const id of missingGroups([...byGroup.keys()]))ids.add(id);
 if(typeof activeGroup==='string')ids.add(activeGroup);
 const reportGroups=[...ids].sort().map(id=>{
  const g=byGroup.get(id),w=witness(id);
  const rows=byHistory.get(id);
  return {group:short(id),recordDiagnostics:recordReportsById.get(id)||null,catalogPresent:g?.catalogPresent===true?true:catalogComplete?false:null,demo:bool(g?.demo),deleted:bool(g?.deleted),localRecordCount:safeNumber(g?.localRecordCount),journalRecordCount:safeNumber(g?.journalRecordCount),health:safeHealth(health(id)),witness:{count:safeNumber(w.count),digest:digest(w.digest),digestCount:safeNumber(w.digestCount),truncated:bool(w.truncated),at:stamp(w.at)},lastBackup:safeBackup(backupInfo(id)),connection:safeConnection(byConnection.get(id)),receipts:receipts(id).filter(x=>x&&typeof x==='object').map(x=>({peer:short(x.peer),count:safeNumber(x.count),digest:digest(x.digest),at:stamp(x.at)})),syncHistory:Array.isArray(rows)?rows.map(safeHistory).filter(Boolean):[],historyAvailable:byHistory.has(id)?Array.isArray(rows):historyComplete,historyLimit:500,historyLimitReached:Array.isArray(rows)&&rows.length>=500};
 });
 const errors=readErrors.filter(x=>x&&typeof x==='object').map(x=>({stage:code(x.stage),group:x.group?short(x.group):null,code:code(x.code)}));
 if(snapshot.readError)errors.push({stage:'diagnostic-log',group:null,code:snapshot.readError});
 return {format:'rally-sync-report-v2',version:code(version),buildDate:typeof buildDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(buildDate)?buildDate:null,exportedAt:new Date().toISOString(),installation:diagnosticId(),device:short(device),activeGroup:short(activeGroup),environment:{...platformInfo(nav.userAgent),online:bool(nav.onLine),standalone:!!(nav.standalone||globalThis.matchMedia?.('(display-mode: standalone)')?.matches),timezoneOffsetMinutes:new Date().getTimezoneOffset(),connectionMode:['off','public','custom'].includes(networkMode)?networkMode:'unknown'},storage:{persistent:bool(store.persistent),usage:safeNumber(store.usage),quota:safeNumber(store.quota),loggingFailed:!!store.loggingFailed},coverage:{groupCatalogComplete:!!catalogComplete,historyReadComplete:!!historyComplete,diagnosticRetentionLimit:snapshot.retentionLimit,possibleOlderEntriesPruned:snapshot.possibleOlderEntriesPruned,diagnosticEntries:snapshot.rows.length,memoryOnlyEntries:snapshot.memoryOnlyCount,diagnosticWriteFailed:snapshot.writeFailed,groups:reportGroups.length,logOnlyGroups:new Set(snapshot.rows.filter(x=>x.group&&!reportGroups.some(g=>g.group===x.group)).map(x=>x.group)).size,historyEntries:reportGroups.reduce((n,g)=>n+g.syncHistory.length,0),recordFingerprints:reportGroups.reduce((n,g)=>n+(g.recordDiagnostics?.records.filter(r=>r.primaryFingerprint||r.journalFingerprint).length||0),0),recordInventoryEntries:reportGroups.reduce((n,g)=>n+(g.recordDiagnostics?.records.length||0),0),replayDecisions:reportGroups.reduce((n,g)=>n+(g.recordDiagnostics?.replay.length||0),0),conflictHistoryEntries:conflicts.rows.length,conflictHistoryRetentionLimit:conflicts.retentionLimit,conflictHistoryMayBePruned:conflicts.possibleOlderEntriesPruned,conflictHistoryWriteFailed:conflicts.writeFailed},readErrors:errors,groups:reportGroups,logs:snapshot.rows,conflictHistory:conflicts.rows};
}
export function syncReportFile(report){
 const at=report.exportedAt.replace(/[^0-9]/g,'').slice(0,14),tag=report.installation?.slice(0,8)||report.device||'device';
 return {filename:'Rally_Sync_Logs_'+tag+'_'+at+'.json',text:JSON.stringify(report,null,2)};
}
function reportShareFile(data){return typeof File==='function'?new File([data.text],data.filename,{type:'application/json'}):null}
function canShareReport(data){try{const f=reportShareFile(data);return !!(f&&navigator.canShare?.({files:[f]})&&navigator.share)}catch{return false}}
function downloadReport(data){
 const blob=new Blob([data.text],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=data.filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export function createUI(React){
 const h=React.createElement,{useState,useEffect,useRef}=React;
 function useGuard(){const[,set]=useState(0);useEffect(()=>subscribe(()=>set(x=>x+1)),[])}
 const button=(label,fn,disabled=false)=>h('button',{className:'btn secondary',type:'button',onClick:fn,disabled},label);
 const date=t=>t?new Date(t).toLocaleString():'Not yet';
 function Banner({group,onOpen}){
  useGuard();const s=health(group);
  if(!s?.blocked&&!s?.error)return null;
  return h('div',{className:'lineup-conflict rally-guard-banner',role:'alert'},h('div',null,h('strong',null,'Data integrity warning'),h('p',null,'Records may be missing or damaged. New edits are paused until Rally can verify or recover them.'),button('Open data health',onOpen)));
 }
 function CatalogBanner({groups}){useGuard();const missing=missingGroups(groups);return missing.length?h('div',{className:'lineup-conflict rally-guard-banner',role:'alert'},h('div',null,h('strong',null,'Previously known group data is missing'),h('p',null,'Rejoin with an invitation and sync with another member, or restore a private backup.'))):null}
 function ExportSyncLogs({collect}){
  const [busy,setBusy]=useState(false),[prepared,setPrepared]=useState(null),[message,setMessage]=useState('');
  const pending=useRef(false);
  async function prepare(){
   if(pending.current)return;pending.current=true;setBusy(true);setMessage('');setPrepared(null);
   try{
    const report=await collect(),data=syncReportFile(report);
    setPrepared({data,coverage:report.coverage,errors:report.readErrors.length});
    if(!canShareReport(data)){try{downloadReport(data);setMessage('Download requested. Use Download JSON if needed.')}catch{setMessage('Report ready. Tap Download JSON.')}} 
    else setMessage('Report ready. Tap Share report to send it to the developer.');
   }catch{setMessage('Could not prepare the report. Please retry.')}finally{pending.current=false;setBusy(false)}
  }
  async function share(){
   if(!prepared)return;
   try{const f=reportShareFile(prepared.data);if(!f)throw Error('Sharing unavailable');await navigator.share({files:[f],title:'Rally sync diagnostics'});setMessage('Share dialog completed.')}
   catch(e){setMessage(e?.name==='AbortError'?'Share cancelled. Your report is still ready.':'Sharing unavailable. Use Download JSON instead.')}
  }
  function download(){if(!prepared)return;try{downloadReport(prepared.data);setMessage('Download requested.')}catch{setMessage('Could not download the report. Try sharing instead.')}}
  return h('div',{className:'rally-sync-export'},
   button(busy?'Preparing all sync logs…':'Export all sync logs',prepare,busy),
   h('p',{className:'tiny'},'One developer report for this device: all retained groups, logs, record fingerprints and conflict decisions. No scores, private keys, invites or TURN credentials.'),
   prepared&&h('div',{className:'sync-export-ready'},h('p',{className:'tiny'},prepared.coverage.diagnosticEntries+' diagnostic events · '+prepared.coverage.historyEntries+' sync-history entries · '+prepared.coverage.groups+' groups · '+prepared.coverage.recordFingerprints+' record fingerprints · '+prepared.coverage.conflictHistoryEntries+' retained conflict decisions'),
    prepared.errors>0&&h('p',{className:'warning-text',role:'status'},'Some storage reads failed. Available logs are included; the report lists what could not be read.'),
    (prepared.coverage.diagnosticWriteFailed||prepared.coverage.conflictHistoryWriteFailed)&&h('p',{className:'warning-text'},'Persistent logging failed earlier. The report also includes recoverable in-memory logs.'),
    (prepared.coverage.possibleOlderEntriesPruned||prepared.coverage.conflictHistoryMayBePruned)&&h('p',{className:'tiny'},'Older diagnostic entries may have aged out of the retained log.'),
    h('div',{className:'two-buttons'},canShareReport(prepared.data)&&button('Share report',share),button('Download JSON',download))),
   message&&h('p',{className:'tiny',role:'status'},message));
 }
 function Diagnostics({group,onAudit,onBackup,onSync,onMedia}){
  useGuard();
  const [busy,setBusy]=useState(''),[message,setMessage]=useState(''),[filter,setFilter]=useState('all'),[time,setTime]=useState('20:00'),[awake,setAwake]=useState(false),[media,setMedia]=useState(null),lock=useRef(null),timer=useRef(null);
  const id=group.id,s=health(id),store=storage(),rows=logs(id),r=receipts(id),last=r[0],full=s?.digest?r.filter(x=>x.digest===s.digest&&x.count===s.count):[],backup=backupInfo(id),shown=rows.filter(x=>filter==='all'||x.level!=='info').slice(0,50);
  useEffect(()=>{
   // Estimates refresh only while sync activity/settings are open and visible.
   let active=true,busy=false;
   async function refresh(){
    if(!active||busy||document.visibilityState==='hidden')return;
    busy=true;try{await checkStorage()}finally{busy=false}
   }
   void refresh();const storageTimer=setInterval(refresh,60000);
   window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
   return()=>{
    active=false;clearInterval(storageTimer);window.removeEventListener('focus',refresh);
    document.removeEventListener('visibilitychange',refresh);
    clearTimeout(timer.current);lock.current?.release().catch(()=>{});
   };
  },[]);
  async function action(name,fn){if(busy)return;setBusy(name);setMessage('');try{await fn()}catch(e){setMessage(e?.name==='AbortError'?'Cancelled.':e?.message||'Operation failed.')}finally{setBusy('')}}
  async function hold(){
   if(awake){clearTimeout(timer.current);await lock.current?.release();setAwake(false);return}
   if(!navigator.wakeLock?.request)throw Error('Screen wake lock is unavailable. Keep the app visible manually.');
   const w=await navigator.wakeLock.request('screen');lock.current=w;setAwake(true);w.addEventListener('release',()=>setAwake(false));onSync();
   timer.current=setTimeout(()=>{w.release().catch(()=>{});setAwake(false)},600000);
  }
  return h('section',{className:'activity-section rally-guard'},
   h('div',{className:'row-space'},h('h3',null,'Data health'),h('span',{className:'pill '+(s&&!s.blocked&&!s.error?'green':'')},s?.blocked||s?.error?'Needs attention':s?'Checked':'Checking…')),
   h('div',{className:'rally-guard-grid'},
    h('div',null,h('span',{className:'tiny'},'Verified local records'),h('strong',null,s?.count??'—')),
    h('div',null,h('span',{className:'tiny'},'Local journal copies'),h('strong',null,s?.mirrored??'—')),
    h('div',null,h('span',{className:'tiny'},'Peers matching current records'),h('strong',null,full.length)),
    h('div',null,h('span',{className:'tiny'},'Missing / conflicting'),h('strong',null,(s?.missing||0)+(s?.conflicts||0)))),
   s?.blocked&&h('p',{className:'warning-text',role:'alert'},'Possible data loss or conflict. Edits are blocked; sync or restore a verified backup. Existing records are not deleted.'),
   s?.error&&h('p',{className:'warning-text'},'Local integrity check failed. Retry and check device storage.'),
   s?.witnessStored===false&&h('p',{className:'warning-text'},'Independent record-count witness could not be saved. Export a backup.'),
   s?.witnessLimited&&h('p',{className:'tiny'},'The independent ID witness reached its capacity; count checks still apply.'),
   h('p',{className:'tiny'},'Last integrity check: '+date(s?.at)+' · Last exact peer match: '+date(last?.at)),
   !group.demo&&h('p',{className:'tiny'},full.length?'A verified member device recently reported the identical signed record set. This is historical evidence, not a guarantee its copy still exists.':'No authenticated peer is known to have the complete current record set. Keep another device online and sync.'),
   h('p',{className:store.persistent===true?'tiny':'warning-text',title:'Estimated browser-site storage on this device, not total phone free space.'},'Browser storage: '+(store.persistent===true?'Persistence granted':store.persistent===false?'Best effort — browser may evict data':'Persistence status unavailable')+(' · '+formatStorageUsage(store))+'.'),
   store.quota&&store.usage!==null&&store.usage/store.quota>.8&&h('p',{className:'warning-text'},'Storage is nearly full. Export records and important video clips outside Rally before continuing.'),
   h('div',{className:'two-buttons'},button(busy==='audit'?'Checking…':'Verify & repair records',()=>action('audit',async()=>{await onAudit();setMessage('Integrity check finished. Review data health above.')}),!!busy),button('Protect browser storage',()=>action('storage',()=>checkStorage({request:true})),!!busy)),
   h('p',{className:'tiny'},'Last backup export: '+date(backup?.at)+(backup?.complete===false?' (partial)':'')+'. A backup is useful only if saved outside Rally. Group backups contain signed records and the private invitation, not video files or your private identity key.'),
   h('div',{className:'two-buttons'},button('Export group backup',()=>action('backup',onBackup),!!busy),button('Verify retained videos',()=>action('media',async()=>{const v=await onMedia();setMedia(v)}),!!busy)),
   media&&h('p',{className:media.corrupt?'warning-text':'tiny'},media.verified+' verified local videos · '+media.missing+' unavailable on this device · '+media.corrupt+' damaged. Damaged clips are kept until a verified replacement arrives.'),
   h('div',{className:'rally-guard-divider'}),
   h('h3',null,'Daily sync window'),h('p',{className:'tiny'},'Create one recurring calendar reminder and share the same file with every member. Open Rally and keep it visible for 10 minutes; a PWA cannot reliably launch itself on a timer.'),
   h('label',null,'Daily start time (your local time)',h('input',{type:'time',value:time,onChange:e=>setTime(e.target.value)})),
   h('div',{className:'two-buttons'},button('Calendar reminder (.ics)',()=>action('calendar',()=>deliverFile('Rally_Daily_Sync.ics',calendarText(time,location.href),'text/calendar')),!!busy),button(awake?'Release screen wake lock':'Keep screen awake 10 min',()=>action('awake',hold),!!busy)),
   message&&h('p',{role:'status',className:'muted'},message),
   h('div',{className:'rally-guard-divider'}),h('div',{className:'row-space'},h('h3',null,'Diagnostic log'),h('span',{className:'tiny'},rows.length+' entries')),
   store.loggingFailed&&h('p',{className:'warning-text'},'Persistent diagnostics storage failed. Export logs before closing this app.'),
   h('div',{className:'two-buttons'},h('select',{'aria-label':'Filter diagnostic log',value:filter,onChange:e=>setFilter(e.target.value)},h('option',{value:'all'},'All events'),h('option',{value:'errors'},'Warnings & errors')),button('Export current group log',()=>action('log',()=>deliverFile('Rally_Diagnostics.json',JSON.stringify({format:'rally-diagnostics-v1',version:'1.23.3',exportedAt:new Date().toISOString(),records:s||null,storage:store,logs:rows},null,2),'application/json')),!!busy)),
   h('p',{className:'tiny'},'Local log only. Includes counts, timestamps, short peer IDs and error types; no scores, messages, private keys, invitation details or TURN credentials. Recent '+LIMIT+' events retained.'),
   shown.length?h('div',{className:'rally-guard-log'},shown.map((x,i)=>h('div',{key:x.at+':'+i,className:'guard-log-row'},h('span',{className:'tiny'},date(x.at)),h('strong',{className:x.level==='error'||x.level==='warn'?'warning-text':''},x.type.replaceAll('-',' ')),h('span',{className:'tiny'},Object.entries(x).filter(([k])=>!['at','group','type','level'].includes(k)) .map(([k,v])=>k+': '+(['bytes','quota','usage'].includes(k)?formatStorageMB(v):v)).join(' · '))))):h('p',{className:'tiny'},'No matching diagnostics yet.'));
 }
 return {Banner,CatalogBanner,Diagnostics,ExportSyncLogs};
}
