/**
 * The step that needs two people (core: two-yes.ts): the event lead types the admin code, and the head referee types
 * their PIN here or says yes on their own tablet. It asks the core once a second, so a yes from the tablet shows.
 */

import { useState, type ReactNode } from 'react';
import type { AgreeView, RecountChange, Yes, YesKind, YesWho } from '@openarena/domain';
import { timeOf } from '../lib/time.js';
import { PinDialog } from '../pages/Crew.js';
import { useAction, usePoll } from '../pages/allinone/client.js';
import { ReplyLine } from '../pages/allinone/parts.js';
import { Icon } from './icons.js';
import { Settle } from './Settle.js';
import './twoYes.css';

/** What waits for the two, asked once a second. Null until the core answered. */
export function useAgree(): AgreeView | null {
  const r = usePoll('/api/agree');
  return r?.ok ? (r as unknown as AgreeView) : null;
}

const HOW: Record<Yes['how'], string> = { adminCode: 'with the admin code', pin: 'with the PIN', tablet: 'on their tablet' };

/** `ask`: what a first yes is about, when nobody has said yes yet. `missing`: why nobody can say yes now, such as a choice the desk still has to make. */
export function TwoYes({ kind, ask, missing = null, timeZone, onDecided }: { kind: YesKind; ask?: { change: RecountChange; reason: string }; missing?: string | null; timeZone: string | undefined; onDecided: (says: string) => void }) {
  const view = useAgree();
  const act = useAction();
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [setting, setSetting] = useState(false);
  if (!view) return <p className="two-wait">Asking OpenArena who said yes.</p>;
  const q = view.questions.find((x) => x.kind === kind);
  const yes = q?.yes ?? {};
  const any = Boolean(yes.eventLead ?? yes.headReferee);
  const no = any ? undefined : view.no[kind];
  const stopped = missing !== null;
  // Answered on another device: the page around this follows in a moment.
  if (kind === 'lostResults' && !q) return <p className="two-wait">Nothing waits for a yes any more.</p>;

  const send = async (who: YesWho, secret: object) => {
    const r = await act.run('/api/agree/yes', { kind, ...(q ? { id: q.id } : ask), who, ...secret });
    setCode('');
    setPin('');
    if (r.ok && r.decided === true) onDecided(r.says ?? 'Done.');
  };
  const box = (who: YesWho, title: string, form: ReactNode) => {
    const y = yes[who];
    return (
      <section className={`two-box${y ? ' yes' : ''}`} aria-label={title}>
        <h3>{title}</h3>
        {y ? (
          <p className="two-said">
            <Icon name="check" size={18} /> {`Said yes at ${timeOf(y.at, timeZone)}, ${HOW[y.how]}`}
          </p>
        ) : (
          form
        )}
      </section>
    );
  };
  const typed = (label: string, value: string, set: (v: string) => void, go: () => void, digits = false) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value && !act.busy && !stopped) go();
      }}
    >
      <label className="aio-field">
        <span>{label}</span>
        <input className="input" type="password" autoComplete="off" inputMode={digits ? 'numeric' : undefined} value={value} onChange={(e) => set(e.target.value)} />
      </label>
      <button type="submit" className="btn primary" disabled={act.busy || stopped || value === ''}>
        Yes
      </button>
    </form>
  );

  return (
    <div className="two">
      <p className="two-lead">{stopped ? missing : 'Both must say yes, within 30 minutes.'}</p>
      <div className="two-boxes">
        {box('eventLead', 'Event lead', typed('Admin code', code, setCode, () => void send('eventLead', { adminCode: code })))}
        {box(
          'headReferee',
          'Head referee',
          <>
            {view.tablet === 'none' ? null : <p>{view.tablet === 'away' ? 'Their tablet has no link. They can type the PIN here.' : yes.eventLead ? 'Their tablet asks them now, or after the match when one is loaded. Or they type the PIN here.' : 'Their tablet asks them after the event lead said yes. Or they type the PIN here.'}</p>}
            {view.pinSet ? (
              typed('Head referee PIN', pin, setPin, () => void send('headReferee', { pin }), true)
            ) : (
              <>
                <p>No head referee PIN is set.</p>
                <button type="button" className="btn" onClick={() => setSetting(true)}>
                  Set the PIN
                </button>
              </>
            )}
          </>,
        )}
      </div>
      {no ? <p className="two-no">{`${no.who === 'headReferee' ? 'The head referee' : 'The desk'} said no at ${timeOf(no.at, timeZone)}. Nothing was changed.`}</p> : null}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
      {any ? (
        <Settle on={`${q!.id} ${Object.keys(yes).join()}`}>
          <button type="button" className="btn ghost" disabled={act.busy} onClick={() => void act.run('/api/agree/no', { kind, id: q!.id })}>
            Take the yes back
          </button>
        </Settle>
      ) : null}
      {setting ? <PinDialog set={false} onClose={() => setSetting(false)} /> : null}
    </div>
  );
}
