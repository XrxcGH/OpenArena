import { Children, type ReactNode } from 'react';
import type { CrowdChange, CrowdNow } from '@openarena/domain';
import { Icon } from '../../shell/icons.js';
import { Settle } from '../../shell/Settle.js';
import type { Undo } from './words.js';

/** What every part of the CROWD page gets. */
export interface CrowdOn {
  now: CrowdNow;
  /** The core's clock now. */
  at: number;
  busy: boolean;
  /** Sends one change of the settings. True once it is saved. */
  change: (change: CrowdChange) => Promise<boolean>;
  /** Sends one press that nothing saves. */
  press: (path: string, body?: Record<string, unknown>) => Promise<boolean>;
  open: (part: CrowdPart) => void;
}

export type CrowdPart = 'features' | 'now' | 'upNext' | 'rankings' | 'teamsNext' | 'breakClock' | 'thanks' | 'bestOfDay' | 'screens';

/** The large switch of the crowd pages: green with ON, or an outline with OFF. */
export function BigSwitch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className="cr-switch" disabled={disabled} onClick={() => onChange(!on)}>
      <span>{on ? 'ON' : 'OFF'}</span>
      <i aria-hidden="true" />
    </button>
  );
}

export type Said = { kind: 'saved' | 'saving' | 'bad' | 'idle'; words: string };

/** The bar under each part: what happened to the last press, UNDO, and the buttons of the part. */
export function CrowdFoot({ said, undo, note, busy, onUndo, children }: { said: Said; undo: Undo | null; note?: ReactNode; busy: boolean; onUndo: () => void; children?: ReactNode }) {
  // Nothing to say and nothing to press: no empty box. The footer stays for the next SAVED to be read out.
  const empty = !said.words && !note && !undo && Children.toArray(children).length === 0;
  return (
    <footer className={empty ? 'sr-only' : `evs-foot${said.kind === 'bad' ? ' bad' : ''}`} aria-live="polite">
      <div>
        <b role={said.kind === 'bad' ? 'alert' : undefined}>
          {said.kind === 'saved' ? <Icon name="check" size={20} /> : null}
          {said.words}
        </b>
        {note ? <small>{note}</small> : null}
      </div>
      {/* UNDO comes and goes, and the button beside it moves to its place. */}
      <Settle on={undo?.words}>
        {children}
        {undo ? (
          <button type="button" disabled={busy} onClick={onUndo}>
            <Icon name="undo" size={16} />
            UNDO: {undo.words}
          </button>
        ) : null}
      </Settle>
    </footer>
  );
}
