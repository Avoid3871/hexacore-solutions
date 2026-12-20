import { useState } from 'react';
import { Footer } from './Footer';

interface PreviewScreen {
  id: string;
  label: string;
  title: string;
  description: string;
  image: string;
}

const SCREENS: PreviewScreen[] = [
  {
    id: 'learning',
    label: 'Lernen',
    title: 'Adaptive Lern-Sessions mit Live-Countdown',
    description:
      'Active Recall, Multiple Choice und Transferfragen direkt aus den eigenen Kursunterlagen — gesteuert über FSRS Spaced Repetition statt blindem Folienlesen.',
    image: '/semestra/01_learning_practice.png',
  },
  {
    id: 'courses',
    label: 'Meine Fächer',
    title: 'Klare Modul-Übersicht für die OTH Amberg-Weiden',
    description:
      'Farblich getrennte Fächer mit Readiness, Stoffabdeckung und Klausurterminen — optimiert für Wirtschaftspsychologie (AWP-1wv) und erweiterbar auf alle Studiengänge.',
    image: '/semestra/04_my_courses.png',
  },
  {
    id: 'exam',
    label: 'Probeklausur',
    title: 'Geführte 3-Schritt-Klausursimulation',
    description:
      'Fach wählen, Vorlesungsbereich festlegen, optional Beispielklausur hochladen und Frage 1 bis 12 ruhig durchgehen — inklusive Auswertung und Lernlücken-Liste.',
    image: '/semestra/08_exam_simulation.png',
  },
  {
    id: 'schedule',
    label: 'Stundenplan',
    title: 'Echter .ics-Stundenplan integriert',
    description:
      'Alle Vorlesungen des Semesters in einer übersichtlichen Wochenansicht mit „Als Nächstes“-Karte und direkter Zuordnung zu den Kursen.',
    image: '/semestra/06_schedule.png',
  },
  {
    id: 'graph',
    label: 'Wissensgraph',
    title: 'Interaktive Vernetzung über Fächergrenzen',
    description:
      'Zeigt visuell, welche Begriffe aus Statistik, Psychologie, Wirtschaftsmathematik und Informationsmanagement direkt ineinandergreifen.',
    image: '/semestra/10_knowledge_graph.png',
  },
  {
    id: 'focus',
    label: 'Fokus-Timer',
    title: 'Ruhiger, animierter Konzentrations-Timer',
    description:
      'Integrierte Pomodoro- und Deep-Work-Sessions (25 / 50 / 5 / 15 Min) mit Tagesstatistik — direkt mit dem aktuellen Fach verknüpft.',
    image: '/semestra/11_focus_timer_tab.png',
  },
  {
    id: 'science',
    label: 'Wissenschaft',
    title: 'Aufgebrochenes Research Paper & 25-S.-Report',
    description:
      'Synthese aus über 70 Primärstudien (N > 150.000): 31 geprüfte Lernmethoden, Dunlosky (2013), FSRS, Widerlegung des VARK-Mythos (d = 0,00) und KLI-Framework.',
    image: '/semestra/16_science_tab.png',
  },
];

const SCIENCE_STATS = [
  { value: '31', label: 'Lernmethoden im Deep-Research-Report geprüft' },
  { value: '83,6 %', label: 'lernen laut Studien mit suboptimalen Strategien' },
  { value: 'd = 0,00', label: 'nachgewiesener Effekt von VARK-„Lerntypen“' },
  { value: '100 %', label: 'Local-First: Daten bleiben auf dem eigenen Gerät' },
];

export const SemestraPreview = () => {
  const [activeId, setActiveId] = useState<string>(SCREENS[0].id);
  const [activePaper, setActivePaper] = useState<'deep' | 'arch'>('deep');
  const current = SCREENS.find((s) => s.id === activeId) || SCREENS[0];
  const paperSrc =
    activePaper === 'deep'
      ? '/papers/Evidenzbasierte_Lernmethoden_Deep_Research_Report.pdf'
      : '/papers/University_AI_Research_Paper.pdf';

  return (
    <div className="min-h-screen bg-[#07090f] text-white flex flex-col">
      {/* Minimal Header */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#07090f]/85 backdrop-blur-xl px-4 py-3.5 sm:px-8 sm:py-4 md:px-12 flex items-center justify-between gap-3">
        <a href="/" className="font-bold tracking-tight text-sm sm:text-base text-white hover:opacity-80 transition-opacity whitespace-nowrap">
          HEXACORE <span className="font-mono text-[10px] sm:text-xs text-white/45 font-normal ml-1.5 sm:ml-2">/ SEMESTRA</span>
        </a>
        <div className="flex items-center gap-2.5 sm:gap-3 text-[11px] sm:text-xs font-mono shrink-0">
          <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-blue-400/30 bg-blue-500/10 px-3 py-1 text-blue-300">
            opf.rocks 2026 · Bildung &amp; Nachwuchs
          </span>
          <a
            href="/"
            className="rounded-full border border-white/20 px-3 py-1.5 sm:px-3.5 hover:bg-white hover:text-black transition-colors whitespace-nowrap"
          >
            ← Zurück
          </a>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-5 py-12 sm:px-8 sm:py-16 space-y-16">
        {/* Hero */}
        <section className="space-y-6">
          <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono">
            <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 text-emerald-300">
              Erstsemester · OTH Amberg-Weiden, Standort Weiden
            </span>
            <span className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-white/70">
              Wettbewerbsbeitrag opf.rocks 2026
            </span>
          </div>

          <h1 className="text-4xl sm:text-5xl md:text-6xl font-bold tracking-tight leading-[1.06] max-w-4xl">
            Semestra — <span className="text-blue-400">weniger Bulimielernen</span>, mehr echtes Verständnis.
          </h1>

          <p className="text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            Eine datenschutzfreundliche Local-First-Lernplattform für Studierende: Sie verbindet Vorlesungsfolien,
            optionale Aufnahmen (nur mit Einwilligung) und Übungsblätter zu kurzen, wissenschaftlich fundierten
            Active-Recall-Einheiten — entwickelt neben dem Studium von{' '}
            <strong className="font-semibold text-white">Bruno Fischer</strong>{' '}
            (Erstsemester · OTH Amberg-Weiden, Standort Weiden · Creative Direction &amp; Produktidee).
          </p>

          <p className="font-mono text-[11px] uppercase tracking-wider text-white/45">
            Bruno Fischer · Erstsemester Wirtschaftspsychologie (Standort Weiden) · Schirmitz / Oberpfalz
          </p>

          <div className="flex flex-wrap gap-3 pt-1">
            <a
              href="/semestra-app/"
              className="rounded-full bg-blue-600 hover:bg-blue-500 px-6 py-3 text-sm font-semibold text-white transition-colors"
            >
              Interaktive Live-Demo starten ↗
            </a>
            <a
              href="https://github.com/Avoid3871/semestra-public"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full border border-white/20 hover:bg-white/10 px-6 py-3 text-sm font-semibold text-white transition-colors"
            >
              Quellcode auf GitHub (public) ↗
            </a>
            <a
              href="#produktfilm"
              className="rounded-full border border-white/20 hover:bg-white/10 px-5 py-3 text-sm font-medium text-white/90 transition-colors"
            >
              Produktfilm (0:30) ↓
            </a>
            <a
              href="#vorschau"
              className="rounded-full border border-white/15 hover:bg-white/10 px-5 py-3 text-sm font-medium text-white/80 transition-colors"
            >
              Screenshots ↓
            </a>
          </div>
        </section>

        {/* Product Launch Video (16:9) */}
        <section id="produktfilm" className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-mono text-xs uppercase tracking-widest text-blue-400">Produktfilm &amp; Briefing</p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight mt-1">Semestra in 30 Sekunden</h2>
            </div>
            <a
              href="/semestra/semestra-launch-16x9.mp4"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-mono text-white/60 hover:text-white transition-colors"
            >
              Direktlink / MP4 ↗
            </a>
          </div>

          <div className="rounded-2xl border border-white/15 bg-white/[0.03] overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/10 bg-black/40 text-xs font-mono text-white/50">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              </div>
              <span>Semestra Launch Film · 16:9 · 0:30</span>
              <span className="hidden sm:inline">1080p</span>
            </div>
            <div className="bg-black">
              <video
                controls
                playsInline
                preload="metadata"
                poster="/semestra/01_learning_practice.png"
                className="w-full aspect-video block bg-black"
              >
                <source src="/semestra/semestra-launch-16x9.mp4" type="video/mp4" />
                Dein Browser unterstützt die HTML5-Videowiedergabe nicht.{' '}
                <a href="/semestra/semestra-launch-16x9.mp4" className="underline text-blue-400">
                  Video direkt öffnen
                </a>
                .
              </video>
            </div>
          </div>
        </section>

        {/* Problem & Answer Block */}
        <section id="problem" className="grid gap-6 rounded-3xl border border-white/10 bg-white/[0.025] p-6 sm:p-8 lg:grid-cols-2 lg:gap-10 lg:p-10">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-widest text-amber-300">Das Problem an der OTH</p>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Selbstorganisation ist oft die größte Hürde.
            </h2>
            <p className="text-sm sm:text-base text-white/70 leading-relaxed">
              Im Alltag an der OTH Amberg-Weiden (Standort Weiden) ist es gerade ab dem ersten Semester häufig
              schwierig, sich selbst sauber zu organisieren: verstreute PDF-Skripte, enge Klausurphasen und wenig
              Feedback führen schnell zu Aufschieberitis und spätem Bulimielernen.
            </p>
          </div>
          <div className="space-y-3 lg:border-l lg:border-white/10 lg:pl-10">
            <p className="font-mono text-xs uppercase tracking-widest text-emerald-300">Unsere Antwort</p>
            <h3 className="text-xl sm:text-2xl font-bold tracking-tight">
              Leichter lernen, disziplinierter dranbleiben — evidenzbasiert.
            </h3>
            <p className="text-sm sm:text-base text-white/70 leading-relaxed">
              Semestra bündelt Fächer, Stundenplan, aktive Übungsfragen, Probeklausuren und einen ruhigen Fokus-Timer
              an einem Ort. Jede Lernmechanik orientiert sich an belegter Forschung statt an Bauchgefühl — damit
              Studierende klar sehen, was als Nächstes dran ist, und Schritt für Schritt dranbleiben.
            </p>
          </div>
          <div className="lg:col-span-2 border-t border-white/10 pt-6 grid gap-5 md:grid-cols-2">
            <div className="space-y-1.5">
              <p className="font-mono text-[11px] uppercase tracking-widest text-blue-300">Warum aktuell wie Duolingo?</p>
              <p className="text-sm text-white/70 leading-relaxed">
                Im aktuellen Prototyp ist das Lernen bewusst spielerisch — ähnlich wie bei <strong className="text-white">Duolingo</strong> —
                aufgebaut, um mehr Spaß und Leichtigkeit ins tägliche Üben zu bringen. Genau das hilft mir persönlich
                dabei, konsequenter dranzubleiben und regelmäßig kleine Einheiten zu machen.
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="font-mono text-[11px] uppercase tracking-widest text-purple-300">Vision: Individuell &amp; professionell</p>
              <p className="text-sm text-white/70 leading-relaxed">
                Langfristig soll Semestra einen zweiten, ruhigen <strong className="text-white">Profi-/Fokus-Modus ohne Gamification</strong> bekommen —
                damit jede Person selbst entscheiden kann, ob sie spielerisch lernen oder schlicht, individuell und
                maximal professionell arbeiten möchte.
              </p>
            </div>
          </div>
        </section>

        {/* Interactive Screenshot Preview */}
        <section id="vorschau" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="font-mono text-xs uppercase tracking-widest text-blue-400">Interaktive Preview</p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight mt-1">Einblick in den Prototyp</h2>
            </div>
            <p className="text-xs text-white/50 max-w-xs">
              Semestra läuft lokal auf dem Endgerät (Node.js + SQLite + optional Ollama/Gemini). Dies ist die Web-Vorschau.
            </p>
          </div>

          {/* Screen Tabs */}
          <div className="flex flex-wrap gap-2">
            {SCREENS.map((screen) => (
              <button
                key={screen.id}
                type="button"
                onClick={() => setActiveId(screen.id)}
                className={`rounded-full px-4 py-2 text-xs sm:text-sm font-medium border transition-colors ${
                  activeId === screen.id
                    ? 'bg-white text-black border-white'
                    : 'bg-white/5 text-white/75 border-white/15 hover:bg-white/10 hover:text-white'
                }`}
              >
                {screen.label}
              </button>
            ))}
          </div>

          {/* Frame */}
          <div className="rounded-2xl border border-white/15 bg-white/[0.03] overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/10 bg-black/40 text-xs font-mono text-white/50">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
              </div>
              <span>Semestra Desktop Preview · {current.label}</span>
              <span />
            </div>
            <div className="bg-[#f5f5f7]">
              <img
                src={current.image}
                alt={`Semestra Vorschau: ${current.title}`}
                className="w-full h-auto block"
              />
            </div>
            <div className="p-5 sm:p-6 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-white">{current.title}</h3>
                <p className="text-sm text-white/65 mt-1 max-w-2xl leading-relaxed">{current.description}</p>
              </div>
              <span className="font-mono text-xs text-white/40 shrink-0">
                {SCREENS.findIndex((s) => s.id === activeId) + 1} / {SCREENS.length}
              </span>
            </div>
          </div>
        </section>

        {/* Science & Competition Impact */}
        <section id="wissenschaft" className="space-y-6">
          <div>
            <p className="font-mono text-xs uppercase tracking-widest text-blue-400">Evidenzbasiertes Fundament</p>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight mt-1">
              Die Wissenschaft hinter Semestra
            </h2>
            <p className="text-sm sm:text-base text-white/65 mt-2 max-w-3xl leading-relaxed">
              <strong className="text-white">Die gesamte Lernplattform Semestra basiert direkt auf diesem Research Paper.</strong>{' '}
              Der <strong className="text-white">evidenzbasierte 25-seitige Deep-Research-Report</strong> mit über 70
              Primärstudien und Meta-Analysen (N &gt; 150.000) war die Grundlage für jedes Feature — Active Recall,
              FSRS Spaced Repetition, Interleaving, Scaffolding und das KLI-Framework statt fragwürdiger „Lerntypen“.
              Du kannst das vollständige Paper hier direkt durchscrollen.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setActivePaper('deep')}
                className={`rounded-full px-5 py-2.5 text-xs sm:text-sm font-semibold border transition-colors ${
                  activePaper === 'deep'
                    ? 'bg-blue-600 text-white border-blue-500'
                    : 'bg-white/5 text-white/80 border-white/20 hover:bg-white/10'
                }`}
              >
                Deep-Research-Report (25 S.)
              </button>
              <button
                type="button"
                onClick={() => setActivePaper('arch')}
                className={`rounded-full px-5 py-2.5 text-xs sm:text-sm font-semibold border transition-colors ${
                  activePaper === 'arch'
                    ? 'bg-blue-600 text-white border-blue-500'
                    : 'bg-white/5 text-white/80 border-white/20 hover:bg-white/10'
                }`}
              >
                Architektur &amp; System-Paper
              </button>
              <a
                href={paperSrc}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full border border-white/20 hover:bg-white/10 px-4 py-2.5 text-xs sm:text-sm font-medium text-white/85 transition-colors"
              >
                Im neuen Tab / Download ↗
              </a>
            </div>
          </div>

          {/* Direct Embedded Scrollable Research Paper Reader */}
          <div className="rounded-2xl border border-white/15 bg-[#11151f] overflow-hidden shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-white/10 bg-black/50 text-xs font-mono text-white/60">
              <span>
                {activePaper === 'deep'
                  ? 'Evidenzbasierte_Lernmethoden_Deep_Research_Report.pdf · 25 Seiten'
                  : 'University_AI_Research_Paper.pdf · Architektur & System'}
              </span>
              <span className="text-white/40">Direkt hier scrollen ↓</span>
            </div>
            <iframe
              key={paperSrc}
              src={`${paperSrc}#toolbar=1&navpanes=0&view=FitH`}
              title="Research Paper PDF Vorschau"
              className="w-full h-[640px] sm:h-[780px] bg-white block border-0"
            />
            <div className="px-4 py-2.5 border-t border-white/10 text-[11px] text-white/50 sm:hidden">
              Tipp auf dem Smartphone: Nutze oben „Im neuen Tab / Download ↗“ für komfortables Vollbild-Scrollen.
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
            {SCIENCE_STATS.map((item) => (
              <div key={item.value} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <div className="text-2xl sm:text-3xl font-bold text-blue-400 tracking-tight">{item.value}</div>
                <div className="text-xs sm:text-sm text-white/65 mt-1.5 leading-snug">{item.label}</div>
              </div>
            ))}
          </div>

          <div className="grid md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-2">
              <h3 className="font-semibold text-white">Start in der Oberpfalz — skalierbar auf alle Unis</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Gestartet an der OTH Amberg-Weiden (Standort Weiden) mit 21 hinterlegten Bachelor-Studiengängen —
                modular aufgebaut, damit Semestra später auf andere Universitäten und Hochschulen im gesamten
                DACH-Raum erweitert und skaliert werden kann.
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-2">
              <h3 className="font-semibold text-white">Datenschutz &amp; Einwilligung</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Alle Dokumente, Notizen und Lernstände bleiben lokal auf dem Gerät. Aufnahmen starten erst nach
                expliziter Einwilligung (§ 201 StGB); optional läuft die KI komplett offline via Ollama.
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-2">
              <h3 className="font-semibold text-white">Über den Ersteller</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Neben dem Studium konzipiert und gestaltet von <strong>Bruno Fischer</strong> (Erstsemester ·
                Wirtschaftspsychologie an der OTH Amberg-Weiden, Standort Weiden · Creative Direction). Die Marken
                „Semestra“ und „Hexacore Solutions“ sind noch nicht angemeldet; eine Gesellschaft (z. B. GbR) besteht
                noch nicht.
              </p>
            </div>
          </div>
        </section>

        {/* Roadmap: Beta- & Testing-Phase */}
        <section id="roadmap" className="space-y-5">
          <div>
            <p className="font-mono text-xs uppercase tracking-widest text-blue-400">Roadmap</p>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight mt-1">
              Wie es nach der Beta- &amp; Testing-Phase weitergeht
            </h2>
          </div>
          <div className="grid md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-blue-400/35 bg-blue-500/10 p-5 space-y-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-blue-300">
                Jetzt · Beta &amp; Testing
              </span>
              <h3 className="font-semibold text-white">Pilotphase an der OTH Weiden</h3>
              <p className="text-sm text-white/75 leading-relaxed">
                Erster Einsatz mit echten Vorlesungsfolien, .ics-Stundenplänen und Feedback von Erstsemester-Studierenden.
                Vorbereitung auf das opf.rocks Publikumsvoting (ab 17. Januar 2027).
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-white/45">
                Nächster Schritt · Q1 2027
              </span>
              <h3 className="font-semibold text-white">Skalierung auf weitere Universitäten</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Erweiterung auf weitere Fakultäten in Amberg und Weiden sowie Skalierung auf andere Hochschulen
                und Universitäten — inklusive verbessertem lokalem Ollama-Modus und stabilerer PDF-/BBB-Verarbeitung.
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 space-y-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-white/45">
                Ausblick · Ab Q2 2027
              </span>
              <h3 className="font-semibold text-white">Desktop-Installer &amp; Gründung</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Einfache Tauri-Installation für macOS &amp; Windows, rechtliche Prüfung von Marke/Gesellschaftsform
                sowie juristisch geprüftes DSGVO-/Impressum-Paket für einen öffentlichen Start.
              </p>
            </div>
          </div>
        </section>

        {/* Open Source Credits */}
        <section id="credits" className="space-y-4 border-t border-white/10 pt-10">
          <div>
            <p className="font-mono text-xs uppercase tracking-widest text-white/45">Open-Source-Credits &amp; Transparenz</p>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight mt-1">Eingesetzte Open-Source-Komponenten</h2>
            <p className="text-xs sm:text-sm text-white/55 mt-1">
              Semestra baut auf etablierter Open-Source-Software auf — lokalen Datenschutz ermöglichen unter anderem:
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            {[
              { name: 'whisper.cpp / faster-whisper', lic: 'MIT', role: 'Lokale Spracherkennung' },
              { name: 'FFmpeg (CLI)', lic: 'LGPL / GPL', role: 'Audio-Transkodierung' },
              { name: 'PDF.js (pdfjs-dist)', lic: 'Apache 2.0', role: 'PDF-Textextraktion' },
              { name: 'ical.js', lic: 'MPL 2.0', role: '.ics-Stundenplan-Import' },
              { name: 'SQLite (node:sqlite)', lic: 'Public Domain', role: 'Lokale Datenbank' },
              { name: 'Node.js', lic: 'MIT', role: 'Lokales Backend' },
              { name: 'React & Vite', lic: 'MIT', role: 'Web-Preview' },
              { name: 'Ollama (optional)', lic: 'MIT', role: 'Lokale KI offline' },
            ].map((item) => (
              <div key={item.name} className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-1">
                <div className="font-semibold text-white">{item.name}</div>
                <div className="text-white/55">{item.role}</div>
                <div className="font-mono text-[10px] text-blue-300">{item.lic}</div>
              </div>
            ))}
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
};
