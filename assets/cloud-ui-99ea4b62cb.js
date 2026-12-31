import {createSession,storageKey} from './cloud-4a42faf683.js';
const friendly=e=>e.constructor===Error && /^[A-Z].*[.!]$/.test(e.message)?e.message:'Cloud check failed. Check the connection or pairing code. Local play is available.';
export function createUI(React,{load,put,groupAt,transaction,read,merge,valid,model,member,busy,health,log}){
 const h=React.createElement, {useState,useRef,useEffect}=React;
 function useCloud(group,me,events,activeMember,refresh,notify){
   const gid=group?.id, id=me?.id, scope=gid+':'+id;
   const ref=useRef(null), [state,set]=useState({}), latest=useRef(null);
   latest.current={refresh,notify};
   useEffect(()=>{
     if(!gid||!id||group?.demo||!me.priv||!activeMember){ref.current=null;set({});return}
     let live=true, service, records, members, running=false, retryAt=0, failures=0, controller;
     const update=(patch)=>{if(live)set(s=>({...s,scope,info:service?.info,...patch}))};
     const active=device=>{const player=member(members,device);return player?members.players[player].name:null};
     async function guard(){
       if(!live||busy(gid))throw Error('Cloud paused during group changes or recovery.');
       const current=await groupAt(gid);
       if(!current||current.deleted||current.demo||current.secret!==group.secret||(await load('identity'))?.id!==id)throw Error('Group or identity changed. Reopen Rally.');
       const status=health(gid);
       if(status?.blocked||status?.error)throw Error('Check Data health before continuing cloud sync.');
     }
     async function call(req){
       if(!live)throw Error('Group closed.');
       controller=new AbortController();
       const t=setTimeout(()=>controller.abort(),15000);
       try{return await fetch(req,{signal:controller.signal})}finally{clearTimeout(t)}
     }
     async function changed(){
       await latest.current.refresh(gid);
       latest.current.notify(gid);
       records=await read(gid); members=model(records);
     }
     async function run(action='sync',arg,manual=true){
       if(!live||running||!service)return;
       if(!manual && (Date.now()<retryAt||document.hidden||!navigator.onLine))return;
       if(action==='sync'&&!service.info.enabled)return;
       running=true;
       update({working:true,error:''});
       let follow=false;
       try{
         await guard();
         const key=storageKey(gid,id);
         // Reload before each operation so other tabs can pause sync or rotate keys.
         const execute=async()=>{
           records=await read(gid);members=model(records);
           if(!active(id))throw Error('This device is no longer active.');
           service=await open();
           if(action==='sync'&&!service.info.enabled)return;
           const result=await service[action](arg);
           if(action==='sync'){
             log(gid,'cloud-synced',{added:result.added,count:result.sent});
             update({result:result.added+' downloaded · '+result.sent+' uploaded'});
           }
           failures=retryAt=0;
           follow=['activate','accept','enable','revoke'].includes(action)&&service.info.enabled;
           return result;
         };
         return navigator.locks?await navigator.locks.request(key,execute):await execute();
       }catch(e){
         if(action==='sync'){
           retryAt=Date.now()+Math.min(900000,30000*2**Math.min(5,failures++));
           log(gid,'cloud-check-failed',{code:e.name},'warn');
         }
         update({error:friendly(e)});
       }finally{
         running=false;
         update({working:false});
         if(follow)void run();
       }
     }
     const open=()=>createSession({group,me,active,guard,read:async()=>records,valid:e=>valid(e,gid),merge:(batch,out)=>merge(gid,batch,out),
       refresh:changed,call,store:{load,save:(key,value)=>transaction(async()=>{
         if(!live||!(await groupAt(gid))||(await load('identity'))?.id!==id)throw Error('Group or identity changed.');
         await put(key,value);
       })}});
     const auto=()=>run('sync',undefined,false);
     ref.current={scope,auto,run};
     set({scope});
     open().then(s=>{if(live){service=s;update({sql:s.sql});auto()}}).catch(()=>update({error:'Cloud settings unavailable. Reopen Rally to retry.'}));
     const timer=setInterval(auto,60000);
     window.addEventListener('online',auto);document.addEventListener('visibilitychange',auto);
     return ()=>{live=false;controller?.abort();clearInterval(timer);window.removeEventListener('online',auto);document.removeEventListener('visibilitychange',auto);ref.current=null};
   },[scope,!!group?.demo,!!me?.priv,activeMember]);
   useEffect(()=>{
     if(!state.info?.enabled||scope!==state.scope)return;
     const t=setTimeout(()=>ref.current?.auto(),3000);
     return ()=>clearTimeout(t);
   },[scope,events]);
   return state.scope===scope && ref.current?.scope===scope?{...state,run:ref.current.run}:null;
 }
 function Code({title,value}){
   const [label,set]=useState('Copy');
   return h('div',{className:'rc-code'},h('label',null,title,h('textarea',{readOnly:true,value,rows:3,onFocus:e=>e.target.select()})),
    h('button',{type:'button',className:'text-button',onClick:async()=>{try{await navigator.clipboard.writeText(value);set('Copied')}catch{set('Select the text above to copy')}}},label));
 }
 function Panel({cloud,admin}){
   const [entry,edit]=useState(''), [person,show]=useState(null), [reply,send]=useState('');
   if(!cloud)return null;
   const {info:p,sql,working,run,error,result}=cloud;
   const button=(name,fn,primary=false)=>h('button',{type:'button',className:'btn '+(primary?'primary':'secondary'),disabled:working,onClick:fn},name);
   const note=s=>h('p',{className:'tiny'},s);
   const input=label=>h('label',null,label,h('textarea',{rows:3,maxLength:50000,value:entry,autoCapitalize:'none',spellCheck:false,onChange:e=>{edit(e.target.value);show(null);send('')}}));
   return h('details',{className:'rc-panel'},
    h('summary',null,'Cloud sync',h('span',{'aria-live':'polite'},working?'Checking…':error?'Needs attention':p?.enabled?'On':p?.paired?'Paused':'Off')),
    h('div',{className:'rc-options'},
     note('Cloud sync saves encrypted group records on Cloudflare so devices can catch up at different times. Peer sync continues separately. Videos and private keys stay off the server.'),
     p?.last&&note('Last cloud sync · '+new Date(p.last).toLocaleString()),
     result&&note(result),
     error&&h('p',{className:'warning-text',role:'alert'},error),
     p?.paired&&h(React.Fragment,null,
       p.enabled&&button('Sync cloud now',()=>run(),true),
       button(p.enabled?'Pause cloud sync':'Resume cloud sync',()=>run('enable',!p.enabled)),
       note('Pausing stops cloud transfers on this device. Stored cloud records remain.')),
     p&&!p.paired&&admin&&h('details',null,h('summary',null,'Set up as group owner'),
       note('Run this once in the rally-sync-db console after verifying this is the owner’s device. It contains only public identifiers.'),
       h(Code,{title:'Enrollment SQL',value:sql}),
       note('Use a test group first. Keep the original owner device. Current backups exclude cloud keys. Enabling sends the complete signed group history in encrypted form.'),
       button('Enable cloud sync',()=>run('activate'),true)),
     p&&!p.owner&&h('details',null,h('summary',null,p.paired?'Renew device approval':'Connect as a player'),
       note('First sync with the owner by peer sync. Send your request privately to the owner. Pairing codes expire in 24 hours.'),
       button(p.request?'Replace pairing request':'Create pairing request',()=>run('request')),
       p.request&&h(React.Fragment,null,h(Code,{key:p.request,title:'Request for owner',value:p.request}),input('Paste owner approval'),
         note('Connecting shares your encrypted group history and downloads missing records.'),
         button('Connect and sync',()=>run('accept',entry),true))),
     p?.owner&&h(React.Fragment,null,h('details',null,h('summary',null,'Approve a device'),
       note('Wait for the first upload. Verify the request with the player before sharing approval.'),
       input('Paste player request'),
       button('Check request',async()=>show(await run('inspect',entry))),
       person&&!reply&&button('Approve '+person.name+' · '+person.id.slice(-8),async()=>{const code=await run('approve',entry);if(code)send(code)},true),
       reply&&h(Code,{key:reply,title:'Send this approval back to the player',value:reply})),
       p.devices.length>0&&h('details',null,h('summary',null,'Cloud devices ('+p.devices.length+')'),
         note('Cloud access is separate from peer membership. Revoke any device removed from Rally.'),
         p.devices.map(d=>h('div',{key:d.id},button('Revoke '+d.name+' · '+d.id.slice(-8),()=>{
           if(confirm('Permanently revoke this device’s cloud access? Other players will need fresh approvals. Previously downloaded records remain.'))run('revoke',d.id);
         })))))));
 }
 return {useCloud,Panel};
}
