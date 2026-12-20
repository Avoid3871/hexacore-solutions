export function add(parent,tag,cls='',text='') {
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=text;
  parent.append(node);
  return node;
}
export function localDate(value,opts={day:'numeric',month:'short'}) {
  return new Date(value).toLocaleDateString('de-DE',opts);
}
export function time(value) {
  return new Date(value).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
}
export function overlaps(a,b) {
  return Date.parse(a.dtstart)<Date.parse(b.dtend) && Date.parse(a.dtend)>Date.parse(b.dtstart);
}
export function source(parent,event,label='Original ↗') {
  if(!event.source || !URL.canParse(event.source) || new URL(event.source).protocol!=='https:')return;
  const link=add(parent,'a','block-source',label);
  link.href=event.source;
  link.target='_blank';
  link.rel='noreferrer';
}

// One choice per course, including continuations printed on other PDF pages.
export function blockChoices(parent,available,saved,change) {
  const box=add(parent,'section','block-list');
  const groups=new Map();
  const liveIds=new Set(available.map(e=>e.blockId));
  const selected=new Set(saved.map(e=>e.blockId));
  for (const e of [...available,...saved.filter(e=>!liveIds.has(e.blockId))]) {
    if(!groups.has(e.blockId))groups.set(e.blockId,[]);
    groups.get(e.blockId).push(e);
  }
  const lines=[];
  const update=()=>{
    const chosen=[...groups].filter(([id])=>selected.has(id)).flatMap(([,events])=>events);
    change(chosen);
    return chosen;
  };
  for (const [id,events] of groups) {
    const first=events[0];
    const row=add(box,'div','block-row');
    const check=add(row,'input');
    check.type='checkbox';
    check.checked=selected.has(id);
    check.setAttribute('aria-label',first.summary);
    const details=add(row,'details');
    const summary=add(details,'summary');
    add(summary,'strong','',first.summary);
    const future=events.filter(e=>Date.parse(e.dtend)>Date.now());
    add(summary,'small','',events.length+' Termine · '+(future.length?'Noch '+future.length+' ausstehend':'Abgeschlossen'));
    add(details,'small','block-teacher',[first.professor, id.split(':').at(-1)].filter(Boolean).join(' · '));
    for (const e of events) {
      const session=add(details,'div','block-date');
      add(session,'span','',localDate(e.dtstart,{day:'2-digit',month:'2-digit',year:'2-digit'}));
      add(session,'span','',time(e.dtstart)+'–'+time(e.dtend));
      add(session,'span','',e.location);
      lines.push({session,e});
    }
    const pages=new Map(events.map(e=>[e.source,e]));
    for(const e of pages.values())source(details,e,'Original · Seite '+e.source.split('#page=').at(-1)+' ↗');
    check.onchange=()=>{check.checked?selected.add(id):selected.delete(id);update();};
  }
  const warning=add(box,'div','block-conflicts');
  warning.role='status';
  return other=>{
    let conflicts=0;
    for(const {session,e} of lines) {
      const conflict=selected.has(e.blockId) && other.some(b=>b.blockId!==e.blockId && overlaps(e,b));
      session.classList.toggle('clash',conflict);
      if(conflict)conflicts++;
    }
    warning.textContent=conflicts?'Zeitüberschneidungen bei '+conflicts+' Blockterminen. Öffne die Kurse für Details.':'';
  };
}
