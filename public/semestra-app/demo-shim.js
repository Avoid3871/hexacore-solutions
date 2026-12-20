// Static Browser Jury Demo Shim for Semestra on Vercel
// Intercepts /api/* requests using the exported demo-data.json snapshot so every tab works
// interactively in the browser without requiring a local Node/SQLite backend.
(function () {
  const realFetch = window.fetch.bind(window);
  let dataPromise = null;

  function loadData() {
    if (!dataPromise) {
      dataPromise = realFetch('./demo-data.json').then((r) => r.json());
    }
    return dataPromise;
  }

  function jsonResp(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Show a calm, non-intrusive notice bar noting this is the browser demo
  window.addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div');
    bar.style.cssText =
      'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:2000;background:#1d1d1f;color:#fff;font:600 12px/1.3 -apple-system,BlinkMacSystemFont,"Inter",sans-serif;padding:7px 14px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.22);display:flex;align-items:center;gap:10px;max-width:92vw;white-space:nowrap;';
    bar.innerHTML =
      '<span>Jury-Live-Demo (Beispieldaten im Browser)</span><a href="/semestra" style="color:#60a5fa;text-decoration:none;font-weight:700;">← Übersicht</a>';
    document.body.appendChild(bar);
  });

  const DEMO_ONBOARD_KEY = 'semestra_demo_onboarded_v1';
  if (new URLSearchParams(window.location.search).get('intro') === '1') {
    try { localStorage.removeItem(DEMO_ONBOARD_KEY); } catch {}
  }

  function buildDemoProfile(d, overrides = {}) {
    const base = d.userProfile || {
      scope: 'demo',
      profile: {
        id: 'demo-user',
        fullName: 'Jury-Gast',
        email: '',
        avatarInitials: 'J',
        universityId: 'oth-aw',
        universityName: 'OTH Amberg-Weiden (Ostbayerische Technische Hochschule)',
        universityCode: 'OTH Amberg-Weiden',
        degreeProgram: 'Wirtschaftspsychologie',
        degreeType: 'BACHELOR',
        currentSemester: '1',
        gpaTarget: 1.3,
        onboardingCompleted: false,
      },
      cognitiveProfile: { profileName: 'Noch nicht bestimmt', targetRetentionRate: 0.92 },
      googleConnected: false,
      notes: [],
      university: { id: 'oth-aw', shortName: 'OTH Amberg-Weiden' },
    };
    let done = false;
    let savedName = 'Jury-Gast';
    try {
      done = localStorage.getItem(DEMO_ONBOARD_KEY) === '1';
      savedName = localStorage.getItem(DEMO_ONBOARD_KEY + '_name') || savedName;
    } catch {}
    const mergedProfile = {
      ...base.profile,
      fullName: overrides.fullName || savedName,
      email: overrides.email || '',
      avatarInitials: (overrides.fullName || savedName).slice(0, 1).toUpperCase() || 'J',
      universityName: overrides.universityName || base.profile.universityName,
      degreeProgram: overrides.degreeProgram || base.profile.degreeProgram,
      currentSemester: overrides.currentSemester || base.profile.currentSemester || '1',
      gpaTarget: overrides.gpaTarget || base.profile.gpaTarget || 1.3,
      onboardingCompleted: overrides.onboardingCompleted !== undefined ? overrides.onboardingCompleted : done,
    };
    return { ...base, scope: 'demo', profile: mergedProfile, googleConnected: false, notes: [] };
  }

  window.fetch = async function (input, init) {
    const rawUrl = typeof input === 'string' ? input : input?.url || '';
    let urlObj;
    try {
      urlObj = new URL(rawUrl, window.location.origin);
    } catch {
      return realFetch(input, init);
    }
    const p = urlObj.pathname;
    if (!p.startsWith('/api/')) {
      return realFetch(input, init);
    }

    const d = await loadData();
    const method = (init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();

    if (p === '/api/courses' && method === 'GET') return jsonResp(d.courses || []);
    if (p === '/api/user/profile' || p === '/api/profile') return jsonResp(buildDemoProfile(d));
    if (p === '/api/user/onboarding' && method === 'POST') {
      let body = {};
      try { body = JSON.parse(init?.body || '{}'); } catch {}
      try {
        localStorage.setItem(DEMO_ONBOARD_KEY, '1');
        if (body.fullName) localStorage.setItem(DEMO_ONBOARD_KEY + '_name', body.fullName);
      } catch {}
      return jsonResp(buildDemoProfile(d, { ...body, onboardingCompleted: true }));
    }
    if (p === '/api/universities/research' && method === 'POST') {
      return jsonResp({ notes: [], demoMode: true });
    }
    if (p === '/api/ai/key' && method === 'POST') {
      return jsonResp({ ok: true, demoMode: true });
    }
    if (p === '/api/user/cognitive-profile' || p === '/api/cognitive-profile') return jsonResp(d.userProfile?.cognitiveProfile || { profileName: 'Noch nicht bestimmt', targetRetentionRate: 0.92 });
    if (p === '/api/universities') return jsonResp(d.universities || []);
    if (p === '/api/ai/status') return jsonResp(d.aiStatus || { activeProvider: 'google', googleKeyConfigured: false });
    if (p === '/api/moodle/status') return jsonResp({ connected: false, configured: false });
    if (p === '/api/schedule/calendar') return jsonResp(d.calendar || { events: [] });
    if (p === '/api/schedule/blocks') return jsonResp({ events: [] });
    if (p === '/api/knowledge/graph') return jsonResp(d.graph || { nodes: [], edges: [] });
    if (p === '/api/synergy/radar') return jsonResp(d.synergy || { hubs: [] });
    if (p === '/api/vault/notes') return jsonResp(d.vault || { notes: [] });
    if (p === '/api/vault/sync') return jsonResp({ synced: true, noteCount: (d.vault?.notes || []).length });
    if (p === '/api/studies') return jsonResp({ active: 'default', scopes: [] });

    if (p === '/api/learning/session') {
      const cid = urlObj.searchParams.get('courseId') || d.courses?.[0]?.id;
      return jsonResp(d.sessions?.[cid] || { questions: [], courseId: cid });
    }
    if (p === '/api/learning/attempt' && method === 'POST') {
      let body = {};
      try { body = JSON.parse(init?.body || '{}'); } catch {}
      const ans = String(body.userAnswer || '').trim();
      let isCorrect = ans.length > 0;
      let correctAnswer = '';
      let explanation = 'Auswertung im Demo-Modus (lokal im Browser).';
      for (const s of Object.values(d.sessions || {})) {
        const q = (s?.questions || []).find((x) => x.id === body.questionId);
        if (q) {
          correctAnswer = q.correctAnswer || '';
          explanation = q.explanation || explanation;
          if (Array.isArray(q.options) && q.options.length) {
            const opt = q.options.find((o) => o.id === ans || o.text === ans);
            isCorrect = Boolean(opt?.isCorrect);
          }
          break;
        }
      }
      return jsonResp({
        isCorrect,
        score: isCorrect ? 1 : 0,
        feedback: isCorrect ? 'Richtig beantwortet!' : 'Schau dir die Erklärung noch einmal an.',
        explanation,
        correctAnswer,
        xpEarned: isCorrect ? 15 : 5,
        evaluationMethod: 'DEMO_BROWSER',
      });
    }

    const rMatch = p.match(/^\/api\/courses\/([^/]+)\/readiness$/);
    if (rMatch) return jsonResp(d.readiness?.[decodeURIComponent(rMatch[1])] || { readinessPercentage: 0 });

    const dMatch = p.match(/^\/api\/courses\/([^/]+)\/documents$/);
    if (dMatch) return jsonResp(d.docs?.[decodeURIComponent(dMatch[1])] || { documents: [] });

    const eMatch = p.match(/^\/api\/exams\/predictive\/([^/]+)$/);
    if (eMatch && method === 'GET') {
      const cid = decodeURIComponent(eMatch[1]);
      return jsonResp(d.exams?.[cid] || { tasks: [] });
    }
    if (p === '/api/exams/predictive/submit' && method === 'POST') {
      let body = {};
      try { body = JSON.parse(init?.body || '{}'); } catch {}
      const exam = d.exams?.[body.courseId] || { tasks: [], courseName: 'Kurs' };
      const answers = body.taskAnswers || {};
      let earned = 0;
      let total = 0;
      const taskResults = (exam.tasks || []).map((t) => {
        const max = t.points || 4;
        total += max;
        const val = String(answers[t.taskNumber] || '').trim();
        let got = 0;
        if (t.options?.length) {
          const picked = t.options.find((o) => o.id === val);
          if (picked?.isCorrect) got = max;
        } else if (val.length >= 12) {
          got = Math.round(max * 0.75);
        }
        earned += got;
        return {
          taskNumber: t.taskNumber,
          title: t.title,
          earnedPoints: got,
          maxPoints: max,
          feedback: got === max ? 'Vollständig richtig gelöst (Demo-Auswertung).' : 'Im Lernmodus noch einmal gezielt wiederholen.',
          solution: t.solution?.finalAnswer || '',
          rubricResults: [],
        };
      });
      const pct = total > 0 ? Math.round((earned / total) * 100) : 0;
      const grade = pct >= 90 ? '1.3' : pct >= 80 ? '1.7' : pct >= 65 ? '2.7' : pct >= 50 ? '3.7' : '5.0';
      return jsonResp({
        courseName: exam.courseName || 'Kurs',
        earnedPoints: earned,
        totalPoints: total,
        percentage: pct,
        grade,
        gradeNote: pct >= 50 ? 'Bestanden (Demo-Auswertung)' : 'Noch üben (Demo-Auswertung)',
        passed: pct >= 50,
        taskResults,
      });
    }

    const hMatch = p.match(/^\/api\/exams\/predictive\/history\/([^/]+)$/);
    if (hMatch) return jsonResp({ submissions: [] });

    if (p.startsWith('/api/science/files/')) {
      return realFetch('/papers/' + p.slice('/api/science/files/'.length));
    }

    return jsonResp({ ok: true, demoMode: true });
  };
})();
