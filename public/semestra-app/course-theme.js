// Shared deterministic course accent palette (bold, vivid, Apple-grade light-mode contrast)
const COURSE_ACCENTS = [
  { key: 'blue',   color: '#0066ff', end: '#38bdf8', subtle: 'rgba(0, 102, 255, 0.12)', border: 'rgba(0, 102, 255, 0.34)', text: '#0047b3' },
  { key: 'violet', color: '#6d28d9', end: '#a78bfa', subtle: 'rgba(109, 40, 217, 0.12)', border: 'rgba(109, 40, 217, 0.34)', text: '#4c1d95' },
  { key: 'emerald',color: '#059669', end: '#34d399', subtle: 'rgba(5, 150, 105, 0.12)', border: 'rgba(5, 150, 105, 0.34)', text: '#065f46' },
  { key: 'amber',  color: '#ea580c', end: '#fb923c', subtle: 'rgba(234, 88, 12, 0.12)', border: 'rgba(234, 88, 12, 0.34)', text: '#9a3412' },
  { key: 'teal',   color: '#0891b2', end: '#22d3ee', subtle: 'rgba(8, 145, 178, 0.12)', border: 'rgba(8, 145, 178, 0.34)', text: '#155e75' },
  { key: 'rose',   color: '#e11d48', end: '#fb7185', subtle: 'rgba(225, 29, 72, 0.11)', border: 'rgba(225, 29, 72, 0.32)', text: '#9f1239' },
];

export function getCourseAccent(labelOrCode = '') {
  const s = String(labelOrCode || '').trim().toLocaleLowerCase('de');
  if (!s) return COURSE_ACCENTS[0];
  if (s.includes('stat')) return COURSE_ACCENTS[1];
  if (s.includes('psych')) return COURSE_ACCENTS[2];
  if (s.includes('mathe') || s.includes('wmath')) return COURSE_ACCENTS[3];
  if (s.includes('meeting') || s.includes('negotiation') || s.includes('engl')) return COURSE_ACCENTS[4];
  if (s.includes('digitale werkzeuge') || s.includes('dwm')) return COURSE_ACCENTS[5];
  if (s.includes('im101') || s.includes('informationsmanagement')) return COURSE_ACCENTS[0];
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return COURSE_ACCENTS[Math.abs(hash) % COURSE_ACCENTS.length];
}
