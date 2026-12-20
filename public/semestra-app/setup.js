import { reviewPlan } from './plan-review.js';
export function renderSources(box, notes) {
  for (const note of notes) {
    const row = document.createElement('p');
    row.textContent = note.text;
    box.append(row);
    for (const source of note.links) {
      if (!URL.canParse(source.url) || new URL(source.url).protocol !== 'https:') continue;
      const link = document.createElement('a');
      link.textContent = source.title + ' ↗';
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      row.append(link);
    }
  }
}

export function createSetup(api, onSaved) {
  const byId = id => document.getElementById(id);
  const dialog = byId('setup');
  const form = byId('setup-form');
  const school = byId('campus');
  const program = byId('program');
  const key = byId('campus-key');
  const list = byId('matches');
  const programList = byId('program-matches');
  const programHint = byId('program-hint');
  const next = byId('advance');
  const status = byId('setup-status');
  const video = dialog.querySelector('video');
  const motion = byId('motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let step = 0, presets = [], connected = false, busy = false;
  const found=byId('found-plan'), message=byId('plan-message'), term=byId('profile-term');
  let searchId=0, allowSearch=false, searchedFor='', invalidPlan=false;
  let profile, savedNotes, request, plan, researchNotes, researchNotice;
  const picker = byId('setup-ics');
  const review = byId('ics-review');
  const pick = byId('pick-ics');
  function planState() {
    review.hidden = !plan?.text;
    byId('plan-warning').hidden=!plan || !!plan.text;
    found.hidden = step !== 2 || !found.childElementCount || !!plan?.text;
    pick.hidden = !!plan?.text;
    dialog.classList.toggle('has-plan',!found.hidden);
    if(step===2) pick.classList.toggle('compact',!found.hidden);
    byId('skip-plan').hidden = step !== 2 || (!plan && !invalidPlan);
    if (step === 2) next.querySelector('span').textContent = plan ? count()+' übernehmen' : 'Ohne Stundenplan weiter';
  }
  function clearPlan() {
    plan = null;
    picker.value = '';
    status.textContent = '';
    planState();
  }
  byId('clear-ics').onclick = () => {clearPlan(); findPlan();};
  byId('skip-plan').onclick = () => { invalidPlan=false; clearPlan(); overview(); };
  pick.onclick = () => picker.click();
  pick.ondragover = e => e.preventDefault();
  pick.ondrop = e => { e.preventDefault(); preview(e.dataTransfer.files[0]); };
  picker.onchange = () => preview(picker.files[0]);
  async function preview(file) {
    if (!file || busy) return;
    searchId++;
    message.classList.remove('searching');
    const previous=plan;
    invalidPlan=false;
    lock(true);
    status.textContent = 'Termine werden geprüft …';
    try {
      if (file.size > 2*1024*1024 || !/\.ics$/i.test(file.name)) throw Error('Wähle eine .ics-Datei bis 2 MB.');
      const text = await file.text();
      const {events,limited} = await post('/api/schedule/preview',{icsContent:text});
      plan = {text,events};
      message.textContent='Prüfe die Datei vor der Übernahme.';
      const nextEvent = events.find(e => Date.parse(e.dtend) >= Date.now()) || events[0];
      review.querySelector('strong').textContent = file.name + ' · ' + count();
      review.querySelector('p').textContent = nextEvent.summary + ' · ' + new Date(nextEvent.dtstart).toLocaleString('de-DE',{dateStyle:'medium',timeStyle:'short'});
      review.querySelector('small').textContent = (limited ? 'Maximal 400 Termine pro Serie. ' : '') +
        'Ersetzt beim Abschluss den importierten Plan. Eigene Termine bleiben erhalten.';
      status.textContent = '';
      planState();
    } catch (error) { plan=previous; picker.value=''; status.textContent = error.message; planState(); }
    finally { lock(false); }
  }
  function count() { return plan.events.length === 1 ? '1 Termin' : plan.events.length + ' Termine'; }


  async function post(url, body, signal) {
    const res = await api(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Bitte versuche es erneut.');
    return data;
  }

  function showStep(index) {
    step = index;
    status.textContent = '';
    dialog.dataset.step = index;
    dialog.querySelectorAll('li').forEach((el, i) => {
      if (i === index) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
      el.classList.toggle('done', i < index);
    });
    form.querySelectorAll('section').forEach((section, i) => {
      section.hidden = i !== index;
      section.querySelectorAll('input').forEach(input => input.disabled = section.hidden);
    });
    key.required = !connected;
    key.placeholder = connected ? 'Verbunden · zum Ersetzen eingeben' : 'Schlüssel einfügen';
    byId('previous').hidden = index === 0;
    byId('skip-key').hidden = index !== 1;
    next.querySelector('span').textContent = ['Weiter', connected ? 'Hochschule erkunden' : 'Verbinden und suchen', '', 'Zum Lernbereich'][index];
    planState();
    const heading = form.querySelector('section:not([hidden]) h1');
    heading.tabIndex = -1;
    dialog.scrollTop = 0;
    if (dialog.open) (index === 1 && !connected ? key : index === 0 ? school : heading).focus({preventScroll:true});
  }

  const normalized = value => value.trim().toLocaleLowerCase('de');
  const preset = () => {
    const q = normalized(school.value);
    if (!q) return undefined;
    const exact = presets.find(p => [p.name, p.shortName, p.id].some(v => normalized(v) === q));
    if (exact) return exact;
    const compact = q.replace(/[\s-]+/g, '');
    if (compact === 'othaw' || compact === 'hawaw') {
      return presets.find(p => p.id === 'oth-aw');
    }
    const words = q.split(/\s+/).filter(Boolean);
    const matching = presets.filter(p =>
      words.every(word => normalized([p.name, p.shortName, p.city].join(' ')).includes(word))
    );
    return matching.length === 1 ? matching[0] : undefined;
  };

  function updateProgramHint() {
    const matched = preset();
    const countPrograms = matched?.sampleDegreePrograms?.length || 0;
    if (programHint) {
      programHint.textContent = countPrograms ? `${countPrograms} Vorschläge verfügbar` : '';
    }
  }

  function attachCombobox(input, box, getItems, onSelect, { prefix = 'opt', openOnEmpty = true } = {}) {
    let activeIndex = -1;
    function hide() {
      box.hidden = true;
      activeIndex = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function show(forceAll = false) {
      hide();
      const raw = forceAll ? '' : normalized(input.value);
      if (!raw && !openOnEmpty) return;
      const items = getItems(raw);
      if (!items.length) return;
      box.replaceChildren(...items.map((item, i) => {
        const row = document.createElement('div');
        row.role = 'option';
        row.id = `${prefix}-${i}`;
        row.textContent = item;
        row.onmousedown = e => e.preventDefault();
        row.onclick = () => {
          input.value = item;
          input.setSelectionRange(0, 0);
          hide();
          onSelect?.(item);
        };
        return row;
      }));
      box.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }
    input.addEventListener('input', () => show(false));
    input.addEventListener('click', () => show(true));
    input.addEventListener('blur', hide);
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (box.hidden) show(false);
        if (box.hidden) return;
        activeIndex = (activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + box.childElementCount) % box.childElementCount;
        Array.from(box.children).forEach((row, i) => row.setAttribute('aria-selected', String(i === activeIndex)));
        input.setAttribute('aria-activedescendant', box.children[activeIndex].id);
        box.children[activeIndex].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && activeIndex >= 0 && !box.hidden) {
        e.preventDefault();
        const chosen = box.children[activeIndex].textContent;
        input.value = chosen;
        input.setSelectionRange(0, 0);
        hide();
        onSelect?.(chosen);
      } else if (e.key === 'Escape' && !box.hidden) {
        e.preventDefault();
        hide();
      }
    });
    return { show, hide };
  }

  const programCombo = attachCombobox(
    program,
    programList,
    q => {
      const matched = preset();
      const programs = matched?.sampleDegreePrograms || [];
      if (!programs.length) return [];
      const words = q ? q.split(/\s+/).filter(Boolean) : [];
      return programs.filter(name => words.every(word => normalized(name).includes(word))).slice(0, 24);
    },
    () => term.focus(),
    { prefix: 'prog', openOnEmpty: true }
  );

  attachCombobox(
    school,
    list,
    q => {
      const words = q ? q.split(/\s+/).filter(Boolean) : [];
      return presets
        .filter(p => words.every(word => normalized([p.name, p.shortName, p.city].join(' ')).includes(word)))
        .slice(0, 6)
        .map(p => p.name);
    },
    () => {
      updateProgramHint();
      program.focus();
      programCombo.show(true);
    },
    { prefix: 'uni', openOnEmpty: true }
  );

  school.addEventListener('input', updateProgramHint);
  school.addEventListener('change', updateProgramHint);
  program.addEventListener('focus', () => {
    updateProgramHint();
    if (!program.value.trim()) programCombo.show(true);
  });

  function campusData() {
    return { universityName: preset()?.name || school.value.trim(), degreeProgram: program.value.trim() };
  }
  async function findPlan() {
    const id=++searchId;
    found.replaceChildren();
    byId('retry-plan').hidden=true;
    invalidPlan=false;
    clearPlan();
    const semester=Number(term.value.trim());
    if(!semester) {
      message.textContent='Für die automatische Suche fehlt dein Fachsemester. Ergänze es im ersten Schritt oder nutze eine Kalenderdatei.';
      return;
    }
    message.textContent='Semestra sucht den offiziellen Plan für dein '+semester+'. Semester …';
    message.classList.add('searching');
    try {
      const data=await post('/api/schedule/discover',{...campusData(),semester,search:allowSearch});
      if(id!==searchId || !dialog.open) return;
      if (!data.rows.length && !data.blocks?.length) {
        message.textContent=data.needsKey ? 'Für diese Hochschule braucht die Suche eine Gemini-Verbindung. Alternativ kannst du deinen Kalender importieren.' :
          'Keine eindeutigen Termine gefunden. Prüfe den Originalplan oder importiere eine Kalenderdatei.';
        if (data.source) reviewPlan(found,data,()=>{});
        byId('retry-plan').hidden=false;
        planState();
        return;
      }
      const groups=data.rows.some(r=>r.group);
      message.textContent=semester+'. Semester · '+(groups ? 'Wähle deine Gruppe. ' : '')+
        'Tippe auf ein Fach, um Zeiten und Räume zu ändern. '+(data.dates ? (data.blocks?.length ? 'Wähle unten deine Blockkurse. Einzeltermine bitte im Original prüfen.' : 'Einzeltermine bitte im Original prüfen.') : 'Prüfe die Quellen der KI-Suche.');
      byId('plan-warning').hidden=false;
      reviewPlan(found,data,(events,hasBlocks)=>{
        invalidPlan=events===null;
        plan=events?.length ? {events,hasBlocks} : null;
        status.textContent=invalidPlan?'Prüfe Titel und Uhrzeiten. Das Ende muss nach dem Beginn liegen.':'';
        planState();
      });
    } catch(error) {
      if(id!==searchId) return;
      message.textContent=error.message;
      byId('retry-plan').hidden=false;
    } finally { if(id===searchId) message.classList.remove('searching'); }
  }
  byId('retry-plan').onclick=()=>findPlan();
  function timetable(notes, notice = '') {
    researchNotes = notes;
    researchNotice = notice;
    showStep(2);
    const signature=JSON.stringify([campusData(),term.value,allowSearch]);
    if (signature!==searchedFor || !plan) findPlan();
    searchedFor=signature;
  }
  function overview() {
    searchId++;
    message.classList.remove('searching');
    const notes = researchNotes, notice = researchNotice;
    const box = byId('campus-summary');
    const data = campusData();
    box.replaceChildren();
    function add(tag, text, parent = box) {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    }
    function link(parent, text, url) {
      if (!URL.canParse(url) || new URL(url).protocol !== 'https:') return;
      const a = add('a',text + ' ↗',parent);
      a.href = url;
      a.target = '_blank';
      a.rel = 'noreferrer';
    }
    add('strong', data.universityName);
    if (data.degreeProgram) add('div',data.degreeProgram);
    if (preset()?.defaultLmsUrl) link(box, 'Lernplattform (Vorschlag)',preset().defaultLmsUrl);
    if (notice) add('p',notice);
    if(term.value) add('div',term.value+'. Fachsemester');
    add('div', connected ? 'Gemini verbunden' : 'Ohne Gemini');
    add('div', plan ? count() + ' im Stundenplan' : 'Stundenplan unverändert');
    if(plan && !plan.text) {
      const subjects=[...new Set(plan.events.map(e=>e.summary))];
      add('small',subjects.join(' · '));
      if(byId('create-subjects')?.checked) add('small','Fehlende Fächer werden beim Abschluss angelegt.');
    }
    if (notes.length) {
      const details = add('details','');
      add('summary','Hochschulinfos und Quellen',details);
      renderSources(details, notes);
    }
    showStep(3);
  }

  function lock(value) {
    busy = value;
    form.setAttribute('aria-busy',String(value));
    for (const btn of dialog.querySelectorAll('#advance,#previous,#leave-setup')) btn.disabled = value;
    key.readOnly = value;
  }
  function skipKey() {
    allowSearch=false;
    request?.abort();
    key.value = '';
    lock(false);
    const data = campusData();
    timetable(profile.universityName === data.universityName && profile.degreeProgram === data.degreeProgram ? savedNotes : []);
  }
  byId('skip-key').onclick = skipKey;
  byId('previous').onclick = () => { if(step===2) searchId++; showStep(step-1); };
  form.addEventListener('invalid', e => {
    const details = e.target.closest('details');
    if (details) details.open = true;
  }, true);
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    if (step === 0) {
      if (school.value.trim() && !program.value.trim()) { status.textContent = 'Gib deinen Studiengang ein.'; program.focus(); return; }
      if (!school.value.trim()) { status.textContent = 'Gib deine Hochschule ein.'; return; }
      if (term.value && (!/^\d{1,2}$/.test(term.value) || +term.value<1 || +term.value>30)) {status.textContent='Bitte gib dein Fachsemester als Zahl ein.'; term.focus(); return;}
      return showStep(1);
    }
    if (step === 2) { if (!invalidPlan) overview(); return; }
    lock(true);
    const task = request = new AbortController();
    try {
      if (step === 1) {
        if (key.value.trim() || !connected) {
          status.textContent = 'Schlüssel wird geprüft …';
          byId('skip-key').disabled = true;
          await post('/api/ai/key',{ apiKey:key.value.trim(), preferredModel:'gemini-3.5-flash' },task.signal);
          key.value = '';
          connected = true;
          byId('skip-key').disabled = false;
        }
        allowSearch=true;
        status.textContent = 'Semestra sucht nach offiziellen Hochschulseiten …';
        byId('skip-key').textContent = 'Suche überspringen';
        const { notes } = await post('/api/universities/research', campusData(), task.signal);
        if (!task.signal.aborted) timetable(notes, notes.length ? '' : 'Keine belegten Hinweise gefunden. Du kannst später erneut suchen.');
      } else {
        const data = { ...campusData(), fullName:byId('given-name').value.trim(), email:byId('profile-email').value.trim(),
          currentSemester:byId('profile-term').value.trim(), gpaTarget:Number(byId('profile-grade').value || 0) };
        if (plan?.text) data.icsContent = plan.text;
        else if (plan) {
          const weekly=plan.events.filter(e=>!e.blockId);
          if(weekly.length) data.reviewedEvents=weekly;
          if(plan.hasBlocks) data.blocks=plan.events.filter(e=>e.blockId);
          data.createSubjects=byId('create-subjects')?.checked;
        }
        const saved = await post('/api/user/onboarding', data, task.signal);
        if (!reduced.matches) await dialog.querySelector('.setup-main').animate(
          [{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-12px) scale(.99)'}],
          {duration:270,easing:'ease-in'}).finished;
        dialog.close();
        await onSaved(saved,plan?.events);
      }
    } catch (error) {
      if (task.signal.aborted) return;
      if (step === 1 && !byId('skip-key').disabled) timetable([],error.message);
      else status.textContent = step === 1 ? 'Schlüssel konnte nicht bestätigt werden. Prüfe den Schlüssel und deine Verbindung.' : error.message;
    } finally {
      if (request === task) {
        lock(false);
        byId('skip-key').disabled = false;
        byId('skip-key').textContent = connected ? 'Ohne Suche fortfahren' : 'Ohne KI fortfahren';
      }
    }
  };

  function playback() {
    motion.classList.toggle('paused',video.paused);
    motion.title = video.paused ? 'Animation abspielen' : 'Animation pausieren';
    motion.setAttribute('aria-label',motion.title);
  }
  video.onplay = video.onpause = playback;
  video.onerror = () => { video.hidden = motion.hidden = true; dialog.querySelector('.study-art').classList.add('still'); };
  motion.onclick = () => video.paused ? video.play().catch(playback) : video.pause();
  reduced.onchange = () => { if (reduced.matches) video.pause(); };
  byId('help-open').onclick = () => byId('setup-help').showModal();
  byId('leave-setup').onclick = () => dialog.close();
  dialog.oncancel = e => { if (busy) e.preventDefault(); };
  dialog.onclose = () => {
    video.pause();
    key.value = '';
    plan = null;
    searchId++;
    document.body.classList.remove('booting');
  };
  return function open(data, replay = false, semester = '') {
    profile = data.profile;
    connected = data.googleConnected;
    savedNotes = data.notes || [];
    searchedFor='';
    allowSearch=false;
    found.replaceChildren();
    form.reset();
    clearPlan();
    form.querySelector('details').open = false;

    school.value = profile.universityName;
    program.value = profile.degreeProgram;
    byId('given-name').value = profile.fullName;
    byId('profile-email').value = profile.email;
    term.value = semester || profile.currentSemester?.match(/^\d{1,2}\b/)?.[0] || '';
    byId('profile-grade').value = profile.gpaTarget || '';
    byId('leave-setup').textContent = profile.onboardingCompleted ? 'Schließen' : 'Später einrichten';
    byId('skip-key').textContent = connected ? 'Ohne Suche fortfahren' : 'Ohne KI fortfahren';
    api('/api/universities').then(r=>r.json()).then(data => {
      presets = data.presets.filter(p=>p.id !== 'custom');
      updateProgramHint();
    }).catch(()=>{});
    showStep(0);
    dialog.classList.toggle('intro',replay || !profile.onboardingCompleted);
    dialog.showModal();
    dialog.focus({preventScroll:true});
    if (semester && program.value && school.value) timetable(savedNotes);
    video.muted = true;
    playback();
    if (!reduced.matches) video.play().catch(playback);
    const mark=dialog.querySelector('.study-art');
    mark.onanimationend=e=>{if(e.animationName==='enterMark')dialog.classList.remove('intro');};
  };
}
