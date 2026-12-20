import { useLayoutEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

const pillars = [
  {
    label: 'Studium & Standort',
    value: 'Erstsemester Wirtschaftspsychologie · OTH Amberg-Weiden',
    detail: 'Standort Weiden i.d.OPf. — ansässig in Schirmitz (Oberpfalz).',
  },
  {
    label: 'Schwerpunkte',
    value: 'Creative Direction & Webdesign',
    detail: 'Markenauftritte, UX/UI-Systeme und typografische Klarheit — aufgebaut neben dem Studium.',
  },
  {
    label: 'Warum Semestra?',
    value: 'Evidenzbasiert & alltagstauglich',
    detail: 'Hilft beim Selbstorganisieren, diszipliniert Dranbleiben und nachhaltigen Lernen.',
  },
];

export const About = () => {
  const root = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      gsap.from('.ab-reveal', {
        opacity: 0,
        y: 40,
        duration: 0.9,
        stagger: 0.1,
        ease: 'power3.out',
        scrollTrigger: { trigger: root.current, start: 'top 80%' },
      });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section id="ueber" ref={root} className="relative z-10 px-5 py-24 sm:px-6 sm:py-32 md:px-12 md:py-44">
      <div className="rounded-3xl border border-white/10 bg-black/75 p-6 backdrop-blur-md sm:p-10 lg:p-12">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4 sm:mb-12">
          <p className="font-mono text-[10px] uppercase tracking-widest text-white/60 sm:text-xs">
            Über mich // Wer dahinter steckt
          </p>
          <span className="inline-flex items-center rounded-full border border-amber-400/35 bg-amber-500/15 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-amber-200">
            Zukünftige Medienagentur · Im Aufbau
          </span>
        </div>

        <div className="grid grid-cols-1 gap-10 border-t border-white/15 pt-8 lg:grid-cols-12 lg:gap-12 lg:pt-12">
          <div className="ab-reveal lg:col-span-7 space-y-6">
            <h2 className="text-[clamp(1.9rem,4.4vw,4rem)] font-bold leading-[1.04] tracking-tight">
              Bruno Fischer — <span className="text-white/60">Creative Direction, Webdesign &amp; digitale Systeme.</span>
            </h2>
            <p className="max-w-2xl text-base leading-relaxed text-white/75 sm:text-lg">
              Hinter Hexacore Solutions steht noch keine große Agentur und keine eingetragene Gesellschaft — sondern
              ich: <strong className="font-semibold text-white">Bruno Fischer</strong>,{' '}
              <strong className="font-semibold text-white">Erstsemester-Student</strong> für Wirtschaftspsychologie an
              der <strong className="font-semibold text-white">OTH Amberg-Weiden (Standort Weiden)</strong> aus
              Schirmitz. <strong className="font-semibold text-white">Neben dem Studium</strong> baue ich sowohl
              Hexacore Solutions als zukünftige Medienagentur als auch Semestra auf.
            </p>
            <p className="max-w-2xl text-sm leading-relaxed text-white/65 sm:text-base">
              Der Auslöser für Semestra war ein sehr reales Problem aus dem Hochschulalltag: An der OTH fällt es
              vielen schwer, sich selbst strukturiert zu organisieren und zwischen Folien, Abgaben und Klausuren
              diszipliniert dranzubleiben. Deshalb entsteht Semestra konsequent auf Basis unseres{' '}
              <a
                href="/papers/Evidenzbasierte_Lernmethoden_Deep_Research_Report.pdf"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-300 underline decoration-blue-300/40 underline-offset-4 transition-colors hover:text-white hover:decoration-white"
              >
                25-seitigen evidenzbasierten Deep-Research-Reports (PDF ↗)
              </a>
              {' '}— damit Studierende leichter lernen und dranbleiben können.
            </p>
            <div className="grid gap-6 pt-4 sm:grid-cols-3 border-t border-white/10">
              {pillars.map((item) => (
                <div key={item.label} className="space-y-1.5">
                  <p className="font-mono text-[10px] uppercase tracking-widest text-white/50">{item.label}</p>
                  <p className="text-sm font-semibold text-white leading-snug">{item.value}</p>
                  <p className="text-xs leading-relaxed text-white/60">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Flagship Card -> /semestra */}
          <div className="ab-reveal lg:col-span-5 flex flex-col justify-between gap-4">
            <a
              href="/semestra"
              className="group flex h-full flex-col justify-between rounded-2xl border border-blue-400/30 bg-gradient-to-br from-blue-950/50 via-black/75 to-black/95 p-6 transition-all duration-300 hover:-translate-y-1 hover:border-blue-300/60 sm:p-8"
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider">
                  <span className="text-blue-300">Flagship-Prototyp · opf.rocks 2026</span>
                  <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 text-emerald-300">
                    Local-First
                  </span>
                </div>
                <h3 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
                  Semestra
                </h3>
                <p className="text-sm leading-relaxed text-white/75">
                  KI-gestützte Lernplattform für Studierende der OTH Amberg-Weiden: Active Recall, Probeklausuren,
                  Wissensgraph und 70+ ausgewertete Lernstudien — vollständig lokal und datenschutzfreundlich konzipiert.
                </p>
              </div>
              <div className="mt-8 flex items-center justify-between border-t border-white/10 pt-5 text-sm font-medium text-blue-300 transition-colors group-hover:text-white">
                <span>Zur Semestra-Vorschau</span>
                <span className="font-mono transition-transform group-hover:translate-x-1 group-hover:-translate-y-0.5">↗</span>
              </div>
            </a>

            <a
              href="/showcase"
              className="group flex items-center justify-between rounded-xl border border-white/15 bg-white/[0.03] px-5 py-4 text-xs font-mono uppercase tracking-wider text-white/70 transition-colors hover:border-white/40 hover:text-white"
            >
              <span>Weitere Web-Projekte im Showcase</span>
              <span className="transition-transform group-hover:translate-x-1">↗</span>
            </a>
          </div>
        </div>
      </div>
    </section>
  );
};
