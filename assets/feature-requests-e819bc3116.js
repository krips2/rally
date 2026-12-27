// Rally feature requests: shared signed events; no backend, no new storage or transport.
export const TYPES = Object.freeze(['request-create','request-update','request-comment','request-vote','request-edit']);
export const STATUSES = Object.freeze({
  new:'New', triaged:'Triaged', planned:'Planned', 'in-progress':'In progress',
  implemented:'Implemented', rejected:'Rejected'
});
export const PRIORITIES = Object.freeze({unassigned:'Unassigned',low:'Low',normal:'Normal',high:'High',urgent:'Urgent'});
export const CATEGORIES = Object.freeze({feature:'Feature request',bug:'Bug report',feedback:'General feedback'});
const weights={unassigned:0,low:1,normal:2,high:3,urgent:4};
const has=(obj,k)=>Object.prototype.hasOwnProperty.call(obj,k);
const enumOk=(obj,k)=>typeof k==='string'&&has(obj,k);
const idOk=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(x);
const textOk=(x,max,min=0)=>typeof x==='string'&&x.length<=max&&x.trim().length>=min;
const atOk=x=>Number.isSafeInteger(x)&&x>0&&x<=8640000000000000;
const keysOk=(p,allowed)=>Object.keys(p).every(k=>allowed.includes(k));
export const closed=s=>s==='implemented'||s==='rejected';
export function validEvent(type,p){
  if(!p||typeof p!=='object'||Array.isArray(p)||!atOk(p.at))return false;
  if(type==='request-create'){
    return keysOk(p,['title','details','category','at'])&&textOk(p.title,120,1)&&textOk(p.details,3000,1)&&enumOk(CATEGORIES,p.category);
  }
  if(type==='request-edit'){
    return keysOk(p,['request','title','details','category','at'])&&idOk(p.request)&&['title','details','category'].some(k=>has(p,k))&&
      (!has(p,'title')||textOk(p.title,120,1))&&(!has(p,'details')||textOk(p.details,3000,1))&&(!has(p,'category')||enumOk(CATEGORIES,p.category));
  }
  if(type==='request-update'){
    const changeStatus=has(p,'status'),changePriority=has(p,'priority');
    return keysOk(p,['request','status','priority','note','at'])&&idOk(p.request)&&(changeStatus||changePriority)
      &&(!changeStatus||enumOk(STATUSES,p.status))&&(!changePriority||enumOk(PRIORITIES,p.priority))
      &&(!has(p,'note')||textOk(p.note,1000))&&(p.status!=='rejected'||textOk(p.note,1000,1));
  }
  if(type==='request-comment'){
    return keysOk(p,['request','text','at'])&&idOk(p.request)&&textOk(p.text,2000,1);
  }
  if(type==='request-vote'){
    // Explicit desired state, not an increment: repeated or concurrent votes stay idempotent.
    return keysOk(p,['request','value','at'])&&idOk(p.request)&&typeof p.value==='boolean';
  }
  return false;
}
// Called only after the existing reducer checks signed group membership.
// Replay is in the existing Lamport clock + event ID order. Updates are sparse
// patches, so concurrent priority and status changes do not clobber each other.
export function apply(map,event,actor,name){
  const type=event.type,p=event.payload;
  if(!validEvent(type,p))return false;
  const by=actor,byName=typeof name==='string'&&name.trim()?name:'Group member';
  if(type==='request-create'){
    if(map.has(event.id))return false;
    const created={id:event.id,title:p.title.trim(),details:p.details.trim(),category:p.category,
      status:'new',priority:'unassigned',createdAt:p.at,updatedAt:p.at,by,byName,
      resolution:'',closedAt:null,closedBy:null,closedByName:null,activity:[],votes:[]};
    map.set(event.id,created);return true;
  }
  const r=map.get(p.request);if(!r)return false;
  if(r.activity.some(x=>x.id===event.id))return false;
  const item={id:event.id,at:p.at,by,byName};
  if(type==='request-edit'){
    if(r.by!==by)return false;
    const fields=[];
    for(const k of ['title','details','category'])if(has(p,k)){
      const value=p[k].trim();if(value!==r[k]){r[k]=value;fields.push(k)}
    }
    if(fields.length){r.activity.push({...item,kind:'edit',fields});r.updatedAt=Math.max(r.updatedAt,p.at);r.editedAt=p.at}
    return true;
  }
  if(type==='request-vote'){
    // The caller resolves actor (including linked/recovered devices) to the group player ID.
    const votes=r.votes||(r.votes=[]),idx=votes.findIndex(v=>v.by===by);
    if(p.value&&idx<0){votes.push(item);r.updatedAt=Math.max(r.updatedAt,p.at);}
    else if(!p.value&&idx>=0){votes.splice(idx,1);r.updatedAt=Math.max(r.updatedAt,p.at);}
    return true;
  }
  if(type==='request-comment'){
    r.activity.push({...item,kind:'comment',text:p.text.trim()});r.updatedAt=Math.max(r.updatedAt,p.at);return true;
  }
  const changed={};
  if(has(p,'status')&&p.status!==r.status){
    changed.status={from:r.status,to:p.status};
    r.status=p.status;
    if(closed(p.status)){r.resolution=p.note?.trim()||'';r.closedAt=p.at;r.closedBy=by;r.closedByName=byName}
    else{r.resolution='';r.closedAt=null;r.closedBy=null;r.closedByName=null;}
  }
  // Concurrent decisions that close with the same status still retain their notes;
  // the latest explicit resolution in replay order appears on the request.
  if(has(p,'status')&&closed(p.status)&&p.note?.trim()&&!changed.status){
    r.resolution=p.note.trim();r.closedAt=p.at;r.closedBy=by;r.closedByName=byName;
  }
  if(has(p,'priority')&&p.priority!==r.priority){
    changed.priority={from:r.priority,to:p.priority};r.priority=p.priority;
  }
  // Keep the submitted note even when a concurrent identical triage update won first.
  if(Object.keys(changed).length||p.note?.trim()){
    r.activity.push({...item,kind:'triage',changes:changed,note:p.note?.trim()||''});
    r.updatedAt=Math.max(r.updatedAt,p.at);
  }
  return true;
}
export const voteCount=r=>r.votes?.length||0;
export const hasVote=(r,member)=>!!member&&(r.votes||[]).some(v=>v.by===member);
export function sortRequests(list,mode='priority'){
  return [...list].sort((a,b)=>{
    const newest=b.createdAt-a.createdAt||a.id.localeCompare(b.id);
    if(mode==='recent')return newest;
    if(mode==='updated')return (b.updatedAt||b.createdAt)-(a.updatedAt||a.createdAt)||newest;
    const vote=voteCount(b)-voteCount(a),priority=(weights[b.priority]||0)-(weights[a.priority]||0);
    return mode==='votes'?vote||priority||newest:priority||vote||newest;
  });
}
const fold=s=>String(s??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
const rawWords=s=>fold(s).match(/[\p{L}\p{N}]+/gu)||[];
const STOP=new Set('a an the this that these those is are was were be been being of in on for to from at with by as and or but if then so it its i we you your our their they them my me he she how what which when where who why can could should would will may might must just also more much please want need able ability allow add enable make provide app feature request suggestion feedback user users something option functionality use using'.split(' '));
const aliases={
  upvote:'vote',upvotes:'vote',upvoting:'vote',votes:'vote',voting:'vote',voted:'vote',
  requests:'request',features:'feature',suggestions:'suggestion',options:'option',enabled:'enable',enables:'enable',enabling:'enable',adding:'add',needs:'need',
  scores:'score',scoring:'score',scored:'score',scoreboard:'score',scoreboards:'score',
  ranking:'leaderboard',rankings:'leaderboard',standings:'leaderboard',leaderboards:'leaderboard',
  syncing:'sync',synced:'sync',synchronise:'sync',synchronize:'sync',synchronisation:'sync',synchronization:'sync',
  auto:'automatic',automatically:'automatic',automated:'automatic',
  recordings:'record',recording:'record',recorded:'record',records:'record',capture:'record',capturing:'record',
  clips:'clip',videos:'video',highlights:'highlight',players:'player',members:'member',peers:'peer',
  comments:'comment',commenting:'comment',commented:'comment',
  searches:'search',searching:'search',searched:'search',filters:'filter',filtering:'filter',filtered:'filter',
  notifications:'notification',alerts:'notification',alert:'notification',notify:'notification',
  deletes:'delete',deleted:'delete',deleting:'delete',removes:'delete',removed:'delete',removing:'delete',remove:'delete',
  editing:'edit',edited:'edit',edits:'edit',modify:'edit',modification:'edit',
  sessions:'session',matches:'match',games:'game',rallies:'rallyplay',rally:'rallyplay',
};
const canonical=w=>has(aliases,w)?aliases[w]:(w.length>5&&w.endsWith('ies')?w.slice(0,-3)+'y':w.length>4&&w.endsWith('s')&&!w.endsWith('ss')?w.slice(0,-1):w);
function terms(s){return [...new Set(rawWords(s).filter(w=>!STOP.has(w)).map(canonical).filter(w=>w.length>1&&!STOP.has(w)))];}
const overlap=(a,b)=>{const other=new Set(b);return a.filter(x=>other.has(x)).length};
const similarity=(a,b)=>a.length&&b.length?2*overlap(a,b)/(a.length+b.length):0;
function grams(s){const t=' '+s+' ';return [...new Set(Array.from({length:Math.max(0,t.length-2)},(_,i)=>t.slice(i,i+3)))];}
export function duplicateSuggestions(draft,requests,limit=4){
  const title=terms(draft.title),details=terms(draft.details).slice(0,160);
  if(!title.length&&details.length<2)return [];
  const titleText=title.join(' '),exactTitle=rawWords(draft.title).join(' ');
  const titleGrams=grams(titleText),all=[...new Set([...title,...details])];
  return requests.flatMap(r=>{
    const rt=terms(r.title),rd=terms(r.details).slice(0,160),other=[...new Set([...rt,...rd])];
    const shared=overlap(title,rt),titleDice=similarity(title,rt),detailDice=similarity(details,rd),allDice=similarity(all,other);
    const coverage=shared/Math.max(1,Math.min(title.length,rt.length));
    const chars=titleText.length>=6&&rt.join(' ').length>=6?similarity(titleGrams,grams(rt.join(' '))):0;
    const exact=!!exactTitle&&exactTitle===rawWords(r.title).join(' ');
    const sameWords=!!title.length&&title.length===rt.length&&shared===title.length;
    const cross=overlap(title,other),crossCoverage=cross/Math.max(1,title.length);
    // Conservative lexical matching, not an external embedding/AI service.
    let score=0;
    if(exact||sameWords)score=1;
    else if(shared>=2&&(titleDice>=.65||coverage>=.85))score=.82+titleDice*.12;
    else if(chars>=.75)score=.77+chars*.12;
    else if(details.length>=3&&rd.length>=3&&overlap(details,rd)>=3&&detailDice>=.63)score=.76+detailDice*.14;
    else if(all.length>=3&&overlap(all,other)>=3&&allDice>=.57&&shared>=1)score=.70+allDice*.15;
    else if(title.length>=2&&cross===title.length&&crossCoverage>=.99&&shared>=1)score=.71+titleDice*.10;
    else if(shared===1&&Math.min(title.length,rt.length)===1&&detailDice>=.24&&overlap(details,rd)>=2)score=.68+detailDice*.16;
    else if(shared===1&&Math.min(title.length,rt.length)===1&&Math.max(title.length,rt.length)<=4&&
      !['player','member','score','match','session','ball','group','team','rallyplay','game'].includes(title.find(x=>rt.includes(x))))score=.68;
    return score?[{request:r,score}]:[];
  }).sort((a,b)=>b.score-a.score||Number(closed(a.request.status))-Number(closed(b.request.status))||voteCount(b.request)-voteCount(a.request)||b.request.createdAt-a.request.createdAt||a.request.id.localeCompare(b.request.id)).slice(0,limit).map(x=>x.request);
}
export function matchesQuery(r,query){
  const words=rawWords(query);if(!words.length)return true;
  const hay=fold([r.title,r.details,r.byName,r.id,STATUSES[r.status],PRIORITIES[r.priority],CATEGORIES[r.category],
    ...(r.votes||[]).map(v=>v.byName),
    ...(r.activity||[]).flatMap(a=>[a.byName,a.text,a.note])].join(' '));
  return words.every(word=>hay.includes(word));
}
export function filterRequests(list,{filter='open',me,priority='all',category='all',member='all',memberRole='submitted',search='',sort='priority'}={}){
  return sortRequests(list.filter(r=>(filter==='all'||filter==='open'&&!closed(r.status)||filter==='closed'&&closed(r.status)||filter==='mine'&&r.by===me||filter==='voted'&&hasVote(r,me))&&
    (priority==='all'||r.priority===priority)&&(category==='all'||r.category===category)&&
    (member==='all'||(memberRole==='voted'?hasVote(r,member):memberRole==='commented'?(r.activity||[]).some(a=>a.kind==='comment'&&a.by===member):r.by===member))&&matchesQuery(r,search)),sort);
}
export function memberChoices(players={},requests=[]){
  const entries=new Map();
  for(const p of Object.values(players||{}))if(p?.id&&!p.guest)entries.set(p.id,{id:p.id,name:p.name||'Member',former:!!p.removed});
  for(const r of requests){
    for(const p of [{by:r.by,byName:r.byName},...(r.votes||[]),...(r.activity||[]).filter(a=>a.kind==='comment')]){
      if(p.by&&!entries.has(p.by))entries.set(p.by,{id:p.by,name:p.byName||'Member',former:true});
    }
  }
  const list=[...entries.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
  const counts=new Map();for(const p of list)counts.set(p.name,(counts.get(p.name)||0)+1);
  return Object.fromEntries([['all','All members'],...list.map(p=>[p.id,p.name+(p.former?' (former)':'')+(counts.get(p.name)>1?' · '+p.id.slice(-4):'')])]);
}
const fmt=ms=>new Date(ms).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
export function createUI(React){
  const h=React.createElement,{useState,useRef}=React;
  const btn=(label,fn,kind='secondary',disabled=false)=>h('button',{type:'button',className:'btn '+kind,onClick:fn,disabled},label);
  const chip=(kind,value,labels)=>h('span',{className:'fr-chip fr-'+kind+'-'+value},labels[value]);
  const errorBox=e=>e?h('div',{className:'error-banner',role:'alert'},e):null;
  const optionList=map=>Object.entries(map).map(([value,label])=>h('option',{key:value,value},label));
  const select=(label,value,onChange,map,disabled)=>h('label',{className:'fr-field'},label,h('select',{value,onChange:e=>onChange(e.target.value),disabled},optionList(map)));
  function VoteButton({request:r,me,onSubmit,compact=false}){
    const [busy,B]=useState(false),[error,E]=useState(''),guard=useRef(false);
    const voted=hasVote(r,me),count=voteCount(r);
    async function toggle(e){
      e?.stopPropagation();if(guard.current||!me)return;
      guard.current=true;B(true);E('');
      try{await onSubmit('request-vote',{request:r.id,value:!voted,at:Date.now()})}
      catch(e){E(e.message||'Unable to save vote.')}
      finally{guard.current=false;B(false)}
    }
    return h('div',{className:'fr-vote-wrap'+(compact?' fr-vote-compact':'')},
      h('button',{type:'button',className:'fr-vote-btn'+(voted?' voted':''),onClick:toggle,disabled:busy||!me,
        'aria-pressed':voted,'aria-label':(voted?'Remove vote from ':'Vote for ')+r.title+' · '+count+' votes',title:voted?'Remove your vote':'Vote for this request'},
        h('svg',{width:17,height:17,viewBox:'0 0 24 24',fill:voted?'currentColor':'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M7 11l5-6 5 6M12 5v14'})),h('strong',null,count),h('span',null,voted?'Voted':'Vote')),
      error&&h('span',{role:'alert',className:'fr-vote-error'},error));
  }
  function NewRequest({onSubmit,onCancel,requests=[],me,onView,onVote,draft,onDraft}){
    const [local,L]=useState({title:'',details:'',category:'feature'}),[busy,B]=useState(false),[error,E]=useState('');
    const current=draft||local,{title,details,category}=current;
    const update=(field,value)=>(onDraft||L)(old=>({...old,[field]:value}));
    const guard=useRef(false),similar=duplicateSuggestions(current,requests);
    async function submit(e){
      e.preventDefault();if(guard.current)return;
      const payload={title:title.trim(),details:details.trim(),category,at:Date.now()};
      if(!validEvent('request-create',payload)){E('Enter a title and a description.');return}
      guard.current=true;B(true);E('');
      try{await onSubmit('request-create',payload);onCancel()}catch(e){E(e.message||'Unable to save the request.')}finally{guard.current=false;B(false)}
    }
    return h('form',{className:'panel form-stack fr-form',onSubmit:submit},
      h('div',{className:'row-space'},h('h2',null,'New request'),btn('Cancel',onCancel,'secondary',busy)),
      select('Type',category,v=>update('category',v),CATEGORIES,busy),
      h('label',null,'Title',h('input',{value:title,onChange:e=>update('title',e.target.value),placeholder:'Summarize your suggestion',maxLength:120,required:true,disabled:busy})),
      h('label',null,'Details',h('textarea',{value:details,onChange:e=>update('details',e.target.value),maxLength:3000,rows:4,placeholder:'What would you like to change or improve?',required:true,disabled:busy})),
      similar.length>0&&h('div',{className:'fr-duplicate-panel'},
        h('strong',{'aria-live':'polite'},'Similar requests already exist'),
        h('p',{className:'tiny'},'Check these requests first. You can vote or comment on one instead, or submit a separate request if yours is different.'),
        similar.map(r=>h('div',{className:'fr-duplicate-row',key:r.id},
          h('button',{type:'button',className:'fr-duplicate-open',onClick:()=>onView?.(r.id),disabled:busy},
            h('strong',null,r.title),h('span',{className:'tiny'},STATUSES[r.status]+' · '+r.byName+' · '+voteCount(r)+' votes'),h('span',{className:'fr-duplicate-excerpt'},r.details),h('span',{className:'fr-duplicate-link'},'View request ›')),
          onVote&&h(VoteButton,{request:r,me,onSubmit:onVote,compact:true})))),
      errorBox(error),h('button',{type:'submit',className:'btn primary',disabled:busy||!title.trim()||!details.trim()},busy?'Saving…':similar.length?'Submit new request anyway':'Submit request'));
  }
  function EditRequest({request:r,onSubmit,onCancel}){
    const [initial]=useState(()=>({title:r.title,details:r.details,category:r.category}));
    const [draft,D]=useState(()=>({...initial})),[busy,B]=useState(false),[error,E]=useState(''),guard=useRef(false);
    const update=(k,v)=>D(old=>({...old,[k]:v}));
    const changes=Object.fromEntries(['title','details','category'].flatMap(k=>draft[k].trim()!==initial[k] ? [[k,draft[k].trim()]] : []));
    const canSave=!!draft.title.trim()&&!!draft.details.trim()&&Object.keys(changes).length>0;
    async function submit(e){
      e.preventDefault();if(guard.current||!canSave)return;
      const payload={request:r.id,at:Date.now(),...changes};
      if(!validEvent('request-edit',payload)){E('Check title, description and type.');return}
      guard.current=true;B(true);E('');
      try{await onSubmit('request-edit',payload);onCancel()}catch(e){E(e.message||'Unable to edit the request.')}finally{guard.current=false;B(false)}
    }
    return h('form',{className:'form-stack fr-form',onSubmit:submit},
      h('h3',null,'Edit request'),
      select('Type',draft.category,v=>update('category',v),CATEGORIES,busy),
      h('label',null,'Title',h('input',{value:draft.title,onChange:e=>update('title',e.target.value),maxLength:120,required:true,disabled:busy})),
      h('label',null,'Details',h('textarea',{value:draft.details,onChange:e=>update('details',e.target.value),maxLength:3000,rows:5,required:true,disabled:busy})),
      errorBox(error),h('div',{className:'two-buttons'},btn('Cancel',onCancel,'secondary',busy),h('button',{type:'submit',className:'btn primary',disabled:busy||!canSave},busy?'Saving…':'Save request')));
  }
  function TriageForm({request:r,onSubmit}){
    const [draftStatus,S]=useState(null),[draftPriority,P]=useState(null),[note,N]=useState(''),[busy,B]=useState(false),[error,E]=useState('');
    const guard=useRef(false);
    const nextStatus=draftStatus??r.status,nextPriority=draftPriority??r.priority;
    const changedStatus=draftStatus!==null&&nextStatus!==r.status,changedPriority=draftPriority!==null&&nextPriority!==r.priority;
    const canSave=(changedStatus||changedPriority)&&(!changedStatus||nextStatus!=='rejected'||!!note.trim());
    async function submit(e){
      e.preventDefault();if(guard.current||!canSave)return;
      const payload={request:r.id,at:Date.now(),...(changedStatus?{status:nextStatus}:{}),...(changedPriority?{priority:nextPriority}:{}),...(note.trim()?{note:note.trim()}: {})};
      if(!validEvent('request-update',payload)){E('Enter valid triage information.');return}
      guard.current=true;B(true);E('');
      try{await onSubmit('request-update',payload);S(null);P(null);N('')}catch(e){E(e.message||'Unable to update the request.')}finally{guard.current=false;B(false)}
    }
    return h('form',{className:'fr-triage form-stack',onSubmit:submit},
      h('h3',null,'Triage & priority'),
      h('div',{className:'fr-fields'},select('Status',nextStatus,S,STATUSES,busy),select('Priority',nextPriority,P,PRIORITIES,busy)),
      (changedStatus||changedPriority)&&h(React.Fragment,null,
        h('label',null,changedStatus&&nextStatus==='rejected'?'Rejection reason (required)':changedStatus&&nextStatus==='implemented'?'Implementation note / version (optional)':'Triage note (optional)',h('textarea',{value:note,onChange:e=>N(e.target.value),maxLength:1000,rows:2,disabled:busy,required:changedStatus&&nextStatus==='rejected'})),
        h('div',{className:'two-buttons'},btn('Cancel changes',()=>{S(null);P(null);N('');E('')},'secondary',busy),h('button',{type:'submit',className:'btn primary',disabled:busy||!canSave},busy?'Saving…':changedStatus&&closed(nextStatus)?'Close request':'Save triage'))),
      errorBox(error));
  }
  function CommentForm({request:r,onSubmit}){
    const [value,V]=useState(''),[busy,B]=useState(false),[error,E]=useState('');const guard=useRef(false);
    async function submit(e){
      e.preventDefault();if(guard.current||!value.trim())return;
      const payload={request:r.id,text:value.trim(),at:Date.now()};
      guard.current=true;B(true);E('');
      try{await onSubmit('request-comment',payload);V('')}catch(e){E(e.message||'Unable to add comment.')}finally{guard.current=false;B(false)}
    }
    return h('form',{className:'form-stack fr-comment-form',onSubmit:submit},
      h('label',null,'Add feedback',h('textarea',{value,onChange:e=>V(e.target.value),maxLength:2000,rows:2,placeholder:'Share a suggestion or clarify this request',disabled:busy})),errorBox(error),
      h('button',{type:'submit',className:'btn secondary',disabled:busy||!value.trim()},busy?'Saving…':'Add comment'));
  }
  function Activity({activity=[]}){
    return h('div',{className:'fr-activity'},h('h3',null,'Discussion & history'),activity.length?
      h('div',{className:'fr-timeline'},[...activity].reverse().map(item=>h('div',{key:item.id,className:'fr-activity-item'},
        h('div',{className:'fr-activity-header'},h('strong',null,item.byName),h('span',{className:'tiny'},fmt(item.at))),
        item.kind==='comment'?h('p',{className:'fr-preserve'},item.text):item.kind==='edit'?h('p',{className:'fr-change'},'Edited '+(item.fields||[]).map(k=>k==='details'?'description':k==='category'?'type':k).join(', ')):h(React.Fragment,null,
          Object.entries(item.changes).map(([k,v])=>h('p',{key:k,className:'fr-change'},(k==='status'?'Status: ':'Priority: '),(k==='status'?STATUSES:PRIORITIES)[v.from],' → ',h('strong',null,(k==='status'?STATUSES:PRIORITIES)[v.to]))),
          item.note&&h('p',{className:'fr-preserve'},item.note))
      ))):h('p',{className:'muted tiny'},'No comments or updates yet.'));
  }
  function Detail({request:r,onBack,onSubmit,me,returnToDraft=false}){
    const [editing,Edit]=useState(false),canEdit=!!me&&r.by===me;
    return h('div',{className:'form-stack fr-page'},h('div',{className:'fr-detail-nav'},btn(returnToDraft?'← Back to draft':'← All requests',onBack)),
      h('article',{className:'panel fr-detail'},h('div',{className:'fr-badges'},chip('status',r.status,STATUSES),chip('priority',r.priority,PRIORITIES),h('span',{className:'fr-type'},CATEGORIES[r.category])),
      h('h1',null,r.title),h('p',{className:'muted tiny'},'Submitted by ',r.byName,' · ',fmt(r.createdAt),' · #',r.id.slice(-6).toUpperCase()),
      editing&&canEdit?h(EditRequest,{request:r,onSubmit,onCancel:()=>Edit(false)}):h(React.Fragment,null,
      h('p',{className:'fr-preserve fr-description'},r.details),
      canEdit&&btn('Edit request',()=>Edit(true)),
      r.editedAt&&h('p',{className:'tiny'},'Edited ',fmt(r.editedAt))),
      h('div',{className:'fr-detail-votes'},h(VoteButton,{request:r,me,onSubmit}),
        h('div',{className:'fr-voter-summary'},h('strong',null,voteCount(r)+' '+(voteCount(r)===1?'vote':'votes')),
          (r.votes||[]).length?h('p',{className:'tiny fr-voter-names'},(r.votes||[]).map(v=>v.byName).join(', ')):h('p',{className:'tiny muted'},'No votes yet.'))),
      closed(r.status)&&h('div',{className:'fr-resolution'},h('strong',null,STATUSES[r.status]),h('p',{className:'tiny'},'Closed by ',r.closedByName,' · ',fmt(r.closedAt)),r.resolution&&h('p',{className:'fr-preserve'},r.resolution))),
      h('section',{className:'panel'},h(TriageForm,{key:r.id,request:r,onSubmit})),
      h('section',{className:'panel form-stack'},h(CommentForm,{key:r.id,request:r,onSubmit}),h(Activity,{activity:r.activity})));
  }
  function RequestsPage({group,requests=[],members={},me,onSubmit}){
    const blank=()=>({title:'',details:'',category:'feature'});
    const [creating,Create]=useState(false),[draft,Draft]=useState(blank),[selected,Select]=useState(null),
      [filter,F]=useState('open'),[priority,P]=useState('all'),[category,C]=useState('all'),
      [search,Q]=useState(''),[sort,S]=useState('priority'),[member,M]=useState('all'),[memberRole,R]=useState('submitted');
    const selectedRequest=requests.find(r=>r.id===selected);
    const open=requests.filter(r=>!closed(r.status)).length,implemented=requests.filter(r=>r.status==='implemented').length,rejected=requests.filter(r=>r.status==='rejected').length;
    const rows=filterRequests(requests,{filter,me,priority,category,member,memberRole,search,sort});
    const choices=memberChoices(members,requests);
    async function submit(type,p){return await onSubmit(type,p)}
    const resetDraft=()=>{Create(false);Draft(blank())};
    if(selectedRequest)return h(Detail,{key:selectedRequest.id,request:selectedRequest,me,returnToDraft:creating,onBack:()=>Select(null),onSubmit:submit});
    return h('div',{className:'form-stack fr-page'},
      h('div',{className:'page-head'},h('div',null,h('h1',null,'Feature requests'),h('p',{className:'muted'},'Shared feedback · ',group.name)),btn('+ New request',()=>Create(true),'primary',creating)),
      h('div',{className:'panel fr-summary'},[['Open',open],['Implemented',implemented],['Rejected',rejected]].map(([label,n])=>h('div',{key:label},h('span',{className:'tiny'},label),h('strong',null,n)))),
      creating&&h(NewRequest,{draft,onDraft:Draft,requests,me,onView:Select,onVote:submit,onSubmit:async(type,p)=>{const event=await submit(type,p);if(event?.id)Select(event.id)},onCancel:resetDraft}),
      h('div',{className:'fr-filters'},h('div',{className:'fr-tabs fr-tabs-votes',role:'group','aria-label':'Request filter'},[['open','Open'],['closed','Closed'],['all','All'],['mine','Mine'],['voted','My votes']].map(([id,label])=>h('button',{key:id,type:'button',className:filter===id?'active':'','aria-pressed':filter===id,onClick:()=>F(id)},label))),
        h('input',{type:'search',value:search,onChange:e=>Q(e.target.value),placeholder:'Search requests, comments, members', 'aria-label':'Search requests'}),
        h('div',{className:'fr-filter-grid fr-filter-grid-votes'},select('Priority',priority,P,{all:'All priorities',...PRIORITIES}),select('Type',category,C,{all:'All types',...CATEGORIES}),select('Member',member,M,choices),
          member!=='all'&&select('Member activity',memberRole,R,{submitted:'Submitted by',voted:'Voted by',commented:'Commented by'}),
          select('Sort by',sort,S,{priority:'Priority',votes:'Most votes',recent:'Newest requests',updated:'Recently updated'}))),
      h('p',{className:'muted tiny'},rows.length,' of ',requests.length,' requests'),
      rows.length?h('div',{className:'fr-list'},rows.map(r=>h('article',{key:r.id,className:'panel fr-list-item fr-list-item-vote'},
        h('button',{type:'button',className:'fr-open-request',onClick:()=>Select(r.id)},
          h('div',{className:'fr-badges'},chip('status',r.status,STATUSES),chip('priority',r.priority,PRIORITIES),h('span',{className:'fr-type'},CATEGORIES[r.category])),
          h('strong',{className:'fr-list-title'},r.title),h('p',{className:'fr-list-desc'},r.details),
          h('div',{className:'fr-list-footer'},h('span',null,r.byName,' · ',new Date(r.createdAt).toLocaleDateString()),h('span',null,r.activity.filter(a=>a.kind==='comment').length,' comments ›'))),
        h(VoteButton,{request:r,me,onSubmit:submit,compact:true})))):
        h('div',{className:'panel fr-empty'},h('strong',null,requests.length?'No matching requests':'No feature requests yet'),h('p',{className:'muted'},requests.length?'Try a different filter or search.':'Add your first idea, issue or suggestion.'),!requests.length&&!creating&&btn('+ New request',()=>Create(true),'primary')),
      h('p',{className:'tiny muted'},'One vote per group member. Changes are saved locally and sync when peers connect.'))
  }
  return {RequestsPage,NewRequest,TriageForm,Detail,VoteButton};
}
