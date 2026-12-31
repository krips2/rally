import {createSession,storageKey} from './cloud-2864fa57bd.js';
const friendly=e=>e.constructor===Error && /^[A-Z].*[.!]$/.test(e.message)?e.message:'Cloud check failed. Check the connection or pairing code. Local play is available.';
export function createUI(React,{load,put,groupAt,transaction,read,merge,valid,model,member,busy,health,log,canManage}){
 const h=React.createElement, {useState,useRef,useEffect}=React;
 function useCloud(group,me,events,activeMember,refresh,notify,manualOnly=false){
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
       if(action==='sync'&&service.canEnroll&&!service.info.paired)return;
       running=true;
       update({working:true,error:''});
       let follow=false;
       try{
         const pausing=action==='cancel';
         if(!pausing)await guard();
         const key=storageKey(gid,id);
         // Reload before each operation so other tabs can pause sync or rotate keys.
         const execute=async()=>{
           if(!pausing||action==='cancel'){records=await read(gid);members=model(records)}
           if(!pausing&&!active(id))throw Error('This device is no longer active.');
           service=await open();
           if(action==='sync'&&service.canEnroll&&!service.info.paired)return;
           const result=await service[action](arg);
           if(action==='sync'&&(result.waiting||result.off))update({result:''});
           else if(action==='sync'){
             log(gid,'cloud-synced',{added:result.added,count:result.sent});
             update({result:result.issue||result.added+' downloaded · '+result.sent+' uploaded'});
           }
           failures=retryAt=0;
           follow=(action==='join'&&result===true||['activate','accept','enable','revoke'].includes(action))&&service.info.enabled&&(!manualOnly||action!=='enable');
           return action==='accept'?true:result;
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
     const open=()=>createSession({group,me,active,guard,refreshMembers:async()=>{records=await read(gid);members=model(records)},
       removed:device=>!!members?.keyPlayers?.[device]&&!members.deleted&&!members.activeDevices?.[device],read:async()=>records,valid:e=>valid(e,gid),merge:(batch,out)=>merge(gid,batch,out),
       refresh:changed,call,store:{load,save:(key,value)=>transaction(async()=>{
         if(!live||!(await groupAt(gid))||(await load('identity'))?.id!==id)throw Error('Group or identity changed.');
         await put(key,value);
       })}});
     const auto=()=>{if(!manualOnly)void run('sync',undefined,false)};
     ref.current={scope,auto,run};
     set({scope});
     open().then(s=>{if(live){service=s;update({approval:s.approval,canEnroll:s.canEnroll});auto()}}).catch(()=>update({error:'Cloud settings unavailable. Reopen Rally to retry.'}));
     if(manualOnly)return ()=>{live=false;controller?.abort();ref.current=null};
     const timer=setInterval(auto,60000);
     window.addEventListener('online',auto);document.addEventListener('visibilitychange',auto);
     return ()=>{live=false;controller?.abort();clearInterval(timer);window.removeEventListener('online',auto);document.removeEventListener('visibilitychange',auto);ref.current=null};
   },[scope,!!group?.demo,!!me?.priv,activeMember,manualOnly]);
   useEffect(()=>{
     if(manualOnly||(!state.info?.enabled&&!state.info?.waiting)||scope!==state.scope)return;
     const t=setTimeout(()=>ref.current?.auto(),3000);
     return ()=>clearTimeout(t);
   },[scope,events]);
   return state.scope===scope && ref.current?.scope===scope?{...state,run:ref.current.run}:null;
 }
 const el=(tag,cls,...children)=>h(tag,{className:cls},...children);
 const note=msg=>el('p','cs-note',msg);
 function Icon({name='cloud'}){
   const paths={
     cloud:'M6 18h12a4.5 4.5 0 0 0 .2-9A6.5 6.5 0 0 0 5.6 8 5 5 0 0 0 6 18Z',
     arrow:'m9 6 6 6-6 6',
     back:'m15 6-6 6 6 6',
     lock:'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4 M12 15v2',
 
   };
   return h('svg',{width:20,height:20,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.9,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:paths[name]}));
 }
 const status=p=>p?.waiting?'Connecting':p?.enabled?'On':'Off';
 const badge=p=>el('span','cs-badge'+(p?.enabled?' cs-on':''),status(p));
 function Entry({cloud,group,onOpen}){
   return h('button',{type:'button',className:'cs-entry',onClick:onOpen},
     el('span','cs-symbol',h(Icon)),el('span','cs-label',h('strong',null,'Cloud sync'),h('small',null,group.name)),
     cloud?.info?badge(cloud.info):h('small',null,cloud?.error?'Check':'…'),h(Icon,{name:'arrow'}));
 }
 function Copy({value,label}){
   const [copied,set]=useState(false),[show,reveal]=useState(false);
   return el('div','cs-copy',
    h('button',{type:'button',className:'btn secondary',onClick:async()=>{
     try{await navigator.clipboard.writeText(value);set(true)}catch{reveal(true)}
    }},copied?'Copied ✓':label),
    h('button',{className:'cs-link',type:'button','aria-expanded':show,onClick:()=>reveal(!show)},show?'Hide code':'Show code'),
    show&&h('textarea',{readOnly:true,'aria-label':label,rows:3,value,onFocus:e=>e.target.select()}));
 }
 function Setup({cloud,group,admin,me}){
   const {info:p,working,run,approval,canEnroll}=cloud;
   const [page,go]=useState('home'),[entry,edit]=useState(''),[person,show]=useState(null),[reply,send]=useState('');
   const button=(name,fn,kind='primary',disabled=false)=>h('button',{type:'button',disabled:working||disabled,className:kind==='link'?'cs-link':'btn '+kind,onClick:fn},name);
   const change=to=>{go(to);edit('');show(null);send('')};
   const input=label=>h('label',{className:'cs-input'},label,h('textarea',{rows:2,maxLength:50000,value:entry,autoCapitalize:'none',autoComplete:'off',spellCheck:false,onChange:e=>{edit(e.target.value);show(null);send('')}}));
   const copy=(value,label)=>h(Copy,{key:value,label,value});
   const back=button('Back',()=>change('home'),'link');
   if(!p.owner&&(!admin||p.managed||p.paired||(!canEnroll&&!approval)))return el('div','cs-step',
     h('strong',null,p.waiting?'Connecting automatically':p.enabled?'Cloud sync is on':'Cloud sync is off'),
     note(p.waiting?'Rally will finish connecting after the owner next syncs this group. You can keep playing.':
       p.enabled?'The group owner manages cloud sync. Rally syncs automatically while this group is open.':
       'The group owner manages cloud sync. Rally will connect automatically when it’s on.'),
     p.enabled&&p.last&&note('Last cloud sync · '+new Date(p.last).toLocaleString()),
     p.enabled&&cloud.result&&note(cloud.result));
   if(!p.paired)return el('div','cs-step',
     h('strong',null,canEnroll?'Turn on cloud sync for '+group.name+'?':'Approve this older group'),
     canEnroll?note('This turns on cloud sync for all active members. Players connect automatically when they open this group.'):
       h(React.Fragment,null,note('This older group has no recorded creator. The intended owner needs one-time approval from the Rally administrator.'),
       copy(approval,'Copy approval request')),
     note('Rally shares encrypted group history. Turning sync off later keeps existing records.'),
     button(canEnroll?'Turn on cloud sync':'Turn on after approval',()=>run('activate')));
   if(p.owner&&page==='approve')return el('div','cs-step',
     h('strong',null,'Approve a player'),
     reply?h(React.Fragment,null,note('Send this approval privately to '+person.name+'. Only their requesting device can use it.'),copy(reply,'Copy approval'),button('Done',()=>change('home'))):
      h(React.Fragment,null,note('Only use a request from a player on an older version of Rally.'),input('Paste player request'),
       !person?button('Check request',async()=>show(await run('inspect',entry.trim())),'secondary',!entry.trim()):
       h(React.Fragment,null,note('Confirm this device with '+person.name+' before sharing the group history.'),button('Approve '+person.name+' · '+person.id.slice(-8),async()=>{const code=await run('approve',entry.trim());if(code)send(code)})),back));
   if(p.owner&&page==='devices')return el('div','cs-step',
      h('strong',null,'Approved devices'),
      note('When you sync, Rally revokes devices that have been removed from the group.'),
      ...p.devices.map(d=>h('div',{key:d.id,className:'cs-device'},el('span','cs-label',h('strong',null,d.name),h('small',null,'Device · '+d.id.slice(-8))),
       button('Revoke',()=>{if(confirm('Permanently revoke cloud access for '+d.name+' in '+group.name+'? Other players will reconnect automatically on updated apps. Previously downloaded records remain.'))run('revoke',d.id)},'link'))),
      !p.devices.length&&note('No other devices have access.'),back);
   return el('div','cs-step',
     p.last&&note('Last cloud sync · '+new Date(p.last).toLocaleString()),
     cloud.result&&note(cloud.result),
     p.enabled?button('Sync now',()=>run(),'secondary'):note('Cloud sync is off for the whole group. Existing records stay in the cloud.'),
     p.enabled&&note('Cloud sync is on for all active members. Keep opening this group to connect new players automatically.'),
     p.enabled&&button('Pair an older app',()=>change('approve'),'link'),
     p.owner&&p.devices.length>0&&button('Manage devices ('+p.devices.length+')',()=>change('devices'),'link'));
 }
 function GroupRow({group,cloud,current,me,admin,expanded,select,duplicate}){
   const p=cloud?.info,busy=cloud?.working;
   const [role,setRole]=useState(null);
   useEffect(()=>{
     if(current||!expanded||p?.paired)return;
     let alive=true;
     setRole(null);
     read(group.id).then(items=>{
       const m=model(items),who=member(m,me.id);
       if(alive)setRole(who?(canManage(group.id,m.players,who)?'admin':'player'):'inactive');
     }).catch(()=>{if(alive)setRole('error')});
     return ()=>{alive=false};
   },[current,expanded,group.id,me.id,p?.paired]);
   const name=group.name+(duplicate?' · '+group.id.slice(-6).toUpperCase():'');
   const sub=busy?'Working…':cloud?.error?'Needs attention':!p?'Checking…':
     status(p);
   const title=el('span','cs-label',h('strong',null,name),h('small',null,current?'Current group · '+sub:sub));
   const connected=!!p?.owner;
   const setup=!!p&&!p.paired&&!p.managed&&(cloud.canEnroll||!!cloud.approval)&&(!current||admin);
   const choice=()=>connected?cloud.run('enable',!p.enabled):select();
   return el('div','cs-item'+(expanded?' cs-open':''),
     el('div','cs-row',
       h('button',{className:'cs-name',type:'button','aria-expanded':expanded,onClick:select},
        el('span','cs-avatar'+(p?.enabled?' cs-active':''),Array.from(group.name.trim())[0]?.toUpperCase()||'•'),title),
       connected?h('button',{type:'button',role:'switch',className:'cs-switch','aria-label':'Cloud sync for '+name,'aria-checked':!!p.enabled,disabled:busy,onClick:choice},h('span',null)):
       setup&&h('button',{type:'button',className:'cs-setup',onClick:select,'aria-expanded':expanded,'aria-label':(expanded?'Close setup for ':cloud.canEnroll?'Turn on cloud sync for ':'Set up ')+name},expanded?'Close':cloud.canEnroll?'Turn on':'Set up'),
       !setup&&h('button',{type:'button',className:'cs-more','aria-label':(connected?'Manage ':'View cloud status for ')+name,'aria-expanded':expanded,onClick:select},h(Icon,{name:'arrow'}))),
     expanded&&cloud?.error&&el('p','cs-error',cloud.error),
     expanded&&el('div','cs-body',
       !p?note(cloud?.error?'Reopen Rally to retry.':'Loading settings…'):
       !p.paired&&!current&&!['admin','player'].includes(role)?note(!role?'Checking membership…':'Open this group and check your membership first.'):
       h(Setup,{key:p.paired?'paired':'setup',group,cloud,admin:current?admin:role==='admin',me})));
 }
 // Browsing other groups never starts a background transfer or switches the active group.
 function OtherRow(props){
   const {group,me,refresh,notify}=props;
   const cloud=useCloud(group,me,null,true,refresh,notify,true);
   return h(GroupRow,{...props,cloud,current:false});
 }
 function Settings({group,groups,me,cloud,admin,refresh,notify,back}){
   const [open,select]=useState(null);
   const choices=[group,...groups.filter(g=>g.id!==group.id)].filter(g=>!g.demo&&!g.deleted);
   return el('div','cs-page',
     h('button',{type:'button',className:'cs-back',onClick:back},h(Icon,{name:'back'}),'Back'),
     el('div','cs-intro',el('span','cs-symbol',h(Icon)),el('div','cs-text',h('h3',null,'Sync by group'),note('The owner controls cloud sync for everyone in the group. Peer sync is unchanged.'))),
     el('div','cs-title','Your groups'),
     el('div','cs-list',...choices.map(g=>h(g.id===group.id?GroupRow:OtherRow,{
       key:g.id,group:g,me,admin,cloud,current:g.id===group.id,refresh,notify,
       duplicate:choices.filter(v=>v.name===g.name).length>1,
       expanded:open===g.id,select:()=>select(x=>x===g.id?null:g.id)
     }))),
     el('div','cs-foot',h(Icon,{name:'lock'}),note('Each group is encrypted separately. Open a group to refresh its status and sync.')));
 }
 return {useCloud,Entry,Settings};
}
