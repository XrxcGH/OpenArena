import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RunTeam, RunView } from '@openarena/domain';
import { Modal } from '../../shell/Modal.js';
import './stage.css';

const PATHS = {
  check: 'M4 12.5l5.500 5.500L20 6.500',
  x: 'M5 5l14 14M19 5L5 19',
  plus: 'M12 4v16M4 12h16',
  minus: 'M4 12h16',
  clock: 'M12 3a9 9 0 1 0 .01 0M12 7v5l3.500 2.500',
  noclock: 'M12 3a9 9 0 1 0 .01 0M12 7v5l3.500 2.500M4 21L20 3',
  pause: 'M8 5v14M16 5v14',
  send: 'M4 12h15M13 6l6 6-6 6',
  skip: 'M4 5l8 7-8 7M13 5l8 7-8 7',
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
  pen: 'M4 20l1-4L16.500 4.500l3 3L8 19z',
  warn: 'M12 3.500L22 20H2zM12 10v4.500M12 17v.500',
  lock: 'M6 11h12v9H6zM8.500 11V7.500a3.500 3.500 0 0 1 7 0V11',
  rise: 'M12 5l7 13H5z',
  screen: 'M3 4h18v12H3zM8 20h8M12 16v4',
};
export function Ico({ n }: { n: keyof typeof PATHS }) {
  return (
    <svg className="ps-i" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[n]} fill={n === 'rise' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 1:30. A time that is running down shows 0:01 until it is really over. */
export const mmss = (ms: number) => {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const list = (n: readonly number[]) => (n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n.at(-1)}` : String(n[0] ?? ''));

/** False for a moment after `key` changes, so the second half of a double tap does not press what just came up there. */
export function useSettled(key: unknown, ms = 400): () => boolean {
  const at = useRef({ key, t: 0 });
  if (at.current.key !== key) at.current = { key, t: performance.now() };
  return () => performance.now() - at.current.t >= ms;
}

/** The dark panel on the left: who, their teams, the clock, and the buttons that fit this moment. */
export function Side({ top, who, own = [], ownButton, tone = '', clock, note, mid, children }: { top: string; who: string; own?: string[]; ownButton?: ReactNode; tone?: '' | 'up' | 'wait'; clock?: { leftMs: number; ofMs: number }; note?: ReactNode; mid?: ReactNode; children?: ReactNode }) {
  return (
    <aside className={`ps-side ${tone}`}>
      <span className="ps-lab">{top}</span>
      <strong className="ps-who">{who}</strong>
      {own.length > 0 ? (
        <div className="ps-own">
          {own.map((t, i) => (
            <span key={t}>
              <small>{i === 0 ? 'CAPTAIN' : `PICK ${i}`}</small>
              <b>{t}</b>
            </span>
          ))}
        </div>
      ) : null}
      {ownButton}
      <div className="ps-mid">
        {mid ??
          (clock ? (
            <>
              <b className="ps-clock" role="timer">
                {mmss(clock.leftMs)}
              </b>
              <span className="ps-bar">
                <i style={{ width: `${clock.ofMs > 0 ? Math.min(100, (clock.leftMs / clock.ofMs) * 100) : 0}%` }} />
              </span>
              <span className="ps-note">{note ?? `of ${mmss(clock.ofMs)}`}</span>
            </>
          ) : (
            <span className="ps-noclock">
              <Ico n="noclock" />
              <b>NO CLOCK</b>
            </span>
          ))}
      </div>
      <div className="ps-btns">{children}</div>
    </aside>
  );
}

/** One question with the safe way out on the left. */
export function Ask({ title, lines, no = 'CANCEL', yes, danger, onNo, onYes }: { title: string; lines: Array<[keyof typeof PATHS, ReactNode]>; no?: string; yes: string; danger?: boolean; onNo: () => void; onYes: () => void }) {
  return (
    <Modal
      title={title}
      onClose={onNo}
      actions={
        <>
          <button type="button" className="btn" onClick={onNo}>
            {no}
          </button>
          <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} onClick={onYes}>
            {yes}
          </button>
        </>
      }
    >
      <ul className="ps-ask">
        {lines.map(([icon, line], i) => (
          <li key={i} className={icon}>
            <Ico n={icon} />
            <span>{line}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** Every alliance so far. `next` is the row that comes now, `short` the ones that one press closes. */
export function AllianceRows({ v, next = 0, short = [], cols = v.size }: { v: RunView; next?: number; short?: readonly number[]; cols?: number }) {
  return (
    <table className="ps-table">
      <thead>
        <tr>
          <th aria-label="Alliance" />
          {Array.from({ length: cols }, (_, i) => (
            <th key={i}>{i === 0 ? 'CAPTAIN' : `PICK ${i}`}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {v.alliances.map((teams, r) => {
          const a = r + 1;
          const closes = short.includes(a);
          return (
            <tr key={a} className={a === next || closes ? 'next' : undefined}>
              <th scope="row">{a}</th>
              {Array.from({ length: cols }, (_, i) => {
                const t = teams[i];
                const moved = i === 0 ? v.moved[a] : undefined;
                if (t) return (
                  <td key={i}>
                    {t}
                    {moved ? <em className="ps-moved">{moved === 'NEW' ? 'NEW' : <Ico n="rise" />}</em> : null}
                  </td>
                );
                const here = i === teams.length;
                return <td key={i}>{v.done || (closes && here) ? '-' : here && a === next ? <em className="ps-next">NEXT</em> : here && v.wait.includes(a) ? <em className="ps-later">LATER</em> : ''}</td>;
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const byNumber = (a: { team: string }, b: { team: string }) => a.team.localeCompare(b.team, 'en', { numeric: true });
const SAYS = { no: 'SAID NO', gone: 'NOT HERE' } as const;

function CaptainTile({ c, onTap }: { c: RunView['caps'][number]; onTap: (team: string) => void }) {
  const why = { partner: 'HAS A PARTNER', captain: 'STAYS CAPTAIN', skipped: 'WAS SKIPPED', nobody: 'NOBODY IS LEFT', '': c.was ? `CAPTAIN ${c.alliance}, SKIPPED` : `CAPTAIN ${c.alliance}` }[c.st];
  return (
    <button type="button" className={`ps-cap${c.st ? ' off' : ''}`} disabled={c.st !== ''} aria-label={`Invite team ${c.team}, ${why.toLowerCase()}`} onClick={() => onTap(c.team)}>
      <small>{why}</small>
      {c.team}
    </button>
  );
}

function TeamTile({ t, onTap, onGone }: { t: RunTeam; onTap: (team: string) => void; onGone: (t: RunTeam) => void }) {
  if (t.st)
    return (
      <button type="button" className="ps-tile off" disabled={t.st === 'no'} onClick={() => onGone(t)}>
        <s>{t.team}</s>
        <small>{SAYS[t.st]}</small>
      </button>
    );
  return (
    <button type="button" className="ps-tile" aria-label={`Invite team ${t.team}, rank ${t.rank}`} onClick={() => onTap(t.team)}>
      <i>{t.rank}</i>
      {t.team}
    </button>
  );
}

/** The teams to invite, in number order because a captain says a number, or the number typed. */
export function TeamPicker({ v, onTap, onGone }: { v: RunView; onTap: (team: string) => void; onGone: (t: RunTeam) => void }) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (typing) box.current?.focus();
  }, [typing]);
  const teams = [...v.list].sort(byNumber);
  const hit = (team: string) => !typing || (text !== '' && team.includes(text));
  const caps = v.caps.filter((c) => hit(c.team));
  const shown = teams.filter((t) => hit(t.team));
  const on = typing && text ? v.alliances.findIndex((a) => a.includes(text)) + 1 : 0;
  const only = [...caps.filter((c) => !c.st), ...shown.filter((t) => !t.st)];
  const cols = typing ? 3 : teams.length > 30 ? 6 : teams.length > 20 ? 5 : 4;
  return (
    <>
      <div className="ps-head">
        <h2>{typing ? 'TYPE THE INVITED TEAM' : 'TAP THE INVITED TEAM'}</h2>
        <button type="button" className="ps-white" onClick={() => (setTyping(!typing), setText(''))}>
          <Ico n={typing ? 'x' : 'pen'} />
          {typing ? 'ALL TEAMS' : 'TYPE THE NUMBER'}
        </button>
      </div>
      {typing ? (
        <form
          className="ps-type"
          onSubmit={(e) => {
            e.preventDefault();
            const exact = only.find((t) => t.team === text) ?? (only.length === 1 ? only[0] : undefined);
            if (exact) onTap(exact.team);
          }}
        >
          <input ref={box} inputMode="numeric" autoComplete="off" aria-label="Team number" maxLength={6} value={text} onChange={(e) => setText(e.target.value.replace(/[^0-9A-Za-z]/g, ''))} />
        </form>
      ) : null}
      {caps.length > 0 ? (
        <div className="ps-caps" style={{ gridTemplateColumns: `repeat(${Math.max(typing ? 3 : 4, Math.min(7, caps.length))}, minmax(0, 1fr))` }}>
          {caps.map((c) => (
            <CaptainTile key={c.team} c={c} onTap={onTap} />
          ))}
        </div>
      ) : null}
      <div className={`ps-tiles${typing ? ' typed' : ''}`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, ...(typing ? {} : { maxHeight: Math.ceil(shown.length / cols) * 91 }) }}>
        {shown.map((t) => (
          <TeamTile key={t.team} t={t} onTap={onTap} onGone={onGone} />
        ))}
        {typing && text && caps.length + shown.length === 0 ? <p className="ps-none">{on > 0 ? `${text} IS ON ALLIANCE ${on}` : `NO TEAM HAS ${text}`}</p> : null}
      </div>
    </>
  );
}
