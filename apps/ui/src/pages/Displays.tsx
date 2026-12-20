import { useMemo, useState } from 'react';
import { DEFAULT_PORT, NETWORK_CATEGORY_LABELS, isLoopbackAddress, looksLikeFieldNetwork, networkProblems, says, type NetworkBinding, type NetworkCategory } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { encodeQr, qrSvgPath } from '../lib/qr.js';
import { AdminGate, PageHeader } from '../shell/AdminGate.js';
import { Callout, Switch } from '../shell/pageKit.js';
import { Problems } from '../shell/Modal.js';
import type { PageProps } from './index.js';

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
  const { desk, restartCore } = useDesk();
  const { lan } = desk;
  const listening = lan.endpoints.filter((e) => e.listening);
  return (
    <>
      <PageHeader title="Displays" sub="Screens and tablets on the event network open OpenArena at one of these addresses. This computer keeps the operator view." />
      {lan.restartNeeded ? (
        <div className="notice warn">
          {says('setup.restartNeeded')}{' '}
          <button type="button" className="btn" onClick={() => void restartCore()}>
            Restart the core now
          </button>
        </div>
      ) : null}
      {lan.endpoints.length === 0 ? <div className="notice">{says('net.loopbackOnly')}</div> : null}
      <div className="cards">
        {lan.endpoints.map((e) => (
          <section className="card" key={e.address}>
            <div className="card-head">
              {NETWORK_CATEGORY_LABELS[e.category].split(' (')[0]}
              <span className="spacer" />
              <span className={`badge ${e.listening ? 'ok' : 'err'}`}>{e.listening ? '✓ Serving' : '✕ Not serving'}</span>
            </div>
            <div className="card-body">
              {e.listening ? (
                <div className="lan-endpoint">
                  <QrCode text={e.url} label={`QR code for ${e.url}`} />
                  <div className="col">
                    <span className="label">Open on tablets and screens at</span>
                    <span className="big-url">{e.url}</span>
                    <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => void navigator.clipboard?.writeText(e.url)}>
                      Copy address
                    </button>
                  </div>
                </div>
              ) : (
                <Callout kind="err">{e.problem}</Callout>
              )}
            </div>
          </section>
        ))}
      </div>
      {listening.length > 0 ? <CertificateSteps /> : null}
      <h2 className="section-title">Networks</h2>
      <AdminGate what="pick the networks OpenArena serves">
        <section className="panel" style={{ maxWidth: 820 }}>
          <NetworkPicker />
        </section>
      </AdminGate>
      {desk.event ? (
        <>
          <h2 className="section-title">Screens</h2>
          <AdminGate what="change what the screens show">
            <ScreenCredit />
          </AdminGate>
        </>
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
    toast(next ? 'The credit is on. Screens show it in the footer and on the standby plate.' : 'The credit is off. Screens no longer show the Groundwork mark or name.');
    await refresh();
  };
  return (
    <section className="panel" style={{ maxWidth: 820 }}>
      <Switch checked={on} label="Software credit on screens" disabled={busy} onChange={(v) => void set(v)} />
      <p className="hint">
        The audience and pit screens show OPENARENA · A GROUNDWORK ROBOTICS PROJECT with the Groundwork mark at the bottom right, away from sponsors. It never shows on emergency
        plates, station plates, or the field timer. Turn it off and no screen shows the Groundwork mark or name.
      </p>
      {problem ? <p className="text-stop">{problem}</p> : null}
    </section>
  );
}

const DEVICE_STEPS: Array<{ device: string; steps: string[] }> = [
  {
    device: 'iPad or iPhone',
    steps: [
      'Open the certificate address below in Safari and allow the download.',
      'Settings, General, VPN and Device Management: install the OpenArena profile.',
      'Settings, General, About, Certificate Trust Settings: turn on full trust for the OpenArena local certificate authority.',
    ],
  },
  {
    device: 'Android',
    steps: ['Open the certificate address below and save the file.', 'Settings, Security, Encryption and credentials, Install a certificate, CA certificate: pick the file.'],
  },
  {
    device: 'Chromebook',
    steps: ['Open the certificate address below and save the file.', 'Settings, Privacy and security, Security, Manage certificates, Authorities, Import: pick the file and trust it for websites.'],
  },
  {
    device: 'Windows',
    steps: ['Open the certificate address below and open the file.', 'Install Certificate, Current User, Place all certificates in Trusted Root Certification Authorities.'],
  },
  {
    device: 'Mac',
    steps: ['Open the certificate address below and open the file in Keychain Access.', 'Open the OpenArena certificate, Trust, When using this certificate: Always Trust.'],
  },
];

/** Per-device certificate setup: each device trusts OpenArena's own local authority once, then every address opens without a warning. */
function CertificateSteps() {
  const { desk } = useDesk();
  const tls = desk.lan.tls;
  const first = desk.lan.endpoints.find((e) => e.listening)!;
  const certUrl = `${first.url}cert/openarena-local-ca.cer`;
  const [device, setDevice] = useState(DEVICE_STEPS[0]!.device);
  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="panel-head">Set up each device once</div>
      <p>
        OpenArena serves the event network over HTTPS with its own certificate, made on this computer. The first time a device opens the address, the browser warns that it does not
        know the certificate. Check that the fingerprint it shows matches the one here, then continue and install OpenArena's local certificate authority, so the warning does not
        come back.
      </p>
      <dl className="kv">
        <dt>Certificate address</dt>
        <dd className="mono">{certUrl}</dd>
        <dt>Authority fingerprint (SHA-256)</dt>
        <dd className="fingerprint">{tls.caFingerprint}</dd>
        <dt>Server fingerprint (SHA-256)</dt>
        <dd className="fingerprint">{tls.serverFingerprint}</dd>
        <dt>Server certificate good until</dt>
        <dd>{tls.expiresAt ? new Date(tls.expiresAt).toLocaleDateString() : 'Unknown'}</dd>
      </dl>
      <div className="lan-endpoint" style={{ marginTop: 12 }}>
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
            {(DEVICE_STEPS.find((d) => d.device === device) ?? DEVICE_STEPS[0]!).steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </div>
      </div>
      <p className="hint">If OpenArena ever says it made a new certificate, set each device up again. Only install a certificate whose fingerprint matches this screen.</p>
    </section>
  );
}

/** Pick which networks to serve and the port. Shared with the first-run wizard. */
export function NetworkPicker({ onSaved }: { onSaved?: () => void }) {
  const { desk, refresh, toast } = useDesk();
  const current = new Map(desk.app.bindings.filter((b) => b.address !== '127.0.0.1').map((b) => [b.address, b.category]));
  const [picked, setPicked] = useState<Map<string, NetworkCategory>>(current);
  const [port, setPort] = useState(desk.app.port || DEFAULT_PORT);
  const [ack, setAck] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const bindings: NetworkBinding[] = [...picked].map(([address, category]) => ({ address, category }));
  const interfaces = desk.lan.interfaces.filter((i) => !isLoopbackAddress(i.address));
  const needsAck = bindings.some((b) => b.category === 'field' || looksLikeFieldNetwork(b.address));
  const save = async () => {
    const p = networkProblems(bindings, desk.lan.interfaces.map((i) => i.address), port, ack);
    if (p.length > 0) return setProblems(p);
    setBusy(true);
    const r = await post('/api/settings/network', { bindings, port, acknowledgeField: ack });
    setBusy(false);
    if (!r.ok) return setProblems(r.problems ?? [r.says]);
    setProblems([]);
    toast(says('setup.restartNeeded'), 'info');
    await refresh();
    onSaved?.();
  };
  return (
    <div>
      <Problems items={problems} />
      {interfaces.length === 0 ? <p className="muted">No network is connected to this computer.</p> : null}
      <div className="choice-list">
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
      <div className="field-grid" style={{ marginTop: 12 }}>
        <div className="field-row">
          <label htmlFor="net-port">Port</label>
          <input id="net-port" className="input mono" type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} />
        </div>
      </div>
      {needsAck ? (
        <label className="row" style={{ marginBottom: 12 }}>
          <input type="checkbox" className="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          The field technical advisor said yes to serving on this network. OpenArena never scans it.
        </label>
      ) : null}
      <div className="actions">
        <span className="spacer" />
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          Save networks
        </button>
      </div>
    </div>
  );
}
