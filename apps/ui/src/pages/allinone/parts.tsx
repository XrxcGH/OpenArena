import type { ReactNode } from 'react';
import type { Reply } from './client.js';
import './allinone.css';

/** The core's answer to the last action: a sentence, and the problems if any. */
export function ReplyLine({ reply, done = 'Done.' }: { reply: Reply | null; done?: string }) {
  if (!reply) return null;
  if (reply.ok) return <p className="aio-reply ok" role="status">{typeof reply.says === 'string' ? reply.says : done}</p>;
  const signIn = reply.status === 401 ? ' Sign in on the Roles and codes page.' : '';
  return (
    <div className="aio-reply bad" role="alert">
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
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="aio-section">
      <h3>{title}</h3>
      {children}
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

/** A side's teams, colored by side. Team numbers only; names stay on the team list. */
export function SideTeams({ id, teams }: { id: string; teams: string[] }) {
  return (
    <span className={`aio-side side-${id}`}>
      {teams.length > 0 ? teams.join(' ') : 'No teams'}
    </span>
  );
}

export function sideLabel(id: string): string {
  return id.length > 0 ? id[0]!.toUpperCase() + id.slice(1) : id;
}
