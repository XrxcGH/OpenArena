import { useState } from 'react';
import { ADULT_ONLY_ROLES, NO_QR_SIGN_IN, ROLE_LABELS, codeProblems, minimumCodeLength, type Role, type RoleStatus } from '@fieldside/domain';
import { post, useDesk } from '../desk.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Modal, Problems } from '../shell/Modal.js';
import type { PageProps } from './index.js';

export function RolesPage(_props: PageProps) {
  return (
    <>
      <PageHeader title="Roles and access" sub="Each role has its own code. Fieldside ships with none: a role without a code cannot sign in. This computer always has the desk view." />
      <AdminGate what="set role codes and sign out devices">
        <RolesBody />
      </AdminGate>
    </>
  );
}

function RolesBody() {
  const { desk, refresh, toast } = useDesk();
  const [setting, setSetting] = useState<RoleStatus | null>(null);
  const signOutRole = async (role: Role) => {
    const r = await post<{ ended: number }>('/api/codes/sign-out', { role });
    if (!r.ok) return toast(r.says, 'err');
    toast(`Signed out ${r.ended} ${ROLE_LABELS[role]} sessions.`);
    await refresh();
  };
  return (
    <div className="col" style={{ gap: 16 }}>
      <section className="card">
        <div className="card-head">Roles</div>
        <div className="table-box">
          <table className="table">
            <thead>
              <tr>
                <th>Role</th>
                <th>Code</th>
                <th>Signed in</th>
                <th>Notes</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {desk.roles.map((r) => (
                <tr key={r.role}>
                  <td>{r.label}</td>
                  <td>{r.codeSet ? <span className="badge ok">Set</span> : <span className="badge off">Not set</span>}</td>
                  <td>{r.sessions}</td>
                  <td className="muted">
                    {[ADULT_ONLY_ROLES.includes(r.role) ? 'Adults only' : null, NO_QR_SIGN_IN.includes(r.role) ? 'No QR sign-in' : null, `At least ${minimumCodeLength(r.role)} characters`].filter(Boolean).join('. ')}.
                  </td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                      <button type="button" className="btn" onClick={() => setSetting(r)}>
                        {r.codeSet ? 'Change code' : 'Set code'}
                      </button>
                      <button type="button" className="btn ghost" disabled={r.sessions === 0} onClick={() => void signOutRole(r.role)}>
                        Sign out all
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <div className="card-head">Signed-in devices</div>
        <div className="card-body">
          {desk.sessions.length === 0 ? (
            <p className="muted">No device is signed in.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Device</th>
                  <th>Address</th>
                  <th>Since</th>
                  <th>Ends</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {desk.sessions.map((s) => (
                  <tr key={s.ref}>
                    <td>{ROLE_LABELS[s.role]}</td>
                    <td className="mono">{s.device}</td>
                    <td className="mono">{s.address}</td>
                    <td>{new Date(s.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</td>
                    <td>{new Date(s.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</td>
                    <td>
                      <button type="button" className="btn ghost" onClick={async () => {
                        await post('/api/codes/sign-out', { ref: s.ref });
                        await refresh();
                      }}>
                        Sign out
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      <section className="card">
        <div className="card-head">
          Locked-out devices
          <span className="spacer" />
          <button type="button" className="btn ghost" disabled={desk.lockouts.length === 0} onClick={async () => {
            const r = await post<{ cleared: number }>('/api/codes/clear-lockouts', {});
            if (r.ok) toast(`Cleared ${r.cleared} locks.`);
            await refresh();
          }}>
            Clear all
          </button>
        </div>
        <div className="card-body">
          {desk.lockouts.length === 0 ? (
            <p className="muted">No device is locked out. Five wrong codes lock one device at one door for a minute, longer each time.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Door</th>
                  <th>Wrong codes</th>
                  <th>Locked until</th>
                </tr>
              </thead>
              <tbody>
                {desk.lockouts.map((l) => (
                  <tr key={`${l.device}-${l.door}`}>
                    <td className="mono">{l.device}</td>
                    <td>{ROLE_LABELS[l.door]}</td>
                    <td>{l.misses}</td>
                    <td>{new Date(l.until).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {setting ? <SetCodeDialog role={setting} onClose={() => setSetting(null)} /> : null}
    </div>
  );
}

function SetCodeDialog({ role, onClose }: { role: RoleStatus; onClose: () => void }) {
  const { refresh, toast } = useDesk();
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const p = codeProblems(role.role, code);
    if (code !== confirm) p.push('The two codes do not match. Type the same code twice.');
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    const r = await post<{ says: string }>('/api/codes/set', { role: role.role, code, confirm, adminCode });
    setBusy(false);
    setAdminCode('');
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    toast(r.says);
    await refresh();
    onClose();
  };
  return (
    <Modal
      title={`${role.codeSet ? 'Change' : 'Set'} the ${role.label} code`}
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy || !code || !adminCode}>
            Save code
          </button>
        </>
      }
    >
      <Problems items={problems} />
      {role.codeSet ? <p>Every device signed in with the old code is signed out.</p> : null}
      <div className="field-row">
        <label htmlFor="rc-code">New code (at least {minimumCodeLength(role.role)} characters)</label>
        <input id="rc-code" className="input" type="password" autoComplete="new-password" value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="rc-confirm">Type it again</label>
        <input id="rc-confirm" className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="rc-admin">{role.role === 'admin' ? 'Current admin code' : 'Admin code'}</label>
        <input id="rc-admin" className="input" type="password" autoComplete="current-password" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
      </div>
    </Modal>
  );
}
