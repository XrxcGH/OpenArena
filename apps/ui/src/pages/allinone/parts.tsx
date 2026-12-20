import type { ReactNode } from 'react';
import { Callout } from '../../shell/pageKit.js';
import type { Reply } from './client.js';
import './allinone.css';

/** The core's answer to the last action: a sentence, and the problems if any. */
export function ReplyLine({ reply, done = 'Done.' }: { reply: Reply | null; done?: string }) {
  if (!reply) return null;
  if (reply.ok)
    return (
      <Callout kind="ok" role="status" className="aio-reply">
        {typeof reply.says === 'string' ? reply.says : done}
      </Callout>
    );
  const signIn = reply.status === 401 ? ' Sign in on the Roles and access page.' : '';
  return (
    <Callout kind="err" role="alert" className="aio-reply">
      <p>
        {reply.says ?? 'That did not work.'}
        {signIn}
      </p>
      {reply.problems && reply.problems.length > 0 ? (
        <ul>
          {reply.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
    </Callout>
  );
}

/** A card with an Iris Deep head. */
export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card aio-section">
      <div className="card-head">
        <span className="truncate">{title}</span>
        {actions ? (
          <>
            <span className="spacer" />
            {actions}
          </>
        ) : null}
      </div>
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="aio-field">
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
