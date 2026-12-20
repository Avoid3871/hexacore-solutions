import { blockChoices } from './blocks.js';
const days = ['So','Mo','Di','Mi','Do','Fr','Sa'];
function element(parent,tag,text) {
  const node=document.createElement(tag);
  if (text) node.textContent=text;
  parent.append(node);
  return node;
}
function source(parent,url,text) {
  if (!url || !URL.canParse(url) || new URL(url).protocol!=='https:') return;
  const a=element(parent,'a',text+' ↗');
  a.target='_blank';
  a.rel='noreferrer';
  a.href=url;
}
export function reviewPlan(box,data,update) {
  box.replaceChildren();
  const header=element(box,'div');
  header.className='plan-head';
  element(header,'strong',data.term || 'Suchergebnis');
  source(header,data.source,'Original');
  source(header,data.periods,'Semesterzeiten');
  if (!data.rows.length && !data.blocks?.length) return;
  let blocks=data.selectedBlocks || [], checkConflicts;
  const items=[];
  function refresh() {
    const events=[];
    for (const item of items) {
      const {fields:f,row,checkbox,caption,title,details}=item;
      title.textContent=f.summary.value || 'Titel ergänzen';
      caption.textContent=[f.day.value && (row.date ? f.day.value : days[+f.day.value]),f.start.value+'–'+f.end.value,
        row.group, f.location.value,row.checkRoom && 'Raum prüfen'].filter(Boolean).join(' · ');
      details.classList.toggle('muted',!checkbox.checked);
      if (!checkbox.checked) continue;
      const dates=row.date ? [f.day.value] : data.dates.filter(d=>new Date(d+'T12:00').getDay()===+f.day.value);
      for (const date of dates) {
        const start=new Date(date+'T'+f.start.value),end=new Date(date+'T'+f.end.value);
        if (!f.summary.value.trim() || !(end>start)) {update(null); return;}
        events.push({summary:f.summary.value.trim(),location:f.location.value.trim(),group:row.group||'',
          dtstart:start.toISOString(),dtend:end.toISOString(),source:row.source||data.source});
      }
    }
    const all=[...events,...blocks];
    checkConflicts?.(all);
    update(all.sort((a,b)=>a.dtstart.localeCompare(b.dtstart)),!!data.blocks?.length);
  }
  for(const row of data.rows) {
    const line=element(box,'div');
    line.className='plan-row';
    const checkbox=element(line,'input');
    checkbox.type='checkbox';
    checkbox.checked=!row.group;
    checkbox.setAttribute('aria-label',[row.summary,row.group].filter(Boolean).join(' ')+' übernehmen');
    const details=element(line,'details');
    const summary=element(details,'summary');
    const title=element(summary,'strong');
    const caption=element(summary,'small');
    const form=element(details,'div');
    form.className='plan-edit';
    function field(name,value,type='text') {
      const label=element(form,'label',name);
      const input=element(label,type==='day'?'select':'input');
      if(type==='day') days.forEach((day,i)=>input.add(new Option(day,i)));
      else input.type=type;
      input.value=value;
      input.maxLength=180;
      input.addEventListener('input',refresh);
      return input;
    }
    const fields={summary:field('Fach',row.summary),location:field('Raum',row.location),
      day:field(row.date?'Datum':'Wochentag',row.date||row.weekday,row.date?'date':'day'),
      start:field('Beginn',row.start,'time'),end:field('Ende',row.end,'time')};
    if(row.source) source(details,row.source,'Eintrag prüfen');
    items.push({fields,row,checkbox,caption,title,details});
    checkbox.onchange=()=>{
      if(row.group && checkbox.checked) for(const other of items) {
        if(other.row.summary===row.summary && other.row.group && other.row!==row) other.checkbox.checked=false;
      }
      refresh();
    };
  }
  if(data.blocks?.length) {
    element(box,'h3','Blockkurse');
    element(box,'small','Wähle die Kurse, die du belegst. Ein Häkchen übernimmt alle Termine.');
    checkConflicts=blockChoices(box,data.blocks,blocks,chosen=>{blocks=chosen;refresh();});
  }
  const label=element(box,'label');
  label.className='subject-choice';
  const create=element(label,'input');
  create.type='checkbox';
  create.id='create-subjects';
  create.checked=true;
  label.append('Ausgewählte Fächer auch unter „Fächer“ anlegen');
  refresh();
}
