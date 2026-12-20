/** Line icons for the menu, 18 px, drawn in currentColor with square ends (the brand has no round corners). */
const P: Record<string, string> = {
  overview: 'M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z',
  event: 'M3 4h12v11H3zM3 7h12M6 2v3M12 2v3',
  teams: 'M3 15v-2h5v2M10 15v-2h5v2M5.5 7.5a2 2 0 1 0 0.01 0M12.5 7.5a2 2 0 1 0 0.01 0',
  schedule: 'M3 4h12M3 9h12M3 14h12M6 2v4M6 7v4M6 12v4',
  displays: 'M2 3h14v9H2zM6 15h6M9 12v3',
  roles: 'M9 2l6 3v4c0 3.5-2.6 6-6 7-3.4-1-6-3.5-6-7V5z',
  sources: 'M3 9h3l2-5 2 10 2-5h3',
  matches: 'M9 2a7 7 0 1 0 0.01 0M9 5v4l3 2',
  results: 'M3 15V9h3v6M8 15V4h3v11M13 15v-4h3v4',
  reports: 'M4 2h7l3 3v11H4zM11 2v3h3M6 9h6M6 12h6',
  robot: 'M4 6h10v8H4zM9 3v3M7 9h.01M11 9h.01M7 12h4M2 9v3M16 9v3',
  settings: 'M3 5h12M3 9h12M3 13h12M6 3v4M12 7v4M8 11v4',
  about: 'M9 2a7 7 0 1 0 0.01 0M9 8v5M9 5.5v0.5',
  sun: 'M9 6a3 3 0 1 0 0.01 0M9 1v2M9 15v2M1 9h2M15 9h2M3.3 3.3l1.4 1.4M13.3 13.3l1.4 1.4M3.3 14.7l1.4-1.4M13.3 4.7l1.4-1.4',
  moon: 'M14 11.5A6 6 0 0 1 6.5 4a6 6 0 1 0 7.5 7.5z',
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const d = P[name];
  if (!d) return <span aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" strokeLinejoin="miter" />
    </svg>
  );
}
