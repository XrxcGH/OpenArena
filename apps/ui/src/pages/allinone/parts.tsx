import type { ReactNode } from 'react';
import { Callout } from '../../shell/pageKit.js';
import type { Reply } from './client.js';
import { OfficialSignIn } from './OfficialAccess.js';
import './allinone.css';

/**
 * The core's answer to the last action: a sentence, and the problems if any.
 * A refusal only an Official may lift shows the Official sign-in in place;
 * after it, onRetry runs the action again.
 */
export function ReplyLine({ reply, done = 'Saved.', onRetry }: { reply: Reply | null; done?: string; onRetry?: () => unknown }) {
  if (!reply) return null;
  if (reply.ok)
    return (
      <Callout kind="ok" role="status" className="aio-reply">
        {typeof reply.says === 'string' ? reply.says : done}
      </Callout>
    );
  return (
    <Callout kind="err" role="alert" className="aio-reply">
      <p>{reply.says ?? 'That did not work.'}</p>
      {reply.problems && reply.problems.length > 0 ? (
        <ul>
          {reply.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {reply.signIn === 'official' && onRetry ? <OfficialSignIn verb="try again" onSignedIn={onRetry} /> : null}
    </Callout>
  );
}

/** A card with an Iris Deep head: the shared Card, under the name these pages use. */
export { Card as Section } from '../../shell/pageKit.js';

/** `wide`: two tracks of a .field-grid, for a path, a reason, or a team with its name. */
export function Labeled({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`aio-field${wide ? ' wide' : ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A side's teams as an alliance chip, always with the side's name. Team numbers only; names stay on the team list. */
export function SideTeams({ id, teams }: { id: string; teams: string[] }) {
  return (
    <span className={`chip aio-side${id === 'red' || id === 'blue' ? ` ${id}` : ''}`}>
      <strong>{sideLabel(id)}</strong> {teams.length > 0 ? teams.join(' ') : 'No teams'}
    </span>
  );
}

export function sideLabel(id: string): string {
  return id.length > 0 ? id[0]!.toUpperCase() + id.slice(1) : id;
}
