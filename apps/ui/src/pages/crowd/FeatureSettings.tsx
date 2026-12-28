import { useState } from 'react';
import { READY_THANKS, SCREEN_NAME, THANKS_LINE_MAX, THANKS_MOST, THANKS_TITLE_MAX, crowdFeature, crowdOn, thanksCards, type CrowdId, type ScreenGroup, type ScreenSeen, type ThanksCard } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';
import { Modal } from '../../shell/Modal.js';
import { Settle } from '../../shell/Settle.js';
import { BigSwitch, type CrowdOn } from './parts.js';
import { BreakButtons } from './ScreensNow.js';
import { KIND_NAME, clock, screenList } from './words.js';

const GROUP: Record<ScreenGroup, string> = { main: 'MAIN', pit: 'PIT', lobby: 'LOBBY' };

/** The settings of one feature: its switch, where it shows and for how long, and what is its own. */
export function FeatureSettings({ on, id }: { on: CrowdOn; id: Exclude<CrowdId, 'thanks'> }) {
  const f = crowdFeature(id)!;
  const s = on.now.settings;
  return (
    <div className="cr-rows">
      <Line name="ON THE SCREENS" line={f.line}>
        <BigSwitch on={crowdOn(s, id)} label={f.name} onChange={(v) => void on.change({ on: { [id]: v } })} />
      </Line>
      <Line name="WHERE" line="Which screens show it">
        <b>{f.screens.map((g) => GROUP[g]).join(', ')}</b>
      </Line>
      <Line name="HOW LONG" line={f.restSec ? `Then it rests for ${clock(f.restSec)}` : 'Each time'}>
        <b>{f.lengthSec === null ? 'UNTIL IT IS OVER' : id === 'rankings' ? `${clock(on.now.ready.rankings?.sec ?? f.lengthSec)}, ONE PASS` : id === 'teamsNext' ? `${clock(f.lengthSec)} A PAGE` : clock(f.lengthSec)}</b>
      </Line>
      {id === 'upNext' ? (
        <Line name="MINUTES BEHIND" line="Off: a late day says RUNNING LATE, with no number">
          <BigSwitch on={s.minutesLate !== false} label="Minutes behind" onChange={(v) => void on.change({ minutesLate: v })} />
        </Line>
      ) : null}
      {id === 'teamsNext' ? (
        <Line name="TIMES" line="Off: only the match and the side">
          <BigSwitch on={s.teamTimes !== false} label="Times" onChange={(v) => void on.change({ teamTimes: v })} />
        </Line>
      ) : null}
      {id === 'breakClock' ? (
        <Settle on={on.now.break !== null}>
          {on.now.break ? (
            <BreakButtons on={on} />
          ) : (
            <div className="cr-break">
              <b>START A BREAK NOW</b>
              {[5, 10, 15, 30].map((min) => (
                <button key={min} type="button" disabled={on.busy} onClick={() => void on.press('/api/day/break', { action: 'start', min })}>
                  {min} MIN
                </button>
              ))}
            </div>
          )}
        </Settle>
      ) : null}
    </div>
  );
}

function Line({ name, line, children }: { name: string; line: string; children: React.ReactNode }) {
  return (
    <section className="cr-row cr-two" aria-label={name}>
      <div>
        <h2>{name}</h2>
        <small>{line}</small>
      </div>
      {children}
    </section>
  );
}

/** The thank-you cards as the screens show them, each with its switch. */
export function Slides({ on, teams, editing, setEditing }: { on: CrowdOn; teams: number; editing: ThanksCard | 'new' | null; setEditing: (card: ThanksCard | 'new' | null) => void }) {
  const s = on.now.settings;
  const cards = s.thanks ?? READY_THANKS;
  const live = crowdOn(s, 'thanks');
  return (
    <>
      <div className="cr-row cr-two">
        <div>
          <h2>ON THE SCREENS</h2>
          <small>{clock(crowdFeature('thanks')!.lengthSec!)} each, then it rests for {clock(crowdFeature('thanks')!.restSec)}</small>
        </div>
        <BigSwitch on={live} label="THANK-YOU SLIDES" onChange={(v) => void on.change({ on: { thanks: v } })} />
      </div>
      <div className="cr-slides">
        {cards.map((c) => {
          const drawn = thanksCards({ thanks: [{ ...c, off: false }] }, teams)[0]!;
          return (
            <section key={c.id} aria-label={c.title}>
              <div data-off={c.off ? '' : undefined}>
                <small>THANK YOU</small>
                <b>{drawn.title}</b>
                <span>{drawn.line}</span>
              </div>
              <button type="button" aria-label={`Change ${c.title}`} onClick={() => setEditing(c)}>
                <Icon name="pencil" size={18} />
              </button>
              <BigSwitch on={!c.off} label={c.title} onChange={(v) => void on.change({ card: { id: c.id, off: !v } })} />
            </section>
          );
        })}
      </div>
      {editing ? <CardDialog on={on} card={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

export const cardsLeft = (on: CrowdOn): number => THANKS_MOST - (on.now.settings.thanks ?? READY_THANKS).length;

function CardDialog({ on, card, onClose }: { on: CrowdOn; card: ThanksCard | null; onClose: () => void }) {
  const [title, setTitle] = useState(card?.title ?? '');
  const [line, setLine] = useState(card?.line ?? '');
  const save = async (change: { title?: string; line?: string; remove?: true }) => {
    if (await on.change({ card: { ...(card ? { id: card.id } : {}), ...change } })) onClose();
  };
  return (
    <Modal
      title={card ? `CHANGE ${card.title}` : 'ADD A CARD'}
      onClose={onClose}
      busy={on.busy}
      actions={
        <>
          {card ? (
            <button type="button" className="btn" disabled={on.busy} onClick={() => void save({ remove: true })}>
              TAKE OUT
            </button>
          ) : null}
          <button type="button" className="btn" disabled={on.busy} onClick={onClose}>
            CANCEL
          </button>
          <button type="button" className="btn primary" disabled={on.busy || !title.trim()} onClick={() => void save({ title, line })}>
            SAVE
          </button>
        </>
      }
    >
      <form
        className="cr-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim() && !on.busy) void save({ title, line });
        }}
      >
        <label>
          WHO YOU THANK
          <input className="input" value={title} maxLength={THANKS_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          THE LINE UNDER IT
          <input className="input" value={line} maxLength={THANKS_LINE_MAX} onChange={(e) => setLine(e.target.value)} />
        </label>
        <p>Thank crews and groups. No names of people.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** Each connected screen: its name, its group, and the field in its address. */
export function ScreenNames({ on }: { on: CrowdOn }) {
  const [naming, setNaming] = useState<ScreenSeen | null>(null);
  const { now } = on;
  const saved = now.settings.screens ?? [];
  const here = screenList(now.seen);
  const away = saved.filter((s) => !here.some((x) => x.id === s.id)).map((s): ScreenSeen => ({ id: s.id, name: s.name, group: s.group, kind: s.id.startsWith('display-') ? 'display' : 'pit', station: null, field: null, address: '', since: '' }));
  const group = (s: ScreenSeen): ScreenGroup => s.group ?? (s.kind === 'display' ? 'main' : 'pit');
  return (
    <div className="cr-rows">
      {here.length + away.length === 0 ? <p className="cr-none">NO SCREEN IS CONNECTED. OPEN ONE FROM THE DISPLAYS PAGE</p> : null}
      {[...here, ...away].map((s, i) => {
        const gone = away.includes(s);
        return (
          <section key={s.id ?? i} className="cr-row screen" aria-label={KIND_NAME(s)} data-gone={gone ? '' : undefined}>
            <button type="button" className="cr-name" disabled={!s.id} aria-label={`Name ${KIND_NAME(s)}`} onClick={() => setNaming(s)}>
              <b>{KIND_NAME(s)}</b>
              {s.id ? <Icon name="pencil" size={16} /> : null}
              <small>{gone ? 'NOT CONNECTED' : s.name ? '' : 'NO NAME YET'}</small>
            </button>
            <div className="cr-groups" role="group" aria-label="Group">
              {(['main', 'pit', 'lobby'] as const).map((g) => (
                <button key={g} type="button" aria-pressed={group(s) === g} disabled={!s.id || on.busy || (g === 'main') !== (s.kind === 'display')} onClick={() => group(s) !== g && void on.change({ screen: { id: s.id!, name: saved.find((x) => x.id === s.id)?.name ?? freeName(g, saved.map((x) => x.name)), group: g } })}>
                  {GROUP[g]}
                </button>
              ))}
            </div>
            <span>{gone ? '' : (now.fields.find((f) => f.fieldId === s.field)?.label.toUpperCase() ?? 'ALL FIELDS')}</span>
          </section>
        );
      })}
      {naming ? <NameDialog on={on} screen={naming} onClose={() => setNaming(null)} /> : null}
    </div>
  );
}

/** A group is saved with a name, so a screen without one gets the first that is free. */
export function freeName(group: ScreenGroup, taken: readonly string[]): string {
  const base = { main: 'Main screen', pit: 'Pit screen', lobby: 'Lobby screen' }[group];
  const has = (n: string) => taken.some((t) => t.toLowerCase() === n.toLowerCase());
  let n = 1;
  while (has(n === 1 ? base : `${base} ${n}`)) n += 1;
  return n === 1 ? base : `${base} ${n}`;
}

function NameDialog({ on, screen, onClose }: { on: CrowdOn; screen: ScreenSeen; onClose: () => void }) {
  const has = on.now.settings.screens?.find((x) => x.id === screen.id);
  const [name, setName] = useState(has?.name ?? '');
  const good = SCREEN_NAME.test(name.trim());
  const save = async (to: string | null) => {
    if (await on.change({ screen: { id: screen.id!, name: to } })) onClose();
  };
  return (
    <Modal
      title="NAME THIS SCREEN"
      onClose={onClose}
      busy={on.busy}
      actions={
        <>
          {has ? (
            <button type="button" className="btn" disabled={on.busy} onClick={() => void save(null)}>
              TAKE THE NAME AWAY
            </button>
          ) : null}
          <button type="button" className="btn" disabled={on.busy} onClick={onClose}>
            CANCEL
          </button>
          <button type="button" className="btn primary" disabled={on.busy || !good} onClick={() => void save(name.trim())}>
            SAVE
          </button>
        </>
      }
    >
      <form
        className="cr-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (good && !on.busy) void save(name.trim());
        }}
      >
        <label>
          NAME
          <input className="input" value={name} maxLength={24} placeholder="Lobby TV" onChange={(e) => setName(e.target.value)} />
        </label>
        <p>Letters and numbers. This device keeps the name, also after a restart.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
