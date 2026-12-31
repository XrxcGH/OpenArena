/** Displays, Second desk: the switch, the address for the other computer, and who is signed in there. */

import { useState } from 'react';
import { says } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { timeOf } from '../lib/time.js';
import { MainOnly } from '../shell/MainOnly.js';
import { Problems } from '../shell/Modal.js';
import { Settle } from '../shell/Settle.js';
import { Callout, Card, Switch, TableBox, UrlText } from '../shell/pageKit.js';
import { QrCode } from './Displays.js';

export function SecondDeskCard() {
  return (
    <Card title="Second desk">
      <MainOnly>
        <SecondDeskBody />
      </MainOnly>
    </Card>
  );
}

function SecondDeskBody() {
  const { desk, refresh, toast } = useDesk();
  const on = desk.secondDesk?.on === true;
  const [adminCode, setAdminCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (path: string, body: object) => {
    setBusy(true);
    const r = await post<{ says: string }>(path, body);
    setBusy(false);
    setAdminCode('');
    setProblem(r.ok ? null : r.says);
    if (r.ok) toast(r.says);
    await refresh();
  };
  const urls = desk.lan.endpoints.filter((e) => e.listening).map((e) => `${e.url}app/`);
  // One row for each role a session holds, so each desk once.
  const desks = desk.sessions.filter((s, i, all) => s.desk && all.findIndex((x) => x.ref === s.ref) === i);
  const blocked = !on && desk.adminCode.isDefault;
  return (
    <>
      <p>Open this desk on another computer too, such as a laptop at the scorer table. It signs in with the admin code. Networks, codes, restores, other events, and starting robots stay on this computer.</p>
      {blocked ? <Callout kind="info">{says('second.defaultCode')}</Callout> : null}
      {problem ? <Problems items={[problem]} /> : null}
      <div className="col" style={{ gap: 'var(--space-3)', marginTop: 'var(--space-3)' }}>
        {on || blocked ? null : (
          <input className="input" style={{ alignSelf: 'flex-start' }} type="password" autoComplete="current-password" aria-label="Admin code to turn on the second desk" placeholder="Admin code" value={adminCode} onChange={(e) => setAdminCode(e.target.value)} />
        )}
        <Settle on={on}>
          <Switch checked={on} label="Second desk" disabled={busy || (!on && !adminCode)} onChange={(v) => void send('/api/settings/second-desk', { on: v, adminCode })} />
        </Settle>
      </div>
      {!on ? null : (
        <>
          <p className="hint" style={{ marginTop: 'var(--space-3)' }}>Turning it off signs out every second desk at once.</p>
          {urls.length === 0 ? <Callout kind="warn">{says('net.loopbackOnly')}</Callout> : null}
          {urls.map((url) => (
            <div className="lan-endpoint" key={url} style={{ marginTop: 'var(--space-3)' }}>
              <QrCode text={url} label={`QR code for ${url}`} />
              <div className="col">
                <span className="label">Open on the other computer at</span>
                <span className="big-url">
                  <UrlText url={url} />
                </span>
                <span className="hint">Set up its certificate first, as on each tablet (Set up each device once).</span>
              </div>
            </div>
          ))}
          {desks.length === 0 ? (
            <p className="muted" style={{ marginTop: 'var(--space-3)' }}>
              No second desk is signed in.
            </p>
          ) : (
            <Settle on={desks.map((s) => s.ref).join()}>
              <TableBox>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Desk</th>
                      <th>Address</th>
                      <th>Since</th>
                      <th className="actions" aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {desks.map((s) => (
                      <tr key={s.ref}>
                        <td>{s.desk}</td>
                        <td className="mono">{s.address}</td>
                        <td>{timeOf(s.startedAt, desk.event?.timeZone)}</td>
                        <td className="actions">
                          <button type="button" className="btn small" disabled={busy} aria-label={`Sign out ${s.desk}`} onClick={() => void send('/api/settings/second-desk/end', { ref: s.ref })}>
                            Sign out
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableBox>
            </Settle>
          )}
        </>
      )}
    </>
  );
}
