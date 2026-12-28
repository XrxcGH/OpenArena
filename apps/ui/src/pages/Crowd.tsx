/** The CROWD page: what the big screens show between matches. Each feature has its own switch. */

import { useEffect, useRef, useState } from 'react';
import { crowdFeature, type CrowdChange, type CrowdNow, type ThanksCard } from '@openarena/domain';
import { EmptyState } from '../shell/pageKit.js';
import { SCREENS_NOW } from '../shell/AutoStrip.js';
import { Icon } from '../shell/icons.js';
import { post, useDesk } from '../desk.js';
import { useNow, usePoll } from './allinone/client.js';
import { FeatureSettings, ScreenNames, Slides, cardsLeft } from './crowd/FeatureSettings.js';
import { AllOff, Features } from './crowd/Features.js';
import { CrowdFoot, type CrowdOn, type CrowdPart, type Said } from './crowd/parts.js';
import { ScreensNow } from './crowd/ScreensNow.js';
import { undoOf, type Undo } from './crowd/words.js';
import type { PageProps } from './index.js';
import './event/event.css';
import './crowd/crowd.css';

const SAID_MS = 5000;
const TABS: ReadonlyArray<[CrowdPart, string]> = [
  ['now', 'SCREENS NOW'],
  ['features', 'FEATURES'],
  ['screens', 'SCREENS'],
];

export function CrowdPage({ state }: PageProps) {
  const { refresh } = useDesk();
  const at = useNow();
  const polled = usePoll('/api/crowd', 1000) as (CrowdNow & { ok: boolean; says?: string; askedAt?: number }) | null;
  const [answer, setAnswer] = useState<{ view: CrowdNow; at: number } | null>(null);
  const [part, setPart] = useState<CrowdPart>('now');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>({ kind: 'idle', words: '' });
  const [undo, setUndo] = useState<Undo | null>(null);
  const [card, setCard] = useState<ThanksCard | 'new' | null>(null);
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    top.current?.scrollIntoView({ block: 'nearest' });
  }, [part]);

  // The answer to a press is newer than a poll that was asked before it.
  const now: CrowdNow | null = answer && !((polled?.askedAt ?? 0) > answer.at) ? answer.view : polled?.ok ? polled : (answer?.view ?? null);
  const latest = useRef(now);
  latest.current = now;

  // A result is about the last press. It goes with the page it was made on, and after a moment; a refusal stays until the next press.
  const openPart = (next: CrowdPart) => {
    setPart(next);
    setSaid({ kind: 'idle', words: '' });
  };
  useEffect(() => {
    const open = () => openPart('now');
    window.addEventListener(SCREENS_NOW, open);
    return () => window.removeEventListener(SCREENS_NOW, open);
  }, []);
  useEffect(() => {
    if (said.kind !== 'saved') return undefined;
    const t = setTimeout(() => setSaid({ kind: 'idle', words: '' }), SAID_MS);
    return () => clearTimeout(t);
  }, [said]);

  const send = async (path: string, body: unknown): Promise<{ ok: boolean; says?: string }> => {
    setBusy(true);
    setSaid({ kind: 'saving', words: 'ONE MOMENT' });
    const r = await post<{ view?: CrowdNow }>(path, body);
    const view = r.ok ? r.view : (r.body?.view as CrowdNow | undefined);
    if (view) setAnswer({ view, at: performance.now() });
    setBusy(false);
    return r;
  };
  const change = async (what: CrowdChange, undoing = false): Promise<boolean> => {
    const before = latest.current!.settings;
    const r = await send('/api/event/crowd', { change: what });
    setSaid(r.ok ? { kind: 'saved', words: 'SAVED' } : { kind: 'bad', words: r.says ?? 'NOT SAVED' });
    if (r.ok) {
      setUndo(undoing ? null : undoOf(before, what));
      void refresh();
    }
    return r.ok;
  };
  const press = async (path: string, body: Record<string, unknown> = {}): Promise<boolean> => {
    const r = await send(path, body);
    setSaid(r.ok ? { kind: 'saved', words: path === '/api/crowd/find' ? 'EACH SCREEN SHOWS ITS NAME' : 'DONE' } : { kind: 'bad', words: r.says ?? 'THAT DID NOT WORK' });
    if (r.ok) void refresh();
    return r.ok;
  };

  if (!now) return <EmptyState icon="displays" title={polled ? (polled.says ?? 'The crowd page did not load') : 'Loading the screens'} />;
  const on: CrowdOn = { now, at, busy, change, press, open: openPart };
  const tab = TABS.some(([id]) => id === part);
  const title = part === 'thanks' ? 'THANK-YOU SLIDES' : (crowdFeature(part)?.name ?? 'CROWD');
  const note = part === 'thanks' ? 'NO NAMES OF PEOPLE' : part === 'screens' ? 'THE FIELD COMES FROM THE ADDRESS OF THE SCREEN' : now.linked ? 'THE OFFICIAL SYSTEM HAS THE MAIN SCREEN' : null;
  return (
    <div className="evs crowd">
      <div className="evs-head">
        {tab ? null : (
          <button type="button" aria-label="Back to the features" onClick={() => openPart('features')}>
            <Icon name="back" size={22} />
          </button>
        )}
        <h1 ref={top}>{title}</h1>
        {tab ? (
          <nav className="evs-tabs" aria-label="Parts of this page">
            {TABS.map(([id, name]) => (
              <button key={id} type="button" aria-current={part === id ? 'page' : undefined} onClick={() => openPart(id)}>
                {name}
              </button>
            ))}
          </nav>
        ) : null}
      </div>
      {part === 'now' ? <ScreensNow on={on} /> : part === 'features' ? <Features on={on} /> : part === 'screens' ? <ScreenNames on={on} /> : part === 'thanks' ? <Slides on={on} teams={state.teams.order.length} editing={card} setEditing={setCard} /> : <FeatureSettings on={on} id={part} />}
      <CrowdFoot said={said} undo={undo} note={note} busy={busy} onUndo={() => undo && void change(undo.change, true)}>
        {part === 'features' || part === 'now' ? <AllOff on={on} /> : null}
        {part === 'screens' ? (
          <button type="button" disabled={now.seen.length === 0} onClick={() => void press('/api/crowd/find')}>
            <Icon name="displays" size={18} />
            FIND A SCREEN
          </button>
        ) : null}
        {part === 'thanks' ? (
          <button type="button" disabled={cardsLeft(on) <= 0} onClick={() => setCard('new')}>
            <Icon name="plus" size={18} />
            ADD A CARD
          </button>
        ) : null}
      </CrowdFoot>
    </div>
  );
}
