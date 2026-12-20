import { useState } from 'react';
import { CODED_ROLES, ROLE_LABELS, codeProblems, message, type Role } from '@fieldside/domain';
import type { PageProps } from './index.js';
import { useAction, usePoll } from './allinone/client.js';
import { Labeled, ReplyLine, Section } from './allinone/parts.js';

interface SessionReply {
  roles: Role[];
  firstRun: boolean;
  codesSet: Record<string, boolean>;
  loopback: boolean;
}

interface Lockout {
  device: string;
  door: string;
  until: number;
  misses: number;
}

/** Sign-in, the role codes, and devices locked out after wrong codes. */
export function RolesPage(_props: PageProps) {
  const session = usePoll('/api/session', 2000) as (SessionReply & { ok: boolean }) | null;
  const signIn = useAction();
  const setCode = useAction();
  const lockAction = useAction();
  const [role, setRole] = useState<Role>('admin');
  const [code, setCodeValue] = useState('');
  const [newRole, setNewRole] = useState<Role>('admin');
  const [newCode, setNewCode] = useState('');
  const isAdmin = session?.roles?.includes('admin') ?? false;
  const lockouts = usePoll(isAdmin ? '/api/codes/lockouts' : null, 3000) as { lockouts?: Lockout[] } | null;
  const firstRun = session?.firstRun ?? false;
  const preview = newCode ? codeProblems(newRole, newCode) : [];

  return (
    <>
      <h2>Roles and codes</h2>
      <Section title="This computer">
        <p>
          {session?.roles && session.roles.length > 0
            ? `Signed in as ${session.roles.map((r) => ROLE_LABELS[r]).join(' and ')}.`
            : 'Not signed in. Every action needs a role code.'}
        </p>
        {session?.roles && session.roles.length > 0 ? (
          <div className="aio-actions">
            <button type="button" onClick={() => void signIn.run('/api/session/sign-out')}>
              Sign out
            </button>
          </div>
        ) : null}
        {firstRun ? (
          <p className="notice">
            {message('auth.firstRun').what} {message('auth.firstRun').todo}
          </p>
        ) : (
          <form
            className="aio-row"
            onSubmit={(e) => {
              e.preventDefault();
              void signIn.run('/api/session/sign-in', { role, code }).then(() => setCodeValue(''));
            }}
          >
            <Labeled label="Role">
              <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {CODED_ROLES.filter((r) => session?.codesSet?.[r]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </Labeled>
            <Labeled label="Code">
              <input type="password" autoComplete="off" value={code} onChange={(e) => setCodeValue(e.target.value)} />
            </Labeled>
            <button type="submit" className="primary" disabled={signIn.busy || !code}>
              Sign in
            </button>
          </form>
        )}
        <ReplyLine reply={signIn.reply} done="Signed in." />
      </Section>

      <Section title="Role codes">
        <p className="aio-muted">
          Fieldside never ships with a code. The admin code is set first, on this computer. Each role has its own code; the Desk and
          Announcer may share one. Changing a code signs out everyone who used it.
        </p>
        <table className="aio">
          <thead>
            <tr>
              <th>Role</th>
              <th>Code</th>
            </tr>
          </thead>
          <tbody>
            {CODED_ROLES.map((r) => (
              <tr key={r}>
                <td>{ROLE_LABELS[r]}</td>
                <td>{session?.codesSet?.[r] ? 'Set' : 'Not set'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {firstRun || isAdmin ? (
          <form
            className="aio-row"
            onSubmit={(e) => {
              e.preventDefault();
              void setCode.run('/api/codes/set', { role: newRole, code: newCode }).then((r) => {
                if (r.ok) setNewCode('');
              });
            }}
          >
            <Labeled label="Role">
              <select value={firstRun ? 'admin' : newRole} disabled={firstRun} onChange={(e) => setNewRole(e.target.value as Role)}>
                {CODED_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </Labeled>
            <Labeled label="New code">
              <input type="password" autoComplete="new-password" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
            </Labeled>
            <button type="submit" className="primary" disabled={setCode.busy || !newCode || preview.length > 0}>
              Set code
            </button>
          </form>
        ) : (
          <p className="aio-muted">Sign in as Admin to set codes.</p>
        )}
        {preview.length > 0 ? <ReplyLine reply={{ status: 422, ok: false, says: 'That code cannot be used.', problems: preview }} /> : null}
        <ReplyLine reply={setCode.reply} done="Code set. Everyone who used the old code is signed out." />
      </Section>

      {isAdmin ? (
        <Section title="Locked devices">
          {(lockouts?.lockouts ?? []).length === 0 ? (
            <p className="aio-muted">No device is locked out.</p>
          ) : (
            <table className="aio">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Role</th>
                  <th>Wrong codes</th>
                  <th>Locked for</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(lockouts?.lockouts ?? []).map((l) => (
                  <tr key={`${l.device}|${l.door}`}>
                    <td className="num">{l.device.slice(0, 8)}</td>
                    <td>{ROLE_LABELS[l.door as Role] ?? l.door}</td>
                    <td className="num">{l.misses}</td>
                    <td className="num">{l.until > Date.now() ? `${Math.ceil((l.until - Date.now()) / 1000)} s` : 'Not locked'}</td>
                    <td>
                      <button type="button" onClick={() => void lockAction.run('/api/codes/lockouts/clear', { device: l.device, door: l.door })}>
                        Clear
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ReplyLine reply={lockAction.reply} done="Lockout cleared." />
        </Section>
      ) : null}
    </>
  );
}
