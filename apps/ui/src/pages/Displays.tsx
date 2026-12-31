import { useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_PORT, NETWORK_CATEGORY_LABELS, isLoopbackAddress, looksLikeFieldNetwork, networkProblems, message, says, type EventTheme, type NetworkBinding, type NetworkCategory } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { encodeQr, qrSvgPath } from '../lib/qr.js';
import { setupKey, useKept } from '../lib/kept.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { MainOnly } from '../shell/MainOnly.js';
import { Callout, Card, Segmented, Switch, UrlText } from '../shell/pageKit.js';
import { Problems } from '../shell/Modal.js';
import { Settle } from '../shell/Settle.js';
import { certificateNote, dayOf } from '../shell/status.js';
import { notify } from '../shell/toast.js';
import type { PageProps } from './index.js';
import { SecondDeskCard } from './SecondDeskCard.js';
import { Icon } from '../shell/icons.js';

/** The QR code for an address, drawn as one SVG path with its quiet zone. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const code = useMemo(() => encodeQr(text), [text]);
  const n = code.size + 8;
  return (
    <svg className="qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <title>{label}</title>
      <path d={qrSvgPath(code)} />
    </svg>
  );
}

export function DisplaysPage(_props: PageProps) {
  const { desk, go } = useDesk();
  const { lan } = desk;
  const listening = lan.endpoints.filter((e) => e.listening);
  return (
    <>
      <PageHeader title="Displays" sub={`Screens and tablets on the event network open OpenArena at one of these addresses. ${desk.secondDesk?.on ? 'This computer and the second desk show the operator view.' : 'This computer keeps the operator view.'}`} />
      {lan.endpoints.length === 0 ? <Callout>{`${message('net.loopbackOnly').what} Pick the event network under Networks below.`}</Callout> : null}
      {lan.endpoints.length > 0 ? (
      <div className="cards">
        {lan.endpoints.map((e) => (
          <section className="card" key={e.address}>
            <div className="card-head">
              {NETWORK_CATEGORY_LABELS[e.category].split(' (')[0]}
              <span className="spacer" />
              <span className={`badge ${e.listening ? 'ok' : 'err'}`}>
                <Icon name={e.listening ? 'check' : 'x'} size={14} /> {e.listening ? 'Serving' : 'Not serving'}
              </span>
            </div>
            <div className="card-body">
              {e.listening ? (
                <div className="lan-endpoint">
                  <QrCode text={e.url} label={`QR code for ${e.url}`} />
                  <div className="col">
                    <span className="label">Open on tablets and screens at</span>
                    <span className="big-url">
                      <UrlText url={e.url} />
                    </span>
                    <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => void navigator.clipboard?.writeText(e.url)}>
                      Copy address
                    </button>
                  </div>
                </div>
              ) : (
                // The head badge is the status; the body says why, once, without a second red box.
                <p>{e.problem}</p>
              )}
            </div>
          </section>
        ))}
      </div>
      ) : null}
      <Card title="Screens and tablets">
        <p>Open the audience display, field timer, pit display, or test card on this computer, or get a join code for each tablet.</p>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => go('join')}>
            Go to Join codes
          </button>
        </div>
      </Card>
      <SecondDeskCard />
      {listening.length > 0 ? <CertificateSteps /> : null}
      <Card title="Networks">
        <MainOnly>
          <AdminGate what="pick the networks OpenArena serves">
            <NetworkPicker />
          </AdminGate>
        </MainOnly>
      </Card>
      {desk.event ? (
        <Card title="Look of the big screens">
          <AdminGate what="change what the screens show">
            <ScreenCredit />
            <ScreenTheme />
          </AdminGate>
        </Card>
      ) : null}
    </>
  );
}

/** The host's off switch for the software credit on the audience and pit screens. On by default. */
function ScreenCredit() {
  const { desk, refresh, toast } = useDesk();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = desk.event?.groundworkCredit !== false;
  const set = async (next: boolean) => {
    setBusy(true);
    const r = await post('/api/event/settings', { settings: { groundworkCredit: next } });
    setBusy(false);
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    toast(next ? 'The credit is on. Screens show it in the footer and on the waiting screen.' : 'The credit is off. Screens no longer show the Groundwork mark or name.');
    await refresh();
  };
  return (
    <>
      {/* The other desk may turn it just before a press here. */}
      <Settle on={on}>
        <Switch checked={on} label="Software credit on screens" disabled={busy} onChange={(v) => void set(v)} />
      </Settle>
      <p className="hint">
        A small OpenArena line with the Groundwork mark at the bottom right, away from sponsors. It never shows on emergency screens or the field timer.
      </p>
      {problem ? <Problems items={[problem]} /> : null}
    </>
  );
}

/** The event theme the audience, pit, and field timer screens use: Iris (the default) or Graphite. */
export function ScreenTheme() {
  const { desk, refresh, toast } = useDesk();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const value: EventTheme = desk.event?.eventTheme === 'graphite' ? 'graphite' : 'iris';
  const set = async (next: EventTheme) => {
    setBusy(true);
    const r = await post('/api/event/settings', { settings: { eventTheme: next } });
    setBusy(false);
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    toast(next === 'graphite' ? 'Screens now use Graphite, neutral gray with no glow.' : 'Screens now use Iris, with a soft glow behind the page.');
    await refresh();
  };
  return (
    <>
      <div className="form-grid">
        <span className="label">Event theme</span>
        <Segmented
          label="Event theme"
          value={value}
          disabled={busy}
          onChange={(v) => void set(v)}
          options={[
            { value: 'iris', label: 'Iris (purple)' },
            { value: 'graphite', label: 'Graphite (gray)' },
          ]}
        />
      </div>
      <p className="hint">
        For the audience, pit, and field timer screens. Open screens change at once. The colors of this computer are under Settings, Appearance.
      </p>
      {problem ? <Problems items={[problem]} /> : null}
    </>
  );
}

const DEVICE_STEPS: Array<{ device: string; steps: string[]; remove: string[] }> = [
  {
    device: 'iPad or iPhone',
    steps: [
      'Open the certificate address below in Safari and allow the download.',
      'Settings, General, VPN and Device Management: install the OpenArena profile.',
      'Settings, General, About, Certificate Trust Settings: turn on full trust for the OpenArena certificate.',
    ],
    remove: ['Settings, General, VPN and Device Management: pick the old OpenArena profile, then Remove Profile.'],
  },
  {
    device: 'Android',
    steps: ['Open the certificate address below and save the file.', 'Settings, Security, Encryption and credentials, Install a certificate, CA certificate: pick the file.'],
    remove: ['Settings, Security, Encryption and credentials, Trusted credentials, User: pick the old OpenArena certificate, then Uninstall.'],
  },
  {
    device: 'Fire tablet',
    steps: [
      'Open the certificate address below and save the file.',
      'In Settings, search for "certificate" and pick the choice to install a CA certificate, then pick the file. The names differ between Fire tablets.',
    ],
    remove: ['In Settings, search for "credentials", then Trusted credentials, User: pick the old OpenArena certificate, then remove it.'],
  },
  {
    device: 'Chromebook',
    steps: ['Open the certificate address below and save the file.', 'Settings, Privacy and security, Security, Manage certificates, Authorities, Import: pick the file and trust it for websites.'],
    remove: ['Settings, Privacy and security, Security, Manage certificates, Authorities: find the old OpenArena certificate, then Delete.'],
  },
  {
    device: 'Windows',
    steps: ['Open the certificate address below and open the file.', 'Install Certificate, Current User, Place all certificates in Trusted Root Certification Authorities.'],
    remove: ['Open Manage user certificates, Trusted Root Certification Authorities, Certificates: right-click the old OpenArena certificate, then Delete.'],
  },
  {
    device: 'Mac',
    steps: ['Open the certificate address below and open the file in Keychain Access.', 'Open the OpenArena certificate, Trust, When using this certificate: Always Trust.'],
    remove: ['In Keychain Access, find the old OpenArena certificate, then delete it.'],
  },
];

/** Per-device certificate setup: each device trusts OpenArena's own local authority once, then every address opens without a warning. */
function CertificateSteps() {
  const { desk, refresh } = useDesk();
  const tls = desk.lan.tls;
  const first = desk.lan.endpoints.find((e) => e.listening)!;
  const certUrl = `${first.url}cert/openarena-local-ca.cer`;
  const [device, setDevice] = useState(DEVICE_STEPS[0]!.device);
  const note = certificateNote(desk);
  const picked = DEVICE_STEPS.find((d) => d.device === device) ?? DEVICE_STEPS[0]!;
  const done = async () => {
    const r = await post('/api/settings/devices-set-up', {});
    if (!r.ok) return notify(r.says, 'err');
    await refresh();
  };
  return (
    <Card title="Set up each device once">
      {note ? (
        <Callout kind="warn" role="status">
          <p>{note}</p>
          {tls.authorityReplacedAt ? (
            <div className="actions">
              <MainOnly>
                <button type="button" className="btn" onClick={() => void done()}>
                  Every device is set up
                </button>
              </MainOnly>
            </div>
          ) : null}
        </Callout>
      ) : null}
      {tls.refused && tls.refused.length > 0 ? <Callout kind="warn">{says('net.certRefused').replace('{devices}', tls.refused.join(', '))}</Callout> : null}
      <p>
        OpenArena serves the event network over HTTPS with its own certificate, made on this computer. The first time a device opens the address, the browser warns that it does not
        know the certificate. Check that the fingerprint it shows matches the server fingerprint here, then continue and install OpenArena's certificate, so the warning does not
        come back. Before you install it, check it against the certificate fingerprint here.
      </p>
      <dl className="kv">
        <dt>Certificate address</dt>
        <dd className="mono">
          <UrlText url={certUrl} />
        </dd>
        {tls.authorityName ? (
          <>
            <dt>Certificate name</dt>
            <dd>{tls.authorityName}</dd>
          </>
        ) : null}
        <dt>Certificate fingerprint (SHA-256)</dt>
        <dd className="fingerprint">{tls.caFingerprint}</dd>
        <dt>Server fingerprint (SHA-256)</dt>
        <dd className="fingerprint">{tls.serverFingerprint}</dd>
        <dt>Server certificate good until</dt>
        <dd className="mono">{tls.expiresAt ? dayOf(tls.expiresAt, desk) : 'Unknown'}</dd>
        {tls.authorityExpiresAt ? (
          <>
            <dt>Certificate good until</dt>
            <dd className="mono">{dayOf(tls.authorityExpiresAt, desk)}</dd>
          </>
        ) : null}
      </dl>
      <div className="lan-endpoint">
        <QrCode text={certUrl} label={`QR code for ${certUrl}`} />
        <div className="col device-steps">
          <div className="tabs" role="tablist" aria-label="Device">
            {DEVICE_STEPS.map((d) => (
              <button key={d.device} type="button" role="tab" id={`dev-tab-${d.device}`} aria-selected={d.device === device} aria-controls="dev-steps" className={`tab${d.device === device ? ' active' : ''}`} onClick={() => setDevice(d.device)}>
                {d.device}
              </button>
            ))}
          </div>
          <ol id="dev-steps" role="tabpanel" aria-labelledby={`dev-tab-${device}`}>
            {picked.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {tls.authorityName && !tls.oldAuthorityUntil ? (
            <>
              <p className="label">To remove an old certificate</p>
              <ol>
                {picked.remove.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <p className="hint">{`Remove any certificate named OpenArena local authority, and old ones you no longer use. Keep ${tls.authorityName}.`}</p>
            </>
          ) : null}
        </div>
      </div>
      <p className="hint">If OpenArena ever says it made a new certificate, set each device up again. Only install a certificate whose fingerprint matches this screen.</p>
    </Card>
  );
}

/**
 * Pick which networks to serve and the port. Shared with the first-run wizard,
 * which names the commit button, adds its own buttons to the one action row
 * (`extra`), and puts a note above it.
 */
export function NetworkPicker({ onSaved, submitLabel = 'Save networks', extra, note }: { onSaved?: () => void; submitLabel?: string; extra?: ReactNode; note?: ReactNode }) {
  const { desk, refresh, toast } = useDesk();
  const current = new Map(desk.app.bindings.filter((b) => b.address !== '127.0.0.1').map((b) => [b.address, b.category]));
  const [kept, setKept] = useKept<Array<[string, NetworkCategory]>>(setupKey(desk, 'networks'), () => [...current]);
  const picked = new Map(kept);
  const setPicked = (next: (m: Map<string, NetworkCategory>) => Map<string, NetworkCategory>) => setKept((m) => [...next(new Map(m))]);
  const [port, setPort] = useKept(setupKey(desk, 'port'), () => desk.app.port || DEFAULT_PORT);
  const [ack, setAck] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const bindings: NetworkBinding[] = [...picked].map(([address, category]) => ({ address, category }));
  const interfaces = desk.lan.interfaces.filter((i) => !isLoopbackAddress(i.address));
  // A saved network that is not on this computer now still gets a row, so it can be unchecked; with no row it would
  // stay in the bindings, and every save would be refused for it. The row comes from the saved list, so it stays
  // after an uncheck, and checking it again puts the saved kind back. One that was picked but not saved has a row
  // until it is unchecked.
  const gone = [...new Set([...current.keys(), ...picked.keys()])].filter((a) => !interfaces.some((i) => i.address === a));
  const needsAck = bindings.some((b) => b.category === 'field' || looksLikeFieldNetwork(b.address));
  const save = async () => {
    const p = networkProblems(bindings, desk.lan.interfaces.map((i) => i.address), port, ack);
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    const r = await post('/api/settings/network', { bindings, port, acknowledgeField: ack });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    // The shell's restart banner carries the restart; during the first-run wizard, Finish restarts the core.
    // A save that changed nothing says so, and raises no restart notice.
    const unchanged = (r as { restartNeeded?: boolean }).restartNeeded === false;
    if (unchanged) {
      if (!desk.wizard.needed) toast('No changes to save.', 'info');
    } else toast(desk.wizard.needed ? 'Networks saved. OpenArena starts serving them when you finish setup.' : 'Networks saved.', 'ok');
    await refresh();
    onSaved?.();
  };
  return (
    <>
      <Problems items={problems} />
      {interfaces.length === 0 ? <p className="muted">No network is connected to this computer.</p> : null}
      <div className="choice-list">
        {gone.map((address) => {
          const on = picked.has(address);
          return (
            <div key={address} className={`choice${on ? ' selected' : ''}`}>
              <input
                type="checkbox"
                id={`net-${address}`}
                checked={on}
                onChange={(e) =>
                  setPicked((m) => {
                    const next = new Map(m);
                    if (e.target.checked) next.set(address, current.get(address) ?? 'production');
                    else next.delete(address);
                    return next;
                  })
                }
              />
              <label htmlFor={`net-${address}`} style={{ flex: 1 }}>
                <strong className="mono">{address}</strong> <span className="muted">Not on this computer now</span>
              </label>
            </div>
          );
        })}
        {interfaces.map((i) => {
          const on = picked.has(i.address);
          return (
            <div key={i.address} className={`choice${on ? ' selected' : ''}`}>
              <input
                type="checkbox"
                id={`net-${i.address}`}
                checked={on}
                onChange={(e) =>
                  setPicked((m) => {
                    const next = new Map(m);
                    if (e.target.checked) next.set(i.address, i.looksLikeField ? 'field' : 'production');
                    else next.delete(i.address);
                    return next;
                  })
                }
              />
              <label htmlFor={`net-${i.address}`} style={{ flex: 1 }}>
                <strong className="mono">{i.address}</strong> <span className="muted">{i.name}</span>
                {i.looksLikeField ? <span className="why text-warn">{says('net.fieldNetwork')}</span> : null}
              </label>
              {on ? (
                <select className="select" aria-label={`Kind of network for ${i.address}`} value={picked.get(i.address)} onChange={(e) => setPicked((m) => new Map(m).set(i.address, e.target.value as NetworkCategory))}>
                  {(Object.keys(NETWORK_CATEGORY_LABELS) as NetworkCategory[]).map((c) => (
                    <option key={c} value={c}>
                      {NETWORK_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          );
        })}
      </div>
      {gone.some((a) => picked.has(a)) ? <p className="hint">Uncheck a network that is not on this computer now, then save.</p> : null}
      <div className="field-grid" style={{ marginTop: 12 }}>
        <div className="field-row">
          <label htmlFor="net-port">Port</label>
          <input id="net-port" className="input mono port" type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} />
        </div>
      </div>
      {needsAck ? (
        <label className="checkbox" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          The field technical advisor said yes to serving on this network. OpenArena never scans it.
        </label>
      ) : null}
      {note}
      <div className={`actions${extra ? '' : ' end'}`}>
        {extra}
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          {submitLabel}
        </button>
      </div>
    </>
  );
}
