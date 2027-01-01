import {createSession,storageKey,recoveredOwner} from './cloud-1ba2d095da.js';
const friendly=e=>e.constructor===Error && /^[A-Z].*[.!]$/.test(e.message)?e.message:'Cloud sync could not connect. Rally will retry automatically. Local play is available.';
export function createUI(React,{load,put,groupAt,transaction,read,merge,valid,model,member,busy,health,log,canManage,creatorOf}){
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
           follow=['activate','enable','revoke'].includes(action)&&service.info.enabled&&(!manualOnly||action!=='enable');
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
     const open=()=>createSession({group,me,active,guard,roster:()=>members,refreshMembers:async()=>{records=await read(gid);members=model(records)},
       removed:device=>!!members?.keyPlayers?.[device]&&!members.deleted&&!members.activeDevices?.[device],read:async()=>records,valid:e=>valid(e,gid),merge:(batch,out)=>merge(gid,batch,out),
       refresh:changed,call,store:{load,save:(key,value)=>transaction(async()=>{
         if(!live||!(await groupAt(gid))||(await load('identity'))?.id!==id)throw Error('Group or identity changed.');
         await put(key,value);
       })}});
     const auto=()=>{if(!manualOnly)void run('sync',undefined,false)};
     ref.current={scope,auto,run};
     set({scope});
     open().then(s=>{if(live){service=s;update({legacy:s.legacy,canEnroll:s.canEnroll});auto()}}).catch(()=>update({error:'Cloud settings unavailable. Reopen Rally to retry.'}));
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
 // Resolve the enrolled device to a player in this group only. Before enrollment,
 // use the creator recorded in the group ID. Never infer ownership from roster order.
 function ownerLine(group,cloud,me,roster){
   const key=cloud?.info?.ownerId||creatorOf(group.id);
   const owner=roster?.keyPlayers?.[key]||key;
   const self=!!key&&(key===me?.id||roster?.keyPlayers?.[me?.id]===owner);
   const player=roster?.players?.[owner];
   const name=player&&!player.guest?player.name?.trim():self?me?.name?.trim():null;
   const label=name?'Owner · '+name+(self?' (you)':''):
     !key?(cloud?.info?.managed?'Owner name unavailable':'No recorded owner'):
     roster===undefined?'Loading owner…':'Owner name unavailable';
   return el('small','cs-owner',label);
 }
 function Entry({cloud,group,me,roster,onOpen}){
   return h('button',{type:'button',className:'cs-entry',onClick:onOpen},
     el('span','cs-symbol',h(Icon)),el('span','cs-label',h('strong',null,'Cloud sync'),h('small',null,group.name),ownerLine(group,cloud,me,roster)),
     cloud?.info?badge(cloud.info):h('small',null,cloud?.error?'Check':'…'),h(Icon,{name:'arrow'}));
 }
 function Setup({cloud,group,admin,canEnroll,recovered}){
   const {info:p,working,run,legacy}=cloud;
   const [devicesOpen,showDevices]=useState(false);
   const button=(name,fn,kind='primary',disabled=false)=>h('button',{type:'button',disabled:working||disabled,className:kind==='link'?'cs-link':'btn '+kind,onClick:fn},name);
   const back=button('Back',()=>showDevices(false),'link');
   if(!p.owner&&(!admin||p.managed||p.paired||(!canEnroll&&!legacy)))return el('div','cs-step',
     h('strong',null,p.waiting?'Connecting automatically':p.enabled?'Cloud sync is on':'Cloud sync is off'),
     note(recovered&&p.managed&&!p.paired?'This group already has a cloud owner. Recovery restores your player profile. The existing owner device still holds the cloud keys.':
       admin&&!canEnroll&&!legacy&&!p.paired?'Use the primary owner phone or the phone with an approved profile recovery.':
       p.waiting?'Rally will finish connecting after the owner next syncs this group. You can keep playing.':
       p.enabled?'The group owner manages cloud sync. Rally syncs automatically while this group is open.':
       'The group owner manages cloud sync. Rally will connect automatically when it’s on.'),
     p.enabled&&p.last&&note('Last cloud sync · '+new Date(p.last).toLocaleString()),
     p.enabled&&cloud.result&&note(cloud.result));
   if(!p.paired)return el('div','cs-step',
     h('strong',null,legacy?'Become the cloud owner for '+group.name+'?':'Turn on cloud sync for '+group.name+'?'),
     legacy&&note('This group has no recorded owner. The first active member to confirm controls cloud sync for the group.'),
     recovered&&note('Rally verified your profile recovery on this phone.'),
     note('This turns on cloud sync for all active members. Players connect automatically when they open this group.'),
     note('Rally shares encrypted group history. Turning sync off later keeps existing records.'),
     button(legacy?'Become cloud owner and turn on sync':'Turn on cloud sync',()=>run('activate',legacy?'claim':undefined)));
   if(p.owner&&devicesOpen)return el('div','cs-step',
      h('strong',null,'Approved devices'),
      note('When you sync, Rally revokes devices that have been removed from the group.'),
      ...p.devices.map(d=>h('div',{key:d.id,className:'cs-device'},el('span','cs-label',h('strong',null,d.name),h('small',null,'Device · '+d.id.slice(-8))),
       button('Revoke',()=>{if(confirm('Permanently revoke cloud access for '+d.name+' in '+group.name+'? Other players will reconnect automatically. Previously downloaded records remain.'))run('revoke',d.id)},'link'))),
      !p.devices.length&&note('No other devices have access.'),back);
   return el('div','cs-step',
     p.last&&note('Last cloud sync · '+new Date(p.last).toLocaleString()),
     cloud.result&&note(cloud.result),
     p.enabled?button('Sync now',()=>run(),'secondary'):note('Cloud sync is off for the whole group. Existing records stay in the cloud.'),
     p.enabled&&note('Cloud sync is on for all active members. Keep opening this group to connect new players automatically.'),
     p.owner&&p.devices.length>0&&button('Manage devices ('+p.devices.length+')',()=>showDevices(true),'link'));
 }
 function GroupRow({group,cloud,current,me,admin,expanded,select,duplicate,roster}){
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
   const title=el('span','cs-label',h('strong',null,name),ownerLine(group,cloud,me,roster),h('small',null,current?'Current group · '+sub:sub));
   const connected=!!p?.owner;
   const recovered=!!me?.id&&recoveredOwner(roster,creatorOf(group.id))===me.id;
   const canEnroll=cloud?.canEnroll||recovered;
   const setup=!!p&&!p.paired&&!p.managed&&(canEnroll||cloud.legacy)&&(current?admin:!!roster&&!!member(roster,me.id)&&canManage(group.id,roster.players,member(roster,me.id)));
   const choice=()=>connected?cloud.run('enable',!p.enabled):select();
   return el('div','cs-item'+(expanded?' cs-open':''),
     el('div','cs-row',
       h('button',{className:'cs-name',type:'button','aria-expanded':expanded,onClick:select},
        el('span','cs-avatar'+(p?.enabled?' cs-active':''),Array.from(group.name.trim())[0]?.toUpperCase()||'•'),title),
       connected?h('button',{type:'button',role:'switch',className:'cs-switch','aria-label':'Cloud sync for '+name,'aria-checked':!!p.enabled,disabled:busy,onClick:choice},h('span',null)):
       setup&&h('button',{type:'button',className:'cs-setup',onClick:select,'aria-expanded':expanded,'aria-label':(expanded?'Close setup for ':canEnroll?'Turn on cloud sync for ':'Set up ')+name},expanded?'Close':canEnroll?'Turn on':'Set up'),
       !setup&&h('button',{type:'button',className:'cs-more','aria-label':(connected?'Manage ':'View cloud status for ')+name,'aria-expanded':expanded,onClick:select},h(Icon,{name:'arrow'}))),
     expanded&&cloud?.error&&el('p','cs-error',cloud.error),
     expanded&&el('div','cs-body',
       !p?note(cloud?.error?'Reopen Rally to retry.':'Loading settings…'):
       !p.paired&&!current&&!['admin','player'].includes(role)?note(!role?'Checking membership…':'Open this group and check your membership first.'):
       h(Setup,{key:p.paired?'paired':'setup',group,cloud,canEnroll,recovered,admin:current?admin:role==='admin'})));
 }
 // Browsing other groups never starts a background transfer or switches the active group.
 function OtherRow(props){
   const {group,me,refresh,notify}=props;
   const cloud=useCloud(group,me,null,true,refresh,notify,true);
   const ownerId=cloud?.info?.ownerId||creatorOf(group.id);
   const [snapshot,remember]=useState();
   useEffect(()=>{
     let live=true;
     read(group.id).then(items=>{
       if(!live)return;
       remember(model(items));
     }).catch(()=>{if(live)remember(null)});
     return ()=>{live=false};
   },[group.id,ownerId]);
   return h(GroupRow,{...props,cloud,roster:snapshot,current:false});
 }
 function Settings({group,groups,me,cloud,admin,refresh,notify,back,roster}){
   const [open,select]=useState(null);
   const choices=[group,...groups.filter(g=>g.id!==group.id)].filter(g=>!g.demo&&!g.deleted);
   return el('div','cs-page',
     h('button',{type:'button',className:'cs-back',onClick:back},h(Icon,{name:'back'}),'Back'),
     el('div','cs-intro',el('span','cs-symbol',h(Icon)),el('div','cs-text',h('h3',null,'Sync by group'),note('The owner controls cloud sync for everyone in the group. Peer sync is unchanged.'))),
     el('div','cs-title','Your groups'),
     el('div','cs-list',...choices.map(g=>h(g.id===group.id?GroupRow:OtherRow,{
       key:g.id,group:g,me,admin,cloud,roster,current:g.id===group.id,refresh,notify,
       duplicate:choices.filter(v=>v.name===g.name).length>1,
       expanded:open===g.id,select:()=>select(x=>x===g.id?null:g.id)
     }))),
     el('div','cs-foot',h(Icon,{name:'lock'}),note('Each group is encrypted separately. Open a group to refresh its status and sync.')));
 }
 return {useCloud,Entry,Settings};
}
