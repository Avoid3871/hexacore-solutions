const tour = [
  ['Deine erste Lernrunde','Starte mit einem Fach. Unter „Material“ kannst du ein Skript hochladen oder eine Frage mit eigener Lösung eingeben.','Material','import'],
  ['Alles an seinem Platz','Unter „Fächer“ verwaltest du deine Module. Die Bibliothek sammelt deine Notizen und zeigt, wie Themen zusammenhängen.','Bibliothek','vault'],
  ['Deine Woche','Im Plan findest du deine Termine. Unter „Aufnahme“ kannst du eine Vorlesung mit Zustimmung aller Beteiligten aufnehmen.','Plan','schedule'],
  ['Üben und vertiefen','Unter „Lernen“ wiederholst du offene Fragen. Probeklausuren nutzen Aufgaben aus einem Fach. „Verbindungen“ kombiniert Fächer mit gemeinsamen Themen.','Lernen','learning'],
  ['Du entscheidest','Im KI-Setup wählst du den Anbieter für die Analyse. Eigene Übungen mit Lösung funktionieren auch ohne KI.','KI-Setup','ai-settings']
];

export function createJourney({api,go,learn,material,readFile,profile}) {
  const box=document.getElementById('journey');
  let generation=0, busy=false;
  box.oncancel=e=>{if(busy)e.preventDefault();};
  box.onclose=()=>{generation++;box.replaceChildren();};
  async function json(path,body) {
    const response=await api('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const result=await response.json();
    if (!response.ok) throw Error(result.error||'Versuche es erneut.');
    return result;
  }
  function el(parent,tag,text='',cls='') {
    const node=document.createElement(tag);
    node.textContent=text;
    node.className=cls;
    parent.append(node);
    return node;
  }
  function button(parent,text,action,cls='guide-link') {
    const btn=el(parent,'button',text,cls);
    btn.type='button';
    btn.onclick=action;
    return btn;
  }
  function screen(step,title,copy,back) {
    box.replaceChildren();
    const header=el(box,'header');
    if(back) button(header,'← Zurück',back);
    el(header,'span',step);
    button(header,'×',()=>box.close(),'journey-close').setAttribute('aria-label','Schließen');
    const page=el(box,'section');
    const heading=el(page,'h2',title);
    heading.id='journey-title';
    heading.tabIndex=-1;
    el(page,'p',copy);
    if(!box.open) box.showModal();
    box.scrollTop=0;
    heading.focus({preventScroll:true});
    return page;
  }
  function intro(i=0) {
    const [title,copy,action,target]=tour[i];
    const page=screen('Einführung · '+(i+1)+' / '+tour.length,title,copy,i?()=>intro(i-1):null);
    const dots=el(page,'div','','guide-dots');
    tour.forEach((_,n)=>el(dots,'i','',n===i?'current':''));
    button(page,i===tour.length-1?'Material hinzufügen':'Weiter',()=>i===tour.length-1?start():intro(i+1),'ink');
    button(page,'Zu „'+action+'“',()=>{box.close();go(target);});
  }
  async function start(preferred) {
    const id=++generation;
    const loading=screen('Material','Fach auswählen','Deine Fächer werden geladen …');
    let courses;
    try { courses=await json('courses'); }
    catch(error) { loading.querySelector('p').textContent=error.message;return; }
    if(id!==generation || !box.open)return;
    let course=courses.find(c=>c.id===preferred), draft='', file, question='', solution='', topic='';
    function select() {
      const page=screen('1 / 2 · Fach','Wofür lernst du?',profile()?.degreeProgram||'Hier sammelst du später deine Unterlagen.');
      const list=el(page,'div','','course-choices');
      for(const c of courses) button(list,c.name,()=>{course=c;choose();},'guide-choice');
      const form=el(page,'form');
      const label=el(form,'label',courses.length?'Oder ein neues Fach':'Name deines ersten Fachs');
      const field=el(label,'input');
      field.required=true;
      field.maxLength=120;
      field.value=draft;
      field.placeholder='Fachname eingeben';
      const submit=el(form,'button','Weiter','ink');
      submit.type='submit';
      form.onsubmit=e=>{
        e.preventDefault();
        draft=field.value.trim();
        if(!draft)return field.focus();
        course=courses.find(c=>c.name.toLowerCase()===draft.toLowerCase())||{name:draft};
        choose();
      };
    }
    function choose() {
      const page=screen('2 / 2 · '+course.name,'Was hast du da?','Eine Datei oder eine einzelne Übung reicht für den Anfang.',select);
      button(page,'Skript oder Notizen',upload,'guide-choice');
      button(page,'Frage mit eigener Lösung',exercise,'guide-choice');
    }
    const root=()=> 'courses/'+encodeURIComponent(course.id);
    async function save(page,action) {
      if(busy)return;
      const status=page.querySelector('[role=status]');
      busy=true;
      const controls=[...box.querySelectorAll('button,input,textarea')];
      controls.forEach(n=>n.disabled=true);
      try {
        status.textContent='Wird gespeichert …';
        if(!course.id) {
          course=await json('courses',{name:course.name});
          courses.push(course);
        }
        await action(status);
      } catch(error) {
        status.textContent=error.message;
      } finally {
        controls.forEach(n=>n.disabled=false);
        busy=false;
      }
    }
    function exercise() {
      const page=screen(course.name,'Deine Übung','Schreib die Frage und die passende Antwort auf. Du kannst direkt ohne KI üben.',choose);
      const form=el(page,'form');
      function field(name,value,change,tag='textarea') {
        const input=el(el(form,'label',name),tag);
        input.required=true;
        input.value=value;
        input.maxLength=tag==='input'?120:8000;
        input.oninput=()=>change(input.value);
      }
      field('Thema',topic,v=>topic=v,'input');
      field('Frage',question,v=>question=v);
      field('Lösung',solution,v=>solution=v);
      const status=el(form,'small');
      status.role='status';
      el(form,'button','Speichern und üben','ink');
      form.onsubmit=e=>{
        e.preventDefault();
        if (![topic,question,solution].every(t=>t.trim())) {status.textContent='Bitte fülle alle drei Felder aus.';return;}
        save(page,async()=>{
          const result=await json(root()+'/exercises',{title:topic.trim(),taskText:question.trim(),solutionText:solution.trim()});
          box.close();
          learn(course.id,result.question?.id);
        });
      };
    }
    async function upload() {
      const page=screen(course.name,'Dein Material','Wähle eine Datei vom Gerät oder aus deinem synchronisierten Dropbox-Ordner.',choose);
      const input=el(page,'input');
      input.type='file';input.hidden=true;input.accept='.pdf,.txt,.md';
      const pick=button(page,file?.name||'Datei auswählen',()=>input.click(),'journey-drop');
      el(page,'small','PDF, TXT oder Markdown · bis 3,5 MB');
      const status=el(page,'small','KI-Verbindung wird geprüft …');
      status.role='status';
      function take(f) {
        if(!f || busy)return;
        if(!/\.(pdf|txt|md)$/i.test(f.name)||!f.size||f.size>3.5*1024*1024) {
          file=null; pick.textContent='Bitte kleinere oder andere Datei wählen'; return;
        }
        file=f;pick.textContent=f.name;
      }
      input.onchange=()=>take(input.files[0]);
      pick.ondragover=e=>e.preventDefault();
      pick.ondrop=e=>{e.preventDefault();take(e.dataTransfer.files[0]);};
      const ai=await json('ai/status').catch(()=>null);
      if(!page.isConnected)return;
      const ready=!!ai?.health?.ok;
      status.textContent=ready?(ai.activeProvider==='google'?'Die Analyse sendet die Unterlagen dieses Fachs an Google. Dabei können Kosten entstehen.':'Die Analyse läuft lokal mit Ollama.'):'Keine KI verbunden. Speichere die Datei lokal und analysiere sie später unter „Material“.';
      function submit(analyze) {
        if(!file){pick.textContent='Wähle zuerst eine Datei';return;}
        save(page,async info=>{
          const content=await readFile(file);
          const {document:doc}=await json(root()+'/documents',{filename:file.name,mimeType:file.type,content});
          if(!doc.textExtracted?.trim() && doc.status==='WARNING')return finish('Datei prüfen',doc.warning||'Kein lesbarer Text gefunden.',false);
          if(!analyze) return finish('Lokal gespeichert','Du findest die Datei unter „Material“. Für automatische Fragen verbinde eine KI.',false);
          try {
            info.textContent='Die Datei ist gespeichert. Analyse startet …';
            const result=await json(root()+'/import',{courseId:course.id});
            busy=false;
            box.querySelector('.journey-close').disabled=false;
            for(let attempt=0;attempt<120 && page.isConnected;attempt++){
              const job=await json('import-jobs/'+encodeURIComponent(result.jobId));
              if(!page.isConnected)return;
              if(job.status==='FAILED') throw Error(job.error||'Analyse fehlgeschlagen');
              if(job.status==='COMPLETED'){
                const {count}=await json('learning/questions?courseId='+encodeURIComponent(course.id));
                if(page.isConnected)finish(count?'Bereit zum Üben':'Noch keine Fragen',count?'Verfügbare Fragen in diesem Fach: '+count:'Prüfe, ob die Datei lesbaren Text enthält.',!!count);
                return;
              }
              info.textContent='Dein Fach wird analysiert. Du kannst das Fenster schließen und unter „Material“ weitermachen.';
              await new Promise(resolve=>setTimeout(resolve,1200));
            }
            if(page.isConnected)finish('Analyse läuft','Den Fortschritt siehst du unter „Material“.',false);
          } catch(error) {if(page.isConnected)finish('Datei gespeichert','Analyse nicht abgeschlossen. '+error.message,false);}
        });
      }
      if(ready) button(page,'Speichern und analysieren',()=>submit(true),'ink');
      button(page,'Nur lokal speichern',()=>submit(false),ready?'guide-link':'ink');
    }
    function finish(title,copy,practice) {
      const page=screen(course.name,title,copy);
      if(practice)button(page,'Jetzt üben',()=>{box.close();learn(course.id);},'ink');
      else button(page,'KI-Setup öffnen',()=>{box.close();go('ai-settings');},'ink');
      button(page,'Zum Material',()=>{box.close();material(course.id);});
    }
    if(course)choose();else select();
  }
  return {start,intro};
}
