import { useEffect } from 'react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Background } from './components/Background';
import { Nav } from './components/Nav';
import { Hero } from './components/Hero';
import { Services } from './components/Services';
import { About } from './components/About';
import { Statement } from './components/Statement';
import { Process } from './components/Process';
import { Contact } from './components/Contact';
import { Footer } from './components/Footer';
import { NotFound } from './components/NotFound';
import { Showcase } from './components/Showcase';
import { SemestraPreview } from './components/SemestraPreview';
import { useGlobalSoundEffects } from './components/SoundController';

export const App = () => {
  useGlobalSoundEffects();

  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  const isShowcase = pathname === '/showcase';
  const isSemestra = pathname === '/semestra';
  const isNotFound = pathname !== '/' && !isShowcase && !isSemestra;

  useEffect(() => {
    if (isNotFound) return;

    const t = setTimeout(() => ScrollTrigger.refresh(), 300);
    return () => clearTimeout(t);
  }, [isNotFound]);

  if (isSemestra) return <SemestraPreview />;
  if (isShowcase) return <Showcase />;
  if (isNotFound) return <NotFound />;

  return (
    <div className="relative bg-black text-white min-h-screen">
      <Background />
      <Nav />
      <main>
        <Hero />
        <About />
        <Services />
        <Statement />
        <Process />
        <Contact />
      </main>
      <Footer />
    </div>
  );
};

export default App;
