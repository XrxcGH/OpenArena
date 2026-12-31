import { useState } from 'react';
import { CROWD_FEATURES, CROWD_GROUPS, FUN_FORMATS, crowdOn, type FunId } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';
import { BigSwitch, type CrowdOn } from './parts.js';
import { featureList, screensWith, type ListPick } from './words.js';

/** The list of the crowd features, each with its switch. */
export function Features({ on }: { on: CrowdOn }) {
  const { now } = on;
  const [pick, setPick] = useState<ListPick>('matches');
  const [typed, setTyped] = useState('');
  const funOn = now.settings.fun ?? [];
  const count = (p: ListPick) => (p === 'fun' ? FUN_FORMATS.length : featureList(now, p).length + (p === 'on' ? funOn.length : 0));
  const list = featureList(now, pick, typed);
  const words = typed.toLowerCase().trim();
  const pilot = words ? 'autopilot automatic by itself'.includes(words) : pick === 'matches' || (pick === 'on' && now.settings.autopilot === true);
  const fun = FUN_FORMATS.filter((f) => (words ? `${f.title} fun match robots`.toLowerCase().includes(words) : pick === 'fun' || (pick === 'on' && funOn.includes(f.id))));
  // Not a component: a new one with each draw would be a new button, and a press during a draw would be lost.
  const pickButton = (id: ListPick, name: string) => (
    <button key={id} type="button" aria-pressed={!typed && pick === id} onClick={() => (setTyped(''), setPick(id))}>
      {name}
      <b data-needs={id === 'needs' && count(id) > 0 ? '' : undefined}>{count(id)}</b>
    </button>
  );
  return (
    <div className="cr-list">
      <nav aria-label="Which features">
        <input className="input" type="search" value={typed} placeholder="SEARCH" aria-label="Search the features" maxLength={40} onChange={(e) => setTyped(e.target.value)} />
        {pickButton('on', 'ON')}
        {pickButton('needs', 'NEEDS SETUP')}
        {pickButton('changed', 'CHANGED')}
        <hr />
        {CROWD_GROUPS.map((g) => pickButton(g.id, g.name))}
        {pickButton('fun', 'FUN MATCHES')}
      </nav>
      <div className="cr-rows">
        {pilot ? <PilotRow on={on} /> : null}
        {list.length === 0 && fun.length === 0 && !pilot ? <p className="cr-none">{typed ? 'NOTHING FOUND. TRY ANOTHER WORD' : pick === 'on' ? 'EVERY FEATURE IS OFF' : 'NOTHING HERE'}</p> : null}
        {list.map((f) => {
          const screens = screensWith(now, f.id);
          return (
            <section key={f.id} className="cr-row" aria-label={f.name}>
              <div>
                <h2>{f.name}</h2>
                {screens.length > 0 ? (
                  <small className="up">
                    <Icon name="displays" size={16} />
                    ON SCREEN: {screens.length > 2 ? `${screens.length} SCREENS` : screens.join(', ')}
                  </small>
                ) : (
                  <small>{f.line}</small>
                )}
              </div>
              <span className="cr-label">{f.label}</span>
              <BigSwitch on={crowdOn(now.settings, f.id)} label={f.name} onChange={(v) => void on.change({ on: { [f.id]: v } })} />
              <button type="button" className="cr-link" aria-label={`Settings of ${f.name}`} onClick={() => on.open(f.id)}>
                SETTINGS
              </button>
            </section>
          );
        })}
        {fun.map((f) => (
          <section key={f.id} className="cr-row" aria-label={f.title.toUpperCase()}>
            <div>
              <h2>{f.title.toUpperCase()}</h2>
              <small>{FUN_LINES[f.id]}</small>
            </div>
            <span className="cr-label">ROBOTS</span>
            <BigSwitch on={funOn.includes(f.id)} label={f.title.toUpperCase()} onChange={(v) => void on.change({ fun: { [f.id]: v } })} />
            <span />
          </section>
        ))}
      </div>
    </div>
  );
}

/** Who drives. The robots are always those of teams that lend them. */
const FUN_LINES: Record<FunId, string> = {
  mentor: 'Mentors drive the robots of their teams',
  newDrivers: 'Students who never drove in a match',
  alumni: 'Former team members drive',
  swappedSeats: 'Drivers and operators change places',
  volunteers: 'The crew of the event against the teams',
  luckyDraw: 'The alliances are drawn from a hat',
};

/** AUTOPILOT: the features that are on take turns by themselves, each at its time. */
function PilotRow({ on }: { on: CrowdOn }) {
  const s = on.now.strip;
  return (
    <section className="cr-row" aria-label="AUTOPILOT">
      <div>
        <h2>AUTOPILOT</h2>
        <small>{s.failed ? 'It stopped. Switch it off and on again' : 'Shows what is on at its right time, never over a match'}</small>
      </div>
      <span className="cr-label">NO PRESSES</span>
      <BigSwitch on={s.autopilot} label="AUTOPILOT" disabled={on.busy} onChange={(v) => void on.change({ autopilot: v })} />
      <span />
    </section>
  );
}

/** TURN OFF ALL FEATURES, then the way back. Up next stays on, as it is how people find their match. */
export function AllOff({ on }: { on: CrowdOn }) {
  const { settings } = on.now;
  const running = CROWD_FEATURES.filter((f) => f.id !== 'upNext' && crowdOn(settings, f.id)).length;
  if (running === 0 && settings.wasOn?.length)
    return (
      <button type="button" className="evs-go" disabled={on.busy} onClick={() => void on.change({ backOn: true })}>
        TURN {settings.wasOn.length} BACK ON
      </button>
    );
  return (
    <button type="button" disabled={running === 0} onClick={() => void on.change({ allOff: true })}>
      <Icon name="x" size={18} />
      TURN OFF ALL FEATURES
    </button>
  );
}
