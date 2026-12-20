import { useLayoutEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { state } from '../state';

gsap.registerPlugin(ScrollTrigger);

const TITLE_COLORS = ['#ffffff', '#fce7f3', '#fbcfe8', '#fde68a', '#bbf7d0', '#d1fae5', '#e9d5ff', '#ffffff'];

export const Hero = () => {
  const root = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      const intro = gsap.timeline({ defaults: { ease: 'power4.out' } });
      intro
        .from('.hx-sub', { opacity: 0, letterSpacing: '1.4em', duration: 1.6 }, 0.9)
        .from('.hx-fade', { opacity: 0, y: 20, duration: 1, stagger: 0.15 }, 1.4)
        .to(state, { intro: 1, duration: 2.6, ease: 'power2.out' }, 0.6);

      const letters = gsap.utils.toArray<HTMLElement>('.hx-letter');
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (reduceMotion) {
        gsap.set(letters, { y: 0, opacity: 1, scaleX: 1, scaleY: 1 });
      } else {
        const dropHeight = -Math.max(window.innerHeight * 0.72, 420);
        const bounce = gsap.timeline();

        bounce.set(letters, {
          y: dropHeight,
          opacity: 0,
          scaleX: 0.92,
          scaleY: 1.08,
          transformOrigin: '50% 100%',
        });

        letters.forEach((letter, index) => {
          const at = 0.18 + index * 0.13;

          bounce
            .to(letter, { y: 0, opacity: 1, scaleX: 1, scaleY: 1, duration: 0.68, ease: 'power2.in' }, at)
            .to(letter, { scaleX: 1.09, scaleY: 0.72, duration: 0.08, ease: 'power2.out' }, at + 0.68)
            .to(letter, { y: '-0.2em', scaleX: 0.96, scaleY: 1.06, duration: 0.2, ease: 'power2.out' }, at + 0.76)
            .to(letter, { y: 0, scaleX: 1, scaleY: 1, duration: 0.28, ease: 'bounce.out' }, at + 0.96);
        });
      }

      gsap.to('.hx-title', {
        yPercent: -30,
        opacity: 0,
        ease: 'none',
        scrollTrigger: { trigger: root.current, start: 'top top', end: 'bottom top', scrub: true },
      });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section ref={root} className="relative z-10 flex min-h-[100svh] flex-col justify-center overflow-hidden px-5 sm:px-6 md:px-12">
      <div className="hx-title">
        <h1
          aria-label="Hexacore"
          className="flex font-bold tracking-tighter leading-[0.9] text-[clamp(3rem,15.5vw,15rem)] [filter:drop-shadow(0_0_18px_rgba(255,255,255,0.08))]"
        >
          {'HEXACORE'.split('').map((c, i) => (
            <span key={i} className="inline-block pb-[0.06em]">
              <span className="hx-letter inline-block will-change-transform cursor-pointer transition-transform duration-200 hover:-translate-y-2 hover:scale-105 active:scale-95" style={{ color: TITLE_COLORS[i] }}>
                {c}
              </span>
            </span>
          ))}
        </h1>
        <div aria-hidden="true" className="mt-1 flex items-center gap-3 text-white/30">
          <span className="h-px flex-1 bg-white/25" />
          <span className="font-mono text-[9px] tracking-[0.45em]">· · · · · · · ·</span>
          <span className="h-px flex-1 bg-white/25" />
        </div>
        <div className="hx-sub ml-1 mt-3 inline-flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-black/55 px-3 py-1.5 backdrop-blur-[2px] text-xs uppercase tracking-[0.34em] text-white/90 sm:text-sm sm:tracking-[0.42em] md:text-base">
          <span>Solutions</span>
          <span className="hidden text-white/35 sm:inline">·</span>
          <span className="font-mono text-[10px] tracking-[0.18em] text-white/75 sm:text-xs">
            Creative Direction &amp; Digitale Systeme
          </span>
        </div>
      </div>

      <div className="absolute bottom-6 left-5 right-5 flex flex-wrap items-end justify-between gap-4 sm:bottom-10 sm:left-6 sm:right-6 md:left-12 md:right-12">
        <div className="hx-fade space-y-2.5 rounded-xl bg-black/65 p-3.5 backdrop-blur-sm border border-white/10 max-w-full sm:max-w-md sm:p-4">
          <p className="text-xs leading-relaxed text-white/80 sm:text-sm md:text-base">
            Zukünftige Medienagentur von Bruno Fischer (Oberpfalz) — Webdesign, Creative Direction und KI-gestützte Lernprodukte.
          </p>
          <a
            href="/semestra"
            className="inline-flex items-center gap-2 rounded-full border border-blue-400/40 bg-blue-500/15 px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-wider text-blue-200 transition-colors hover:border-blue-300 hover:bg-blue-500/25 hover:text-white whitespace-nowrap"
          >
            <span className="sm:hidden">Semestra Prototyp (opf.rocks)</span>
            <span className="hidden sm:inline">Aktueller Prototyp: Semestra (opf.rocks)</span>
            <span aria-hidden="true">↗</span>
          </a>
        </div>
        <span className="hx-fade shrink-0 rounded-full bg-black/60 px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-white/65 backdrop-blur-[2px] sm:text-xs">Scroll ↓</span>
      </div>
    </section>
  );
};
