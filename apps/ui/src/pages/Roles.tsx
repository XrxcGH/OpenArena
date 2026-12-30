import { useState } from 'react';
import { ADULT_ONLY_ROLES, NO_QR_SIGN_IN, MIN_CODE_LENGTH, ROLE_LABELS, cleanCode, codeProblems, says, type Role } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { stampOf, timeOf } from '../lib/time.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Icon } from '../shell/icons.js';
import { MainOnly, useSecondDesk } from '../shell/MainOnly.js';
import { Modal, Problems } from '../shell/Modal.js';
import { Card, TableBox } from '../shell/pageKit.js';
import { useSettling } from '../shell/Settle.js';
import type { PageProps } from './index.js';

/** The core's whole-network and this-computer lockout rows, in words. */
const LOCKOUT_DEVICE_WORDS: Record<string, string> = { network: 'New devices on the network (slowed, not locked)', 'this-computer': 'This computer' };

export function RolesPage(_props: PageProps) {
  return (
    <>
      <PageHeader title="Roles and access" sub="Every device signs in with the one admin code. The role it signs in as decides what it may do." />
      <AdminGate what="change the admin code and sign out devices" standalone>
        <RolesBody />
      </AdminGate>
    </>
  );
}

function RolesBody() {
  const { desk, refresh, toast } = useDesk();
  const second = useSecondDesk();
  const [changing, setChanging] = useState(false);
  const signOutRole = async (role: Role) => {
    const r = await post<{ ended: number }>('/api/codes/sign-out', { role });
    if (!r.ok) return toast(r.says, 'err');
    toast(`Signed out ${r.ended} ${ROLE_LABELS[role]} sessions.`);
    await refresh();
  };
  // One row for each device: Sign out ends every role it holds.
  const devices = desk.sessions.filter((s, i, all) => all.findIndex((x) => x.ref === s.ref) === i).map((s) => ({ ...s, roles: desk.sessions.filter((x) => x.ref === s.ref).map((x) => x.role) }));
  // The next device comes up where the one that went stood.
  const settling = useSettling(devices.map((s) => s.ref).join(' '));
  return (
    <>
      <Card
        title="Admin code"
        actions={
          second ? null : (
            <button type="button" className="btn small" onClick={() => setChanging(true)}>
              Change code
            </button>
          )
        }
      >
        <p className="muted">{desk.adminCode.isDefault ? says('access.defaultCodeHere') : 'Set. It belongs to this computer and every event on it.'}</p>
        {second ? <MainOnly>{null}</MainOnly> : null}
      </Card>
      <Card title="Roles">
        <TableBox>
          <table className="table roles-table">
            <thead>
              <tr>
                <th>Role</th>
                <th>Signed in</th>
                <th>Notes</th>
                <th className="actions" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {desk.roles.map((r) => (
                <tr key={r.role}>
                  <td>{r.label}</td>
                  <td>{r.sessions}</td>
                  <td className="muted">
                    {[ADULT_ONLY_ROLES.includes(r.role) ? 'Adults only.' : null, NO_QR_SIGN_IN.includes(r.role) ? 'No QR sign-in.' : null].filter(Boolean).join(' ')}
                  </td>
                  <td className="actions">
                    <div className="row">
                      {r.sessions > 0 ? (
                        <button type="button" className="btn small" onClick={() => void signOutRole(r.role)}>
                          Sign out all
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      </Card>
      <Card title="Signed-in devices">
        {desk.sessions.length === 0 ? (
          <p className="muted">No device is signed in.</p>
        ) : (
          <TableBox>
            <table className="table">
              <thead>
                <tr>
                  <th>Signed in as</th>
                  <th>Device</th>
                  <th>Address</th>
                  <th>Since</th>
                  <th>Ends</th>
                  <th className="actions" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {devices.map((s) => (
                  <tr key={s.ref}>
                    <td>{s.roles.map((r) => ROLE_LABELS[r]).join(', ')}</td>
                    <td className={s.desk ? undefined : 'mono'}>{s.desk ?? s.device}</td>
                    <td className="mono">{s.address}</td>
                    <td>{timeOf(s.startedAt, desk.event?.timeZone)}</td>
                    <td>{timeOf(s.expiresAt, desk.event?.timeZone)}</td>
                    <td className="actions">
                      <button type="button" className="btn small" onClick={async (e) => {
                        if (settling(e)) return;
                        const r = await post('/api/codes/sign-out', { ref: s.ref });
                        if (!r.ok) toast(r.says, 'err');
                        await refresh();
                      }}>
                        Sign out
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Card>
      <Card
        title="Locked-out devices"
        actions={
          desk.lockouts.length > 0 ? (
            <button type="button" className="btn small" onClick={async () => {
              const r = await post<{ cleared: number }>('/api/codes/clear-lockouts', {});
              if (r.ok) toast(`Cleared ${r.cleared} locks.`);
              else toast(r.says, 'err');
              await refresh();
            }}>
              <Icon name="x" size={14} />
              Clear all
            </button>
          ) : null
        }
      >
        {desk.lockouts.length === 0 ? (
          <p className="muted">No device is locked out. After 5 wrong codes a device must wait a minute, and longer each time. Signed-in devices and this computer keep working.</p>
        ) : (
          <TableBox>
            <table className="table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Wrong codes</th>
                  <th>Until</th>
                </tr>
              </thead>
              <tbody>
                {desk.lockouts.map((l) => (
                  <tr key={`${l.device} ${l.pin ? 'pin' : ''}`}>
                    {Object.prototype.hasOwnProperty.call(LOCKOUT_DEVICE_WORDS, l.device) ? <td>{LOCKOUT_DEVICE_WORDS[l.device]}</td> : <td className="mono">{l.device}</td>}
                    <td>{l.misses}{l.pin ? ' (head referee PIN)' : ''}</td>
                    <td>{stampOf(l.until, desk.event?.timeZone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Card>
      {changing ? <ChangeCodeDialog onClose={() => setChanging(false)} /> : null}
    </>
  );
}

/** Changes the admin code with the current one. The wizard's first step uses it too. */
export function ChangeCodeDialog({ onClose }: { onClose: () => void }) {
  const { refresh, toast } = useDesk();
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const p = codeProblems(code);
    if (cleanCode(code) !== cleanCode(confirm)) p.push('The two codes do not match. Type the same code twice.');
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    const r = await post<{ says: string }>('/api/codes/change', { code, confirm, adminCode });
    setBusy(false);
    setAdminCode('');
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    toast(r.says);
    await refresh();
    onClose();
  };
  return (
    <Modal
      title="Change the admin code"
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
      <p>Every other device is signed out, tablets included, and signs in again with the new code.</p>
      <div className="field-row">
        <label htmlFor="rc-admin">Current admin code</label>
        <input id="rc-admin" className="input" type="password" autoComplete="current-password" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="rc-code">New code (at least {MIN_CODE_LENGTH} characters)</label>
        <input id="rc-code" className="input" type="password" autoComplete="new-password" value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <div className="field-row">
        <label htmlFor="rc-confirm">Type it again</label>
        <input id="rc-confirm" className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
    </Modal>
  );
}
