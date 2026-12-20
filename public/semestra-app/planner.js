import {add, time, localDate, blockChoices, overlaps, source} from './blocks.js';
import {getCourseAccent} from './course-theme.js';

const by=id=>document.getElementById(id);
const midnight=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate());
function advance(d,n) {const v=new Date(d);v.setDate(v.getDate()+n);return v;}
const monday=d=>advance(midnight(d),-((d.getDay()+6)%7));
const same=(a,b)=>a.toDateString()===b.toDateString();
const short=d=>localDate(d,{weekday:'short'}).replace('.','');
const long=d=>localDate(d,{weekday:'long',day:'numeric',month:'long'});
const pad=n=>String(n).padStart(2,'0');
const format=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
const when=e=>e.allDay?'Ganztägig':time(e.start)+'–'+time(e.end);
function date(raw) {
  return new Date(raw?.replace(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/,(_,y,m,d,h='00',i='00',s='00',z='')=>y+'-'+m+'-'+d+'T'+h+':'+i+':'+s+z));
}
function button(parent,cls,text,fn) {
  const b=add(parent,'button',cls,text);
  b.type='button'; b.onclick=fn;
  return b;
}
function normalize(e) {
  const start=date(e.dtstart);
  let end=date(e.dtend);
  if(!(end>start))end=e.allDay?advance(start,1):new Date(+start+3600000);
  return {...e,start,end,dtstart:start.toISOString(),dtend:end.toISOString()};
}
function position(items) {
  // Cluster only overlapping appointments. Adjacent lectures get the full column.
  let cluster=[],until=0;
  function place(){
    const lanes=[];
    for(const entry of cluster) {
      let lane=lanes.findIndex(t=>t<=entry.start);
      if(lane===-1) lane=lanes.length;
      lanes[lane]=entry.end;
      entry.lane=lane;
    }
    for(const entry of cluster) entry.width=100/lanes.length;
    cluster=[];
  }
  for(const entry of items) {
    if(entry.start>=until)place();
    until=Math.max(until,+entry.end);
    cluster.push(entry);
  }
  place();
}
export function createPlanner({api,profile,manual,notify,refresh,record,setup}) {
  const grid=by('planner-grid'),panel=by('plan-modal'),editor=by('new-event');
  let selected=midnight(new Date()),monthly=false,regular=[],blocks=[],events=[],editing=null;
  const personal=()=>JSON.parse(localStorage.getItem(manual)||'[]');
  function collect() {
    events=[...regular,...blocks,...personal().map((e,index)=>({...e,index}))]
      .filter(e=>Number.isFinite(+date(e.dtstart))).map(normalize).sort((a,b)=>a.start-b.start);
  }
  function dialog(title) {
    panel.replaceChildren();
    const head=add(panel,'header');
    add(head,'h2','',title).id='plan-dialog-title';
    button(head,'plan-close','×',()=>panel.close()).setAttribute('aria-label','Schließen');
    if(!panel.open)panel.showModal();
    panel.scrollTop=0;
  }
  function edit(day,item) {
    editing=item?.index??null;
    editor.querySelector('h2').textContent=item?'Termin bearbeiten':'Neuer Termin';
    by('event-title').value=item?.summary||'';
    const start=item?.start||midnight(day);
    if(!item)start.setHours(9);
    by('event-start').value=format(start);
    by('event-end').value=format(item?.end||new Date(+start+3600000));
    by('event-place').value=item?.location||'';
    by('event-end').setCustomValidity('');
    editor.showModal();
  }
  by('event-start').onchange=()=>{
    const start=date(by('event-start').value);
    if(Number.isFinite(+start))by('event-end').value=format(new Date(+start+3600000));
    by('event-end').setCustomValidity('');
  };
  by('event-end').oninput=e=>e.target.setCustomValidity('');
  by('save-event').onsubmit=e=>{
    e.preventDefault();
    const input=by('event-title'),end=by('event-end');
    const item={summary:input.value.trim(),dtstart:by('event-start').value,dtend:end.value,location:by('event-place').value.trim()};
    if(!item.summary)return input.focus();
    if(item.dtend<=item.dtstart){end.setCustomValidity('Das Ende muss nach dem Beginn liegen.');return end.reportValidity();}
    const list=personal();
    list[editing??list.length]=item;
    localStorage.setItem(manual,JSON.stringify(list));
    editor.close();
    jump(date(item.dtstart));
  };
  by('cancel-event').onclick=()=>editor.close();
  function details(e) {
    dialog(e.summary);
    add(panel,'p','plan-kind',e.blockId?'Blockkurs':e.index!=null?'Eigener Termin':'Stundenplan');
    add(panel,'p','',long(e.start)+' · '+when(e));
    if(!same(e.start,e.end)&&!e.allDay)add(panel,'p','','Ende am '+long(e.end));
    if(e.location)add(panel,'p','',e.location);
    if(e.professor||e.group)add(panel,'p','',[e.professor,e.group].filter(Boolean).join(' · '));
    source(panel,e);
    for(const other of events.filter(o=>o!==e && overlaps(e,o)))add(panel,'p','plan-notice','Überschneidung mit '+other.summary);
    if(e.index!=null){
      button(panel,'ink','Bearbeiten',()=>{panel.close();edit(e.start,e);});
      button(panel,'guide-link','Termin löschen',()=>{
        if(!confirm('„'+e.summary+'“ löschen?'))return;
        const list=personal();list.splice(e.index,1);localStorage.setItem(manual,JSON.stringify(list));panel.close();render();
      });
    } else {
      button(panel,'ink','Zur Aufnahme',()=>{panel.close();record(e);});
      if(e.blockId)button(panel,'guide-link','Blockkurse ändern',chooseBlocks);
    }
  }
  async function chooseBlocks() {
    dialog('Blockkurse');
    const p=profile();
    const info=add(panel,'p','',p?.degreeProgram||'');
    const load=add(panel,'p','searching','Suche im Hochschulplan …');
    let available=[],error='';
    if(!p?.universityName||!p.degreeProgram||!parseInt(p.currentSemester,10)) {
      load.textContent='Ergänze zuerst dein Fachsemester und deinen Studiengang.';
      button(panel,'ink','Zum Profil',()=>{panel.close();setup();});
      return;
    }
    try {
      const r=await api('/api/schedule/discover',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({universityName:p.universityName,degreeProgram:p.degreeProgram,semester:parseInt(p.currentSemester,10),search:false})});
      const data=await r.json();
      if(!r.ok)throw Error(data.error);
      available=data.blocks||[];
      if(!available.length)error='Für diesen Studiengang wurden keine öffentlichen Blocktermine erkannt.';
      if(data.term)info.textContent+=' · '+data.term;
    } catch {error='Die Hochschule ist gerade nicht erreichbar.';}
    if(!load.isConnected || !panel.open)return;
    load.classList.remove('searching');
    load.textContent=error || 'Wähle deine Kurse aus. Ein Klick auf den Titel zeigt alle Termine, auch die bereits vergangenen.';
    if(!available.length&&!blocks.length){
      button(panel,'ink','Stundenplan suchen',()=>{panel.close();setup();});
      return;
    }
    let choice=blocks;
    const host=add(panel,'div','block-host');
    const save=button(panel,'ink','Auswahl speichern',async()=>{
      save.disabled=true;
      try{
        const r=await api('/api/schedule/blocks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({blocks:choice})});
        if(!r.ok)throw Error();
        await refresh();panel.close();
        const focus=choice.find(e=>Date.parse(e.dtend)>Date.now())||choice.at(-1);
        if(focus)jump(date(focus.dtstart));
        notify('Blockkurse im Kalender aktualisiert.','success');
      }catch{load.textContent='Speichern fehlgeschlagen. Bitte lade die Seite neu.';}
      finally{save.disabled=false;}
    });
    let conflicts;
    function change(next){
      choice=next;
      save.textContent=choice.length?choice.length+' Blocktermine übernehmen':'Keine Blocktermine übernehmen';
      conflicts([...events.filter(e=>!e.blockId),...choice]);
    }
    conflicts=blockChoices(host,available,blocks,change);
    change(blocks);
  }
  function jump(d) {selected=midnight(d);render();}
  const onDay=d=>events.filter(e=>e.start<advance(d,1)&&e.end>d);
  function rail(){
    const next=events.find(e=>e.end>Date.now());
    const card=by('plan-upcoming');
    card.replaceChildren();
    if(next) {
      const b=button(card,'next-tile','',()=>jump(next.start));
      add(b,'small','',next.start<=Date.now()?'Jetzt':'Als Nächstes');
      add(b,'strong','',next.summary);
      add(b,'span','',localDate(next.start,{weekday:'short',day:'numeric',month:'short'})+' · '+when(next));
      if(next.location)add(b,'span','',next.location);
    } else button(card,'next-tile','Stundenplan suchen →',setup);
    const count=new Set(blocks.map(e=>e.blockId)).size;
    by('block-note').textContent=count?count+' ausgewählt · '+blocks.length+' Termine':'Kurse auswählen';
    const day=by('plan-day');day.replaceChildren();
    add(day,'h3','',long(selected));
    const list=onDay(selected);
    if(!list.length)add(day,'p','','Keine Termine');
    for(const e of list){
      const b=button(day,'agenda-entry','',()=>details(e));
      add(b,'small','',when(e)+(e.blockId?' · Blockkurs':''));
      add(b,'strong','',e.summary);
      if(e.location)add(b,'span','',e.location);
    }
    button(day,'day-add','+ Termin hinzufügen',()=>edit(selected));
  }
  function month() {
    const first=new Date(selected.getFullYear(),selected.getMonth(),1), start=monday(first);
    const days=Math.ceil(((first.getDay()+6)%7+new Date(first.getFullYear(),first.getMonth()+1,0).getDate())/7)*7;
    const wrap=add(grid,'div','month-grid');
    for(let i=0;i<7;i++) add(wrap,'div','month-label',short(advance(start,i)));
    for(let i=0;i<days;i++) {
      const d=advance(start,i),items=onDay(d);
      const cell=add(wrap,'div','month-cell'+(d.getMonth()!==selected.getMonth()?' outside':'')+(same(d,selected)?' chosen':''));
      const day=button(cell,'month-date','',()=>jump(d));
      day.setAttribute('aria-label',long(d)+', '+items.length+' Termine');
      add(day,'span',same(d,new Date())?'now':'',d.getDate());
      for(const e of items.slice(0,3)){
        const b=button(cell,'month-event'+(e.blockId?' block-event':e.index!=null?' own-event':''),(e.allDay?'':time(e.start)+' ')+e.summary,()=>details(e));
        if(!e.blockId && e.index==null){
          const accent=getCourseAccent(e.summary);
          b.style.background=accent.subtle;
          b.style.color=accent.text;
          b.style.borderLeft='2px solid '+accent.color;
        }
        b.title=e.summary+' · '+when(e);
      }
      if(items.length>3)button(cell,'day-add','+'+(items.length-3)+' weitere',()=>{monthly=false;jump(d);});
    }
  }
  function week(){
    const start=monday(selected);
    const days=Array.from({length:7},(_,i)=>advance(start,i));
    const visible=events.filter(e=>e.end>start && e.start<advance(start,7) && !e.allDay);
    const from=Math.min(8,...visible.map(e=>same(e.start,e.end)?e.start.getHours():0));
    const to=Math.max(18,...visible.map(e=>same(e.start,e.end)?Math.ceil(e.end.getHours()+e.end.getMinutes()/60):24));
    const wrap=add(grid,'div','week-grid');
    const head=add(wrap,'div','week-head');
    const thursday=days[3], year=new Date(thursday.getFullYear(),0,1);
    add(head,'small','','KW '+Math.ceil((Math.round((thursday-year)/86400000)+1)/7));
    const body=add(wrap,'div','week-body');
    body.style.setProperty('--hours',to-from);
    const axis=add(body,'div','time-axis');
    for(let i=from;i<to;i++)add(axis,'div','',pad(i)+':00');
    for(const d of days) {
      const col=add(head,'div','week-name');
      const day=button(col,'date-button'+(same(d,selected)?' chosen':''),'',()=>jump(d));
      day.setAttribute('aria-label',long(d));
      add(day,'span','',short(d));
      add(day,'strong',same(d,new Date())?'now':'',d.getDate());
      const daily=onDay(d);
      for(const e of daily.filter(e=>e.allDay))button(col,'month-event',e.summary,()=>details(e));
      const strip=add(body,'div','day-column'+(same(d,selected)?' chosen':'')+(d.getDay()%6===0?' weekend':''));
      const meetings=daily.filter(e=>!e.allDay).map(e=>({...e}));
      position(meetings);
      const offset=t=>t.getHours()+t.getMinutes()/60-from;
      const pct=n=>n*100/(to-from)+'%';
      for(const e of meetings){
        const top=e.start<d?0:offset(e.start),bottom=e.end>=advance(d,1)?to-from:offset(e.end);
        const b=button(strip,'timed'+(e.blockId?' block-event':e.index!=null?' own-event':''),'',()=>details(e));
        if(!e.blockId && e.index==null){
          const accent=getCourseAccent(e.summary);
          b.style.background=accent.subtle;
          b.style.borderLeftColor=accent.color;
          b.style.color=accent.text;
        }
        Object.assign(b.style,{top:pct(top),height:'calc('+pct(bottom-top)+' - 4px)',left:'calc('+e.lane*e.width+'% + 3px)',width:'calc('+e.width+'% - 6px)'});
        b.title=[e.summary,when(e),e.group,e.location].filter(Boolean).join(' · ');
        if(e.blockId)add(b,'small','','Blockkurs');
        add(b,'strong','',e.summary);
        add(b,'span','',when(e));
        if(e.location)add(b,'span','room',e.location);
      }
      const now=new Date();
      if(same(d,now)&&offset(now)>=0&&offset(now)<to-from)add(strip,'div','now-line').style.top=pct(offset(now));
    }
  }
  function render(){
    collect();
    const label=by('plan-month');
    label.textContent=localDate(selected,{month:'long'})+' ';
    add(label,'span','',selected.getFullYear());
    by('plan-week').setAttribute('aria-pressed',String(!monthly));
    by('plan-monthly').setAttribute('aria-pressed',String(monthly));
    const scroll=grid.scrollLeft;
    grid.replaceChildren();
    if(monthly)month();else week();
    grid.scrollLeft=scroll;
    rail();
  }
  function shift(n) {
    jump(monthly ? new Date(selected.getFullYear(),selected.getMonth()+n,1) : advance(selected,7*n));
  }
  by('plan-prev').onclick=()=>shift(-1);
  by('plan-next').onclick=()=>shift(1);
  by('plan-today').onclick=()=>jump(new Date());
  by('plan-week').onclick=()=>{monthly=false;render();};
  by('plan-monthly').onclick=()=>{monthly=true;render();};
  by('plan-add').onclick=()=>edit(selected);
  by('plan-blocks').onclick=chooseBlocks;
  setInterval(()=>{if(grid.offsetWidth && !panel.open && !editor.open)render();},60000);
  return {
    set(imports,booked){
      regular=imports;blocks=booked;
      render();
      return events.filter(e=>e.index==null);
    },
    show(){render();}
  };
}
