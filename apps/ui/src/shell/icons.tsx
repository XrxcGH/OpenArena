/**
 * Line icons, 18 px in a 20 px box, stroke 1.6, round caps and joins, drawn in
 * currentColor (Kinetic's style). The generic ones (check, x, plus, info, alert)
 * follow Kinetic's (Apache-2.0, Copyright 2026 Eric Dean), redrawn on this 18-unit grid.
 */
const P: Record<string, string> = {
  overview: 'M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z',
  event: 'M3 4.5h12v10.5H3zM3 7.5h12M6 2.5v3M12 2.5v3',
  teams: 'M2.5 13.5V12a3 3 0 0 1 6 0v1.5M9.5 13.5V12a3 3 0 0 1 6 0v1.5M5.5 4.5a2 2 0 1 0 0.01 0M12.5 4.5a2 2 0 1 0 0.01 0',
  playoffs: 'M2.5 3.5H7v4H2.5M2.5 10.5H7v4H2.5M7 5.5h4v7H7M11 9h4.5',
  pits: 'M9 16s5-4.7 5-8.7a5 5 0 0 0-10 0C4 11.3 9 16 9 16zM9 5.6a1.8 1.8 0 1 0 0.01 0',
  day: 'M3 4.5h12v10.5H3zM3 7.5h12M6 2.5v3M12 2.5v3M5.5 10.5h4M5.5 12.8h7',
  schedule: 'M3 4h12M3 9h12M3 14h12M6 2.5v3M6 7.5v3M6 12.5v3',
  displays: 'M2 3h14v9H2zM6 15h6M9 12v3',
  roles: 'M9 2l6 2.5v4c0 3.5-2.6 6-6 7.5-3.4-1.5-6-4-6-7.5v-4z',
  sources: 'M2.5 9h3l2-5 3 10 2-5h3',
  backspace: 'M6.5 4h9v10h-9L2 9zM9 7l4 4M13 7l-4 4',
  clock: 'M9 2.5a6.5 6.5 0 1 0 0.01 0M9 5.5V9l2.5 2',
  power: 'M9 2.5V9M5.4 5.2a5.5 5.5 0 1 0 7.2 0',
  dot: 'M9 6.5a2.5 2.5 0 1 0 0.01 0',
  matches: 'M9 2.5a6.5 6.5 0 1 0 0.01 0M9 5.5V9l2.5 2',
  results: 'M3 15V9h3v6M7.5 15V4h3v11M12 15v-4h3v4',
  reports: 'M4 2h6.5L14 5.5V16H4zM10.5 2v3.5H14M6.5 9h5M6.5 12h5',
  robot: 'M4.5 6h9a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 3 13.5v-6A1.5 1.5 0 0 1 4.5 6zM9 3v3M7 9.5h.01M11 9.5h.01M7 12h4M1.5 9v3M16.5 9v3',
  settings: 'M3 5h12M3 9h12M3 13h12M6 3v4M12 7v4M8 11v4',
  about: 'M9 2.5a6.5 6.5 0 1 0 0.01 0M9 8.5v4M9 5.75h.01',
  sun: 'M9 6a3 3 0 1 0 0.01 0M9 1.5v1.5M9 15v1.5M1.5 9H3M15 9h1.5M3.7 3.7l1 1M13.3 13.3l1 1M3.7 14.3l1-1M13.3 4.7l1-1',
  moon: 'M14.5 11A6.3 6.3 0 0 1 7 3.5a6.3 6.3 0 1 0 7.5 7.5z',
  gear: 'M7.9 2h2.2l.4 1.9 1.3.6 1.7-1 1.5 1.5-1 1.7.6 1.3 1.9.4v2.2l-1.9.4-.6 1.3 1 1.7-1.5 1.5-1.7-1-1.3.6-.4 1.9H7.9l-.4-1.9-1.3-.6-1.7 1L3 14l1-1.7-.6-1.3-1.9-.4V8.4L3.4 8 4 6.7 3 5l1.5-1.5 1.7 1 1.3-.6zM9 7a2.5 2.5 0 1 0 0.01 0',
  fold: 'M9 4.5L4.5 9 9 13.5M13.5 4.5L9 9l4.5 4.5',
  unfold: 'M9 4.5L13.5 9 9 13.5M4.5 4.5L9 9l-4.5 4.5',
  menu: 'M2.5 4.5h13M2.5 9h13M2.5 13.5h13',
  check: 'M3.5 9.5l3.5 3.5 7.5-8',
  x: 'M4.5 4.5l9 9M13.5 4.5l-9 9',
  plus: 'M9 3.5v11M3.5 9h11',
  minus: 'M3.5 9h11',
  back: 'M11 3.5L5.5 9l5.5 5.5',
  next: 'M7 3.5L12.5 9 7 14.5',
  undo: 'M6.5 4L3 7.5 6.5 11M3 7.5h7.5a4 4 0 0 1 0 8H7',
  pencil: 'M3 15l.8-3.4L12.3 3l2.7 2.7-8.6 8.5z',
  info: 'M9 2.5a6.5 6.5 0 1 0 0.01 0M9 8.5v4M9 5.75h.01',
  alert: 'M9 3L2 15h14zM9 7.5v3.5M9 13h.01',
  clipboard: 'M6 3h6v2.5H6zM6 4H4.5v12h9V4H12M6.5 9h5M6.5 12h5',
  lock: 'M4.5 8h9v7h-9zM6 8V5.5a3 3 0 0 1 6 0V8',
  stop: 'M6 2.5h6L15.5 6v6L12 15.5H6L2.5 12V6zM9 5.5v4M9 12.25h.01',
  hold: 'M6.5 4v10M11.5 4v10',
  wifi: 'M2 7a10 10 0 0 1 14 0M4.5 9.75a6.4 6.4 0 0 1 9 0M9 13.5h.01',
  nowifi: 'M2 7a10 10 0 0 1 14 0M4.5 9.75a6.4 6.4 0 0 1 9 0M9 13.5h.01M3.5 15.5l11-13',
  qr: 'M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM5 5h1M12 5h1M5 12h1M10.5 10.5h1.5v1.5M14.5 10.5v1M10.5 14.5h1M13 13h2v2',
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const d = P[name];
  if (!d) return <span aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
